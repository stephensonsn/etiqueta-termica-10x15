// Pedidos de impressão, envio para a térmica (fila CUPS em modo bruto) e log em arquivo.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const { execFile, execFileSync, spawn } = require('child_process');
const plataforma = require('./plataforma');
const zip = require('./zip');
const { montar, separarEnvios, paraPng, paraTspl, paraTsplCompacto, paraTsplZlib, etiquetaRegua, PREAMBULO } = require('./etiqueta');

const RAIZ = path.join(__dirname, '..'); // código (conectores, driver, config.exemplo)
// dados (config, logs, prévias, recebidos): a instalação usa a própria pasta; os testes passam
// ETIQUETA_DADOS com uma pasta temporária e nunca tocam a config real
const DADOS = process.env.ETIQUETA_DADOS ? path.resolve(process.env.ETIQUETA_DADOS) : RAIZ;
// saída falsa para testes: os bytes vão para arquivos nesta pasta em vez da impressora
const SAIDA_TESTE = process.env.ETIQUETA_SAIDA_TESTE ? path.resolve(process.env.ETIQUETA_SAIDA_TESTE) : '';
const ARQ_CFG = path.join(DADOS, 'config.json');
if (!fs.existsSync(ARQ_CFG)) fs.copyFileSync(path.join(RAIZ, 'config.exemplo.json'), ARQ_CFG); // primeira execução
const cfg = JSON.parse(fs.readFileSync(ARQ_CFG, 'utf8'));
if (Number(process.env.ETIQUETA_PORTA)) cfg.porta = Number(process.env.ETIQUETA_PORTA); // testes: porta própria (não grava)
if (!cfg.conexao) cfg.conexao = { tipo: 'usb', dispositivo: '', host: '', portaRede: 9100 };
for (const d of ['logs', 'recebidos', 'previa']) fs.mkdirSync(path.join(DADOS, d), { recursive: true });
// Histórico da fila (o que chegou e o que imprimiu) fica em disco por cfg.historicoDias (padrão 3),
// com a prévia de cada etiqueta, para reimprimir mesmo depois de a ponte reiniciar.
if (!Number.isInteger(cfg.historicoDias)) cfg.historicoDias = 3; // 3 dias (07/12/2026): etiqueta de sexta à noite ainda conta na segunda

const ultimasLinhas = [];
// Registro: sempre fica na memória (o painel mostra as últimas linhas). Só vai para arquivo
// se "guardar histórico" estiver ligado; desligado, só erros e a partida vão para o registro do serviço.
function log(msg) {
  const agora = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString(); // hora local
  const linha = `${agora.replace('T', ' ').slice(0, 19)} ${msg}`;
  if (cfg.guardarHistorico) fs.appendFileSync(path.join(DADOS, 'logs', `etiqueta-${agora.slice(0, 10)}.log`), linha + '\n');
  if (cfg.guardarHistorico || /^(ERRO|falha|ponte ativa)/.test(msg)) process.stdout.write(linha + '\n');
  ultimasLinhas.push(linha);
  if (ultimasLinhas.length > 60) ultimasLinhas.shift();
}

// Impressão automática por loja. Sem o bloco ainda (instalação antiga): parte do que o ML já usava.
function automacao() {
  if (!cfg.automacao || typeof cfg.automacao !== 'object') {
    const ml = !!(cfg.mlEtiquetas && cfg.mlEtiquetas.ligado);
    cfg.automacao = { ligado: true, lojas: { mercadoLivre: ml, tiktok: false, shopee: false }, alteradoEm: 0 }; // TikTok e Shopee só depois de marcados em Configurações
  }
  cfg.automacao.lojas = { mercadoLivre: false, tiktok: false, shopee: false, ...(cfg.automacao.lojas || {}) };
  return cfg.automacao;
}
const lojaAtiva = (loja) => { const a = automacao(); return !!(a.ligado && a.lojas[loja]); };

// Pausa da impressão por canal (07/12/2026): a etiqueta continua chegando (e a nota sendo emitida),
// mas fica "aguardando" na Fila de impressão até alguém mandar imprimir. Ao retomar, só as novas saem
// sozinhas; as que esperaram continuam na fila. Impressão manual nunca é barrada.
const CANAIS = ['mercadoLivre', 'tiktok', 'shopee'];
function pausa() {
  const atual = cfg.pausa && typeof cfg.pausa === 'object' ? cfg.pausa : {};
  cfg.pausa = Object.fromEntries(CANAIS.map((c) => [c, atual[c] === true]));
  return cfg.pausa;
}
function canalDe(origem, et = {}) {
  const t = `${et.tipo || ''} ${et.id || ''} ${origem || ''}`;
  if (/tiktok/i.test(t)) return 'tiktok';
  if (/shopee/i.test(t)) return 'shopee';
  return 'mercadoLivre';
}
const pausado = (canal) => !!pausa()[canal];
// 15/12/2026: por que a etiqueta não sairia agora (pausada, impressão não direta ou impressora desconectada).
// Nesses casos o arquivo baixado fica em Downloads (para mandar a outro computador) e a extensão deixa o
// navegador baixar normalmente, em vez de entregar à ponte.
function motivoSemImprimir(canal) {
  if (cfg.imprimir !== 'direto') return 'impressão automática desligada';
  if (canal && pausado(canal)) return `impressão pausada (${canal})`;
  // impressão em outro computador: com pareamento, a etiqueta sempre entra na fila e sai quando ele responder
  if ((cfg.conexao || {}).tipo === 'computador') return cfg.conexao.computador ? '' : 'sem computador pareado';
  try { if (!conexoesDisponiveis().length) return 'impressora desconectada'; } catch (_) { return 'impressora desconectada'; }
  return '';
}

const LIMITES = {
  deslocXmm: [-20, 20], deslocYmm: [-30, 30], densidade: [0, 15], velocidade: [2, 8],
  gapMm: [0, 10], offsetMm: [0, 10], faixaLinhas: [0, 1198],
};
// a chave do aparelho pareado (outro computador) nunca vai para o log nem para o painel
function conexaoSemChave() {
  const cx = cfg.conexao || {};
  return cx.computador ? { ...cx, computador: { nome: cx.computador.nome, host: cx.computador.host, porta: cx.computador.porta, usuario: cx.computador.usuario } } : cx;
}
// outro computador da casa que imprime por este (17/12/2026, impressao-rede.js); criado na primeira vez
let impRedeInst = null;
function impRede() { return impRedeInst || (impRedeInst = require('./impressao-rede').criar({ cfg, salvar: () => salvarConfig({}), log })); }
setInterval(() => { if ((cfg.conexao || {}).tipo === 'computador') impRede().conferir().catch(() => {}); }, 15000).unref();
// Aplica mudanças vindas do painel, validando cada campo, e grava o config.json.
function salvarConfig(novo) {
  if (['direto', 'conferir'].includes(novo.imprimir)) cfg.imprimir = novo.imprimir;
  if (['junto', 'cheio'].includes(novo.modo)) cfg.modo = novo.modo;
  if (typeof novo.vigiarDownloads === 'boolean') cfg.vigiarDownloads = novo.vigiarDownloads;
  if (typeof novo.guardarHistorico === 'boolean') cfg.guardarHistorico = novo.guardarHistorico;
  if (novo.historicoDias !== undefined) {
    const d = Number(novo.historicoDias);
    if (!Number.isInteger(d) || d < 1 || d > 30) throw new Error('o histórico de impressão guarda de 1 a 30 dias');
    cfg.historicoDias = d;
    setTimeout(() => { podarHistorico(); gravarHistorico(true); }, 0);
  }
  if (typeof novo.impressoraFolha === 'string') cfg.impressoraFolha = novo.impressoraFolha.slice(0, 120);
  if (typeof novo.configurado === 'boolean') cfg.configurado = novo.configurado;
  if (typeof novo.atualizarSozinho === 'boolean') cfg.atualizarSozinho = novo.atualizarSozinho; // windows/atualizar.ps1 -Automatico e scripts/atualizar-mac.sh --automatico
  if (typeof novo.limparDownloads === 'boolean') cfg.limparDownloads = novo.limparDownloads;
  if (novo.pausa && typeof novo.pausa === 'object') {
    const atual = pausa();
    for (const c of CANAIS) if (typeof novo.pausa[c] === 'boolean' && novo.pausa[c] !== atual[c]) {
      atual[c] = novo.pausa[c];
      log(`impressão automática ${atual[c] ? 'pausada' : 'retomada'}: ${c}`);
    }
  }
  // impressão automática por loja (Configurações): chave geral + Mercado Livre, TikTok e Shopee
  if (novo.automacao && typeof novo.automacao === 'object') {
    const a = novo.automacao;
    const atual = automacao();
    if (typeof a.ligado === 'boolean') atual.ligado = a.ligado;
    for (const loja of ['mercadoLivre', 'tiktok', 'shopee']) if (a.lojas && typeof a.lojas[loja] === 'boolean') atual.lojas[loja] = a.lojas[loja];
    atual.alteradoEm = Date.now();
    cfg.automacao = atual;
  }
  if (novo.calib && typeof novo.calib === 'object') {
    for (const [k, [min, max]] of Object.entries(LIMITES)) {
      const v = Number(novo.calib[k]);
      if (novo.calib[k] !== undefined && Number.isFinite(v)) cfg.calib[k] = Math.min(max, Math.max(min, v));
    }
    if (typeof novo.calib.crlfInicial === 'boolean') cfg.calib.crlfInicial = novo.calib.crlfInicial;
  }
  if (novo.conexao && typeof novo.conexao === 'object') {
    const n = novo.conexao;
    if (n.tipo === 'usb') {
      cxCache.quando = 0;
      if (n.uri) {
        // impressora no cabo sem fila no macOS: o conector USB fala direto com ela, sem criar fila
        // (fila crua aparecia na janela de imprimir e o PDF ia para ela sem converter)
        const achada = listarConexoes().usb.find((u) => u.semFila && u.uri === n.uri && ehTermica(u));
        if (!achada) throw new Error('impressora não encontrada no cabo USB');
        n.fila = '';
      }
      if (n.fila && !listarConexoes().usb.some((u) => u.fila === n.fila)) throw new Error('fila USB não encontrada no macOS');
      if (n.fila !== undefined) cfg.fila = n.fila;
      cfg.conexao.tipo = 'usb';
    } else if (n.tipo === 'bluetooth') {
      if (!/^\/dev\/cu\.[\w.-]+$/.test(n.dispositivo || '') || !fs.existsSync(n.dispositivo)) throw new Error('porta Bluetooth não encontrada; pareie a impressora nos Ajustes do Sistema');
      cfg.conexao.tipo = 'bluetooth'; cfg.conexao.dispositivo = n.dispositivo;
    } else if (n.tipo === 'rede') {
      const porta = Number(n.portaRede || 9100);
      if (!/^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/.test(n.host || '') || !(porta > 0 && porta < 65536)) throw new Error('endereço de rede inválido');
      cfg.conexao.tipo = 'rede'; cfg.conexao.host = n.host; cfg.conexao.portaRede = porta;
    } else if (n.tipo === 'computador') {
      // outro computador da casa imprime (impressao-rede.js); o pareamento é feito antes, pela rota própria
      if (!cfg.conexao.computador || !cfg.conexao.computador.chave) throw new Error('pareie primeiro com o computador da impressora');
      cfg.conexao.tipo = 'computador';
    } else if (n.tipo === 'ble') {
      cfg.conexao.tipo = 'ble';
      // nome da impressora para o conector Bluetooth do Mac ligar sozinho
      if (typeof n.bleNome === 'string' && /^[\w .:()+-]{1,60}$/.test(n.bleNome)) cfg.conexao.bleNome = n.bleNome;
    } else throw new Error('tipo de conexão desconhecido');
    filaCache.quando = 0;
  }
  fs.writeFileSync(ARQ_CFG, JSON.stringify(cfg, null, 2));
  log(`config salva: conexao=${JSON.stringify(conexaoSemChave())}`);
  log(`config salva: imprimir=${cfg.imprimir} modo=${cfg.modo} calib=${JSON.stringify(cfg.calib)}`);
  return { ...cfg, conexao: conexaoSemChave(), loja: cfg.loja ? { url: cfg.loja.url, temChave: !!(cfg.loja.chave && cfg.loja.segredo) } : undefined, ml: cfg.ml ? { appId: cfg.ml.appId, conectado: !!(cfg.ml.tokens && cfg.ml.tokens.refresh) } : undefined, mlEtiquetas: cfg.mlEtiquetas ? { ligado: !!cfg.mlEtiquetas.ligado, contas: (cfg.mlEtiquetas.contas || []).map((c) => c.apelido) } : undefined }; // nunca devolve a chave da loja
}

function rodar(cmd, args, tempoMs) {
  return new Promise((ok, erro) => {
    execFile(cmd, args, { timeout: tempoMs, env: { ...process.env, LANG: 'C', LC_ALL: 'C' } }, (e, saida, err) =>
      e ? erro(new Error((err || e.message).trim())) : ok(saida.trim()));
  });
}
// Entrega para a fila do macOS e só dá como enviado quando o trabalho sai da fila.
// Se a impressora estiver desligada ou sem cabo, cancela o trabalho (para não imprimir
// tudo de uma vez mais tarde) e devolve erro.
async function lp(arquivo, tempoMs, fila = cfg.fila) {
  const saida = await rodar('/usr/bin/lp', ['-d', fila, '-o', 'raw', arquivo], 10000);
  const trabalho = (saida.match(new RegExp(`${fila}-\\d+`)) || [])[0];
  if (!trabalho) return saida;
  const limite = Date.now() + Math.max(15000, tempoMs);
  while (Date.now() < limite) {
    await new Promise((r) => setTimeout(r, 300));
    const pendentes = await rodar('/usr/bin/lpstat', ['-o', fila], 5000).catch(() => trabalho);
    if (!pendentes.includes(trabalho)) return `trabalho ${trabalho} impresso`;
  }
  await rodar('/usr/bin/cancel', [trabalho], 5000).catch(() => {});
  throw new Error('a impressora não respondeu pelo cabo USB (desligada ou sem cabo)');
}

// Envio USB direto (conector-usb, nativo em Swift/IOKit), sempre aberto (--servidor).
// A fila do macOS gasta ~7 s fixos por trabalho esperando a impressora "confirmar o fim"; o driver do
// fabricante (decompilado com REA + Ghidra) só escreve uma etiqueta atrás da outra. Aqui: um processo
// fica com o cabo aberto e recebe quadros [tamanho][dados]; cada etiqueta sai ~0,2 ms depois da
// anterior ser aceita (a USB segura sozinha quando o buffer da impressora enche). Antes de cada
// etiqueta ele confere o estado (sem papel / erro / fora de linha) e recusa sem mandar.
const USB = plataforma.programa('usb');
const CONECTOR_USB = USB.cmd;
const usbDireto = { proc: null, pronto: null, esperando: [], resto: '' };
function abrirUsbDireto() {
  if (usbDireto.proc) return usbDireto.pronto;
  const proc = spawn(CONECTOR_USB, [...USB.args, '--servidor'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  usbDireto.proc = proc; usbDireto.resto = '';
  usbDireto.pronto = new Promise((ok, erro) => {
    const t = setTimeout(() => erro(new Error('o conector USB não abriu em 5 s')), 5000);
    usbDireto.aoPronto = () => { clearTimeout(t); ok(); };
    usbDireto.aoFalhar = (e) => { clearTimeout(t); erro(e); };
  });
  usbDireto.pronto.catch(() => {});
  let errTxt = '';
  proc.stderr.on('data', (d) => { errTxt += d; });
  proc.stdout.on('data', (d) => {
    usbDireto.resto += d;
    let i;
    while ((i = usbDireto.resto.indexOf('\n')) >= 0) {
      const linha = usbDireto.resto.slice(0, i).trim(); usbDireto.resto = usbDireto.resto.slice(i + 1);
      if (linha === 'pronto') { usbDireto.aoPronto(); continue; }
      const w = usbDireto.esperando.shift();
      if (!w) continue;
      clearTimeout(w.relogio);
      if (linha.startsWith('ok ')) w.ok(`direto pelo cabo: ${linha.slice(3)} bytes`);
      else w.erro(Object.assign(new Error(linha.replace(/^erro (estado )?/, '')), { estado: linha.startsWith('erro estado') }));
    }
  });
  proc.on('exit', (c) => {
    const e = new Error((errTxt.trim() || `conector USB saiu (código ${c})`));
    usbDireto.proc = null;
    usbDireto.aoFalhar(e);
    for (const w of usbDireto.esperando.splice(0)) { clearTimeout(w.relogio); w.erro(e); }
  });
  proc.stdin.on('error', () => {});
  return usbDireto.pronto;
}
async function escreverUsbDireto(bytes, tempoMs) {
  await abrirUsbDireto();
  return new Promise((ok, erro) => {
    const w = { ok, erro };
    // passou do tempo: fecha o conector (o próximo envio abre de novo) e devolve erro
    w.relogio = setTimeout(() => { const i = usbDireto.esperando.indexOf(w); if (i >= 0) usbDireto.esperando.splice(i, 1); try { usbDireto.proc && usbDireto.proc.kill(); } catch (_) {} erro(new Error('o envio pelo cabo passou do tempo')); }, tempoMs);
    usbDireto.esperando.push(w);
    const cab = Buffer.alloc(4); cab.writeUInt32BE(bytes.length);
    usbDireto.proc.stdin.write(Buffer.concat([cab, bytes]));
  });
}

// A térmica no cabo: a da fila escolhida ou, sem fila (modo direto), qualquer uma ligada no USB.
// Nunca uma impressora de escritório (jato de tinta/laser): ela não entende TSPL e imprimiria páginas de lixo.
const ESCRITORIO = /\b(brother|hp|hewlett|epson|canon|samsung|lexmark|ricoh|kyocera|xerox|oki|sharp|konica|minolta|pantum|dell|fuji)\b|^(dcp|mfc|hl|deskjet|officejet|laserjet|envy|pixma|ecotank|l\d{3,4})[-_ ]/i;
const ehTermica = (u) => !ESCRITORIO.test(`${u.nome || ''} ${decodeURIComponent(u.uri || '')}`);
const usbEscolhida = (lista) => lista.find((u) => u.ligada && ehTermica(u) && (cfg.fila && !plataforma.WINDOWS ? u.fila === cfg.fila : true));

// Impressoras que o Mac enxerga agora, por tipo de conexão.
let cxCache = { quando: 0, valor: null };
function listarConexoes() {
  if (cxCache.valor && Date.now() - cxCache.quando < 3000) return cxCache.valor;
  cxCache = { quando: Date.now(), valor: listarConexoesAgora() };
  return cxCache.valor;
}
function listarConexoesAgora() {
  if (plataforma.WINDOWS) return listarConexoesWindows();
  const env = { ...process.env, LANG: 'C', LC_ALL: 'C' };
  let usb = [];
  try {
    usb = execFileSync('/usr/bin/lpstat', ['-v'], { timeout: 4000, env }).toString().split('\n')
      .map((l) => l.match(/(\S+): (usb:\/\/\S+)\s*$/)).filter(Boolean) // independe do idioma do sistema
      .map((m) => ({ fila: m[1], nome: decodeURIComponent(m[2].replace(/^usb:\/\/+/, '').split('?')[0]), uri: m[2] }));
    // o que está de fato no cabo agora (a fila continua existindo com a impressora desligada)
    const noCabo = execFileSync('/usr/sbin/lpinfo', ['--include-schemes', 'usb', '-v'], { timeout: 5000, env }).toString();
    const serie = (u) => (u.match(/serial=([^&\s]+)/) || [])[1];
    for (const u of usb) {
      u.serie = serie(u.uri) || '';
      u.ligada = serie(u.uri) ? noCabo.includes(`serial=${serie(u.uri)}`) : noCabo.includes(encodeURI(u.nome)) || noCabo.includes(u.nome);
      delete u.uri;
    }
    // impressora no cabo que o macOS ainda não conhece: a ponte cria a fila sozinha, sem driver do fabricante
    for (const l of noCabo.split('\n')) {
      const m = l.match(/(usb:\/\/\S+)/);
      if (!m) continue;
      const s2 = serie(m[1]);
      if (usb.some((u) => u.ligada && (!s2 || u.serie === s2))) continue;
      usb.push({ fila: '', nome: decodeURIComponent(m[1].replace(/^usb:\/\/+/, '').split('?')[0]).split('/').pop(), ligada: true, semFila: true, uri: m[1] });
    }
  } catch (_) { /* sem CUPS */ }
  let bluetooth = [];
  try {
    bluetooth = fs.readdirSync('/dev').filter((n) => n.startsWith('cu.') && !/Bluetooth-Incoming-Port|debug-console|wlan|usbmodem|usbserial/i.test(n))
      .map((n) => ({ dispositivo: `/dev/${n}`, nome: n.slice(3) }));
  } catch (_) { /* sem /dev */ }
  return { usb: usb.filter(ehTermica), bluetooth }; // impressora de escritório não aparece nem é usada
}

// Windows: a térmica no cabo aparece pela interface de impressora USB do próprio Windows (usbprint.sys),
// sem fila e sem driver do fabricante. O etiqueta-nativo lista em JSON: [{ nome, uri, serie }].
function listarConexoesWindows() {
  let usb = [];
  try {
    const saida = execFileSync(CONECTOR_USB, [...USB.args, '--listar'], { timeout: 5000, windowsHide: true }).toString();
    usb = JSON.parse(saida || '[]').map((u) => ({ fila: '', nome: String(u.nome || 'Impressora USB'), uri: String(u.uri || ''), serie: String(u.serie || ''), ligada: true, semFila: true }));
  } catch (_) { /* sem o programa nativo ou sem impressora */ }
  return { usb: usb.filter(ehTermica), bluetooth: [] };
}

// Escreve numa porta serial Bluetooth (criada pelo macOS quando a impressora é pareada).
function escreverSerial(dispositivo, bytes, tempoMs) {
  return new Promise((ok, erro) => {
    const t = setTimeout(() => { try { s.destroy(); } catch (_) {} erro(new Error('a impressora não respondeu pelo Bluetooth')); }, tempoMs);
    const s = fs.createWriteStream(dispositivo, { flags: 'w' });
    s.on('error', (e) => { clearTimeout(t); erro(new Error(`Bluetooth: ${e.message}`)); });
    s.end(bytes, () => { clearTimeout(t); ok('porta Bluetooth'); });
  });
}

// Manda direto para uma impressora de rede (porta bruta, normalmente 9100).
function escreverRede(host, porta, bytes, tempoMs) {
  return new Promise((ok, erro) => {
    const c = net.connect({ host, port: porta });
    c.setTimeout(tempoMs, () => { c.destroy(); erro(new Error(`sem resposta de ${host}:${porta}`)); });
    c.on('error', (e) => erro(new Error(`rede: ${e.message}`)));
    c.on('connect', () => c.end(bytes));
    c.on('close', (falhou) => { if (!falhou) ok(`${host}:${porta}`); });
  });
}

// Bluetooth de baixo consumo: quem fala com a impressora é o painel aberto no Chrome (Web Bluetooth).
// A ponte deixa o trabalho numa fila; o painel busca, envia e confirma.
const filaBle = [];
// O que o conector Bluetooth informou sobre a impressora (resposta dela ao comando de estado).
let bleInfo = { quando: 0 };
const bleSaude = () => ({ ...bleInfo });
function bleInformar(info) {
  const antes = bleInfo;
  bleInfo = { ...info, quando: Date.now() };
  if (antes.conectada && !info.conectada && !info.solta) suspeitar('a conexão com a impressora caiu logo depois do envio');
  const e = info.estado;
  if (info.respondeAgora && Number.isInteger(e) && (e & 0xC0) === 0 && (e & 0x0F)) suspeitar(`a impressora avisou: ${problemaDaImpressora(e)}`);
}

// ---------- conferência do papel ----------
// A térmica não confirma o papel: "impresso" quer dizer que os bytes foram entregues (a OIA-8370-B não
// responde ao pedido de estado pelo Bluetooth e o bipe dela não chega ao computador). Por isso a Fila
// pergunta se saiu certo. Sinal de problema até 30 s depois do envio marca a etiqueta como suspeita.
const SUSPEITA_MS = 30000;
function suspeitar(motivo) {
  for (const p of pedidos) {
    if (p.estado !== 'impresso' || p.conferido || p.suspeita || !p.impressaEm) continue;
    if (Date.now() - new Date(p.impressaEm).getTime() > SUSPEITA_MS) continue;
    p.suspeita = motivo;
    evento(p, 'suspeita', motivo);
    log(`envio ${p.id}: confira o papel (${motivo})`);
  }
}
// resposta da pessoa: "ok" saiu certo; "falhou" vai para Com falha e só reimprime se ela mandar
function conferirPapel({ ok = [], falhou = [] } = {}) {
  const r = { ok: 0, falhou: 0 };
  for (const p of pedidos) {
    if (p.estado !== 'impresso') continue;
    if (falhou.includes(p.jid)) {
      p.estado = 'erro'; p.erro = 'Saiu com erro no papel'; p.repetir = false; p.conferido = false;
      evento(p, 'papel', 'saiu com erro'); r.falhou++;
    } else if (ok.includes(p.jid)) {
      p.conferido = true; delete p.suspeita;
      evento(p, 'papel', 'saiu certo'); r.ok++;
    }
  }
  gravarHistorico();
  return r;
}
// Traduz o byte de estado do TSPL em uma frase; devolve '' quando está pronta.
function problemaDaImpressora(e) {
  if (e === undefined || e === null) return '';
  const partes = [];
  if (e & 0x01) partes.push('tampa aberta');
  if (e & 0x02) partes.push('papel travado');
  if (e & 0x04) partes.push('sem papel');
  if (e & 0x08) partes.push('sem fita');
  if (e & 0x10) partes.push('pausada (aperte o botão da impressora)');
  if (e & 0x80) partes.push('em erro (desligue e ligue a impressora)');
  return partes.join(', ');
}
// Estado do Bluetooth em uma frase e se dá para imprimir.
function situacaoBle() {
  const novo = Date.now() - bleInfo.quando < 8000;
  if (novo && bleInfo.conectada) {
    // O OIA-8370-B não responde à consulta de estado pelo Bluetooth; ao ligar, solta um byte avulso
    // (0xf0) que não é estado. Só vale um byte de estado plausível (bits 6 e 7 zerados), recebido há
    // pouco. A ligação morta quem detecta é o conector (sinal de vida a cada 5 s), não a falta de estado.
    const e = bleInfo.estado;
    const estadoValido = bleInfo.respondeAgora && Number.isInteger(e) && (e & 0xC0) === 0;
    const prob = estadoValido ? problemaDaImpressora(e) : '';
    if (prob) return { ok: false, texto: `Impressora ${prob}` };
    if (estadoValido) return { ok: true, texto: (e & 0x20) ? 'Imprimindo' : 'Impressora pronta (Bluetooth)' };
    return { ok: true, texto: 'Bluetooth conectado' };
  }
  // solta de propósito (parada há 1 min, livre para outros aparelhos): conta como pronta; o conector liga ao chegar etiqueta
  if (novo && !bleInfo.conectada && bleInfo.solta) return { ok: true, texto: 'Bluetooth livre para outros aparelhos (liga ao imprimir)' };
  if (novo && !bleInfo.conectada) return { ok: false, texto: `Procurando ${bleInfo.nome || 'a impressora'} por Bluetooth` };
  // sem conector nativo: vale o painel aberto no Chrome
  return bleVivoPainel() ? { ok: true, texto: 'Bluetooth conectado pelo Chrome' } : { ok: false, texto: 'Bluetooth sem conexão com a impressora' };
}
let bleVisto = 0, bleSeq = 0;
// O painel está vivo se consultou há pouco OU se está no meio do envio de uma etiqueta
// (enquanto envia ele não consulta; era isso que derrubava a segunda etiqueta de um lote).
const bleVivoPainel = () => Date.now() - bleVisto < 6000 || filaBle.some((x) => x.entregue);
const bleVivo = () => situacaoBle().ok;
const bleTem = () => filaBle.some((x) => !x.entregue);
// Uma etiqueta por vez e um só aparelho escrevendo: em 14/12/2026 o painel do Chrome e o conector do computador
// estavam ligados à impressora juntos, cada um pegou uma etiqueta e os dados das duas se misturaram no papel.
// Com o conector ativo, o navegador não recebe trabalho; e ninguém recebe outro antes de o anterior confirmar.
const conectorAtivo = () => Date.now() - bleInfo.quando < 8000 && (bleInfo.conectada || bleInfo.solta);
function bleProximo(navegador = false) {
  if (navegador && conectorAtivo()) return null;
  if (navegador) bleVisto = Date.now();
  if (filaBle.some((x) => x.entregue)) return null;
  const t = filaBle.find((x) => !x.entregue);
  if (!t) return null;
  t.entregue = true;
  return { id: t.id, dados: t.bytes.toString('base64') };
}
function bleFeito(id, ok, erro) {
  const i = filaBle.findIndex((x) => x.id === id);
  if (i < 0) return;
  const [t] = filaBle.splice(i, 1);
  clearTimeout(t.relogio);
  ok ? t.ok('Bluetooth') : t.erro(new Error(erro || 'falha no Bluetooth'));
}
function escreverBle(bytes, tempoMs) {
  return new Promise((ok, erro) => {
    const sit = situacaoBle();
    if (!sit.ok) return erro(new Error(sit.texto));
    const t = { id: ++bleSeq, bytes, ok, erro, entregue: false };
    t.relogio = setTimeout(() => { const i = filaBle.indexOf(t); if (i >= 0) filaBle.splice(i, 1); erro(new Error('o painel não confirmou o envio por Bluetooth')); }, tempoMs);
    filaBle.push(t);
  });
}

// A etiqueta vai SEMPRE pela conexão escolhida no painel (cabo, Bluetooth ou rede). Se ela não
// estiver disponível, a etiqueta fica na fila e é reenviada quando voltar; não troca de conexão sozinha.
function conexoesDisponiveis() {
  const cx = cfg.conexao;
  const achadas = listarConexoes();
  const usb = usbEscolhida(achadas.usb);
  const todas = {
    usb: usb ? { tipo: 'usb', fila: usb.fila } : null,
    ble: bleVivo() ? { tipo: 'ble' } : null,
    bluetooth: cx.dispositivo && fs.existsSync(cx.dispositivo) ? { tipo: 'bluetooth', dispositivo: cx.dispositivo } : null,
    rede: cx.tipo === 'rede' && cx.host ? { tipo: 'rede', host: cx.host, portaRede: cx.portaRede } : null,
  };
  // troca sozinha entre cabo e Bluetooth: com o cabo ligado vai pelo USB (mais rápido); sem cabo,
  // pelo Bluetooth. Rede só quando escolhida no painel.
  if (cx.tipo === 'rede') return todas.rede ? [todas.rede] : [];
  if (cx.tipo === 'computador') return impRede().vivo() ? [{ tipo: 'computador', nome: (cx.computador || {}).nome }] : [];
  return [todas.usb, todas.ble, todas.bluetooth].filter(Boolean);
}
// a fila do macOS pausa sozinha quando uma impressão falha (ex.: cabo tirado no meio);
// com a impressora de volta no cabo, a ponte reativa a fila antes de mandar
function reativarFila(fila) {
  try {
    const env = { ...process.env, LANG: 'C', LC_ALL: 'C' };
    const txt = execFileSync('/usr/bin/lpstat', ['-p', fila], { timeout: 4000, env }).toString();
    if (/disabled/i.test(txt)) {
      execFileSync('/usr/sbin/cupsenable', [fila], { timeout: 5000 });
      log(`fila ${fila} estava pausada no macOS: reativada`);
    }
  } catch (e) { log(`não deu para reativar a fila ${fila}: ${e.message}`); }
}

// Manda a etiqueta pela melhor conexão disponível, com nova tentativa e espera crescente.
// "gerar(tipo)" devolve os bytes no formato certo para cada conexão.
// Troca de rolo (ex.: de etiqueta de envio 100x150 para etiqueta de produto 34x23): o sensor de
// papel continua ajustado para o rolo anterior, a impressora perde a separação entre etiquetas,
// a impressão vai "subindo" a cada linha e às vezes ela trava parecendo conectada. Quando o
// tamanho do trabalho muda, a ponte manda o comando de calibração (GAPDETECT) antes de imprimir.
function comCalibracao(bytes) {
  const ini = bytes.toString('latin1', 0, Math.min(bytes.length, 4096));
  const m = ini.match(/SIZE ([\d.]+) mm,\s*([\d.]+) mm/);
  if (!m) return bytes;
  const papel = `${m[1]}x${m[2]}`;
  if (cfg.ultimoPapel === papel) return bytes;
  const gap = ini.match(/GAP [^\r\n]*\r\n/);
  const pos = gap ? gap.index + gap[0].length : ini.indexOf('\r\n', m.index) + 2;
  log(`rolo mudou (${cfg.ultimoPapel || 'desconhecido'} -> ${papel} mm): recalibrando o sensor de papel antes de imprimir`);
  cfg.ultimoPapel = papel;
  try { fs.writeFileSync(ARQ_CFG, JSON.stringify(cfg, null, 2)); } catch (_) { /* fica na memória */ }
  return Buffer.concat([bytes.subarray(0, pos), Buffer.from('GAPDETECT\r\n', 'latin1'), bytes.subarray(pos)]);
}

async function enviar(gerar, rotulo) {
  if (SAIDA_TESTE) { // teste: grava o que iria para a impressora e não manda nada
    const bytes = comCalibracao(gerar('usb'));
    fs.mkdirSync(SAIDA_TESTE, { recursive: true });
    fs.writeFileSync(path.join(SAIDA_TESTE, `${Date.now()}-${rotulo}.tspl`), bytes);
    log(`enviado ${rotulo} por teste (${bytes.length} bytes)`);
    return;
  }
  let ultimo = new Error(situacaoPreferida().texto || 'impressora não conectada');
  for (let t = 1; t <= cfg.tentativas; t++) {
    const opcoes = conexoesDisponiveis();
    for (const cx of opcoes) {
      const bytes = comCalibracao(gerar(cx.tipo));
      const tempo = Math.min(10000 + Math.ceil(bytes.length / 1024) * 50, 60000); // base + por KB, com teto
      const arq = path.join(DADOS, 'recebidos', `${rotulo}.tspl`);
      try {
        let r;
        if (cx.tipo === 'computador') throw new Error('este tipo de impressão só sai na impressora ligada a este computador');
        if (cx.tipo === 'ble') r = await escreverBle(bytes, 30000 + Math.ceil(bytes.length / 1024) * 1500);
        else if (cx.tipo === 'bluetooth') r = await escreverSerial(cx.dispositivo, bytes, tempo);
        else if (cx.tipo === 'rede') r = await escreverRede(cx.host, cx.portaRede, bytes, tempo);
        else {
          try {
            if (cfg.usbDireto === false || !fs.existsSync(CONECTOR_USB)) throw new Error('sem conector USB direto');
            r = await escreverUsbDireto(bytes, tempo);
          } catch (eDireto) {
            if (eDireto.estado) throw eDireto; // sem papel / erro / fora de linha: não manda por outro caminho
            if (!cx.fila) throw eDireto; // sem fila no macOS: o cabo direto é o único caminho
            if (fs.existsSync(CONECTOR_USB) && cfg.usbDireto !== false) log(`envio direto pelo cabo falhou (${eDireto.message}); indo pela fila do macOS`);
            fs.writeFileSync(arq, bytes);
            try { reativarFila(cx.fila); r = await lp(arq, tempo, cx.fila); } finally { fs.rmSync(arq, { force: true }); }
          }
        }
        log(`enviado ${rotulo} por ${cx.tipo} (${bytes.length} bytes, tentativa ${t}): ${r}`);
        return;
      } catch (e) {
        ultimo = e;
        log(`falha ao enviar ${rotulo} por ${cx.tipo} (tentativa ${t}/${cfg.tentativas}): ${e.message}`);
      }
    }
    if (t < cfg.tentativas) await new Promise((r) => setTimeout(r, 1500 * t));
  }
  throw ultimo;
}

// Situação da fila no macOS (guardada por 3 s para não chamar o lpstat a cada consulta do painel).
let filaCache = { quando: 0, valor: { ok: false, texto: 'Sem leitura' } };
function situacaoFila() { return situacaoPreferida(); }
function situacaoPreferida() {
  if (Date.now() - filaCache.quando < 3000) return filaCache.valor;
  let valor;
  if (cfg.conexao.tipo === 'computador') {
    const r = impRede();
    return r.vivo() ? { ok: true, texto: `Imprime em ${(cfg.conexao.computador || {}).nome || 'outro computador'} pela rede` } : { ok: false, texto: r.motivo() || 'outro computador fora da rede' };
  }
  if (cfg.conexao.tipo === 'bluetooth') {
    valor = fs.existsSync(cfg.conexao.dispositivo) ? { ok: true, texto: 'Bluetooth pareado' } : { ok: false, texto: 'Impressora Bluetooth não pareada' };
    filaCache = { quando: Date.now(), valor };
    return valor;
  }
  // cabo e Bluetooth trocam sozinhos: sem a impressora no cabo, vale a situação do Bluetooth
  const noCabo = !!usbEscolhida(listarConexoes().usb);
  if (cfg.conexao.tipo === 'ble' && !noCabo) return situacaoBle(); // sem cache: muda a cada segundo
  if (cfg.conexao.tipo === 'usb' && !noCabo && bleVivo()) return situacaoBle();
  if (cfg.conexao.tipo === 'rede') {
    valor = { ok: true, texto: `Rede ${cfg.conexao.host}:${cfg.conexao.portaRede}` };
    filaCache = { quando: Date.now(), valor };
    return valor;
  }
  if (!usbEscolhida(listarConexoes().usb)) {
    valor = { ok: false, texto: 'Impressora desligada ou sem cabo' };
    filaCache = { quando: Date.now(), valor };
    return valor;
  }
  if (!cfg.fila || plataforma.WINDOWS) {
    valor = { ok: true, texto: 'Impressora pronta (cabo direto)' };
    filaCache = { quando: Date.now(), valor };
    return valor;
  }
  try {
    const env = { ...process.env, LANG: 'C', LC_ALL: 'C' };
    const txt = execFileSync('/usr/bin/lpstat', ['-p', cfg.fila], { timeout: 4000, env }).toString();
    const parados = execFileSync('/usr/bin/lpstat', ['-o', cfg.fila], { timeout: 4000, env }).toString().trim().split('\n').filter(Boolean).length;
    if (/disabled|desativad/i.test(txt)) valor = { ok: true, texto: 'Fila pausada no macOS (reativa sozinha ao imprimir)' };
    else if (/offline|not connected|unable|waiting for printer|desconectad|aguardando a impressora/i.test(txt)) valor = { ok: false, texto: 'Impressora desligada ou sem cabo' };
    else valor = { ok: true, texto: parados ? `Imprimindo (${parados} na fila)` : 'Impressora pronta' };
  } catch (e) {
    valor = { ok: false, texto: 'Fila não encontrada no macOS' };
  }
  filaCache = { quando: Date.now(), valor };
  return valor;
}

// Parte preta da imagem (0 a 1). Etiqueta quase em branco indica falha na montagem.
function cobertura(img) {
  let n = 0;
  for (let i = 0; i < img.bits.length; i++) n += img.bits[i];
  return n / img.bits.length;
}

// ---------- pedidos (o que chegou e o estado de cada etiqueta) ----------
const pedidos = []; // mais novo primeiro
const imagens = new Map(); // jid -> imagem em memória
const recentes = new Map(); // evita o mesmo envio duas vezes em sequência (clique duplo)
const porNumero = new Map(); // número do envio -> por onde e quando chegou
let seq = 0;

function carimbo() {
  return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

// ---------- histórico em disco (logs/historico-fila.json + previa/<jid>.png) ----------
const vendas = require('./vendas');
vendas.iniciar(DADOS);
const ARQ_HIST = path.join(DADOS, 'logs', 'historico-fila.json');
const MAX_HIST = 5000; // trava de segurança além dos dias
let gravado = '';
function podarHistorico() {
  const limite = Date.now() - cfg.historicoDias * 864e5;
  for (let i = pedidos.length - 1; i >= 0; i--) {
    const p = pedidos[i];
    // fila viva (aguardando/imprimindo/falhou com nova tentativa) nunca some por idade
    const viva = p.estado === 'aguardando' || p.estado === 'enviando';
    if ((new Date(p.hora).getTime() < limite && !viva) || i >= MAX_HIST) {
      pedidos.splice(i, 1); imagens.delete(p.jid);
      fs.rmSync(path.join(DADOS, 'previa', `${p.jid}.png`), { force: true });
    }
  }
  // memória: só as 40 mais recentes ficam com a imagem carregada; o resto lê da prévia ao reimprimir
  for (const p of pedidos.slice(40)) imagens.delete(p.jid);
}
function gravarHistorico(forcar = false) {
  try {
    const txt = JSON.stringify(pedidos);
    if (!forcar && txt === gravado) return;
    const tmp = `${ARQ_HIST}.tmp`;
    fs.writeFileSync(tmp, txt);
    // troca atômica: nunca fica meio arquivo. No Windows a troca falha (EPERM/EBUSY) se o arquivo estiver sendo
    // lido naquele instante (antivírus, indexador): tenta de novo por até ~1 s antes de desistir (11/12/2026)
    for (let t = 0; ; t++) {
      try { fs.renameSync(tmp, ARQ_HIST); break; } catch (e) {
        if (t >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
        const ate = Date.now() + 50; while (Date.now() < ate) { /* espera curta */ }
      }
    }
    gravado = txt;
  } catch (e) { log(`ERRO ao gravar o histórico da fila: ${e.message}`); }
}
(function carregarHistorico() {
  let lidos = [];
  try { lidos = JSON.parse(fs.readFileSync(ARQ_HIST, 'utf8')); } catch (_) { /* primeira vez ou arquivo ruim: começa vazio */ }
  if (!Array.isArray(lidos)) lidos = [];
  for (const p of lidos) {
    if (!p || typeof p.jid !== 'string' || !/^[0-9]+-[0-9]+$/.test(p.jid)) continue;
    if (!fs.existsSync(path.join(DADOS, 'previa', `${p.jid}.png`))) continue; // sem a imagem não dá para reimprimir
    // interrompida no meio pela reinicialização: não reenvia sozinha (evita etiqueta dobrada)
    if (!Array.isArray(p.eventos)) p.eventos = [{ quando: p.hora, tipo: 'chegou', detalhe: p.origem || '' }]; // histórico de antes da linha do tempo
    const interrompida = p.estado === 'enviando';
    if (interrompida) { p.estado = 'erro'; p.erro = 'a ponte reiniciou durante a impressão; confira o papel e reimprima se faltou'; p.eventos.push({ quando: new Date().toISOString(), tipo: 'falhou', detalhe: p.erro }); }
    // esperando a térmica (nunca saiu, falhou sem chegar a enviar) continua na reimpressão automática depois
    // de reiniciar a ponte (06/12: Carla e Andreia perderam a vez quando a ponte foi atualizada)
    p.repetir = p.repetir === true && !interrompida && p.estado === 'erro' && !p.impressoes;
    pedidos.push(p);
  }
  pedidos.sort((a, b) => (a.hora < b.hora ? 1 : -1));
  podarHistorico();
  // prévias sem pedido (sobras de versões antigas) saem
  const vivos = new Set(pedidos.map((p) => `${p.jid}.png`));
  for (const f of fs.readdirSync(path.join(DADOS, 'previa'))) if (!vivos.has(f)) fs.rmSync(path.join(DADOS, 'previa', f), { force: true });
  gravarHistorico(true);
  setInterval(() => gravarHistorico(), 3000).unref();
  setInterval(podarHistorico, 3600000).unref();
  process.on('exit', () => gravarHistorico());
})();

// imagem para reimprimir: da memória ou da prévia em disco (PNG 1 bit, sem perda)
function imagemDo(jid) {
  if (imagens.has(jid)) return imagens.get(jid);
  const arq = path.join(DADOS, 'previa', `${jid}.png`);
  if (!fs.existsSync(arq)) return null;
  const { PNG } = require('pngjs');
  const png = PNG.sync.read(fs.readFileSync(arq));
  const bits = new Uint8Array(png.width * png.height);
  for (let i = 0; i < bits.length; i++) bits[i] = png.data[i * 4] < 128 ? 1 : 0;
  return { l: png.width, a: png.height, bits };
}

// completa, em segundo plano e uma por vez, o nome das etiquetas guardadas antes de a ponte registrá-lo
async function completarNomes() {
  const { nomeDaImagem, TIPO_ENDERECO } = require('./endereco/nomes');
  const { lerLeituras } = require('./endereco/leitor');
  for (const p of [...pedidos]) {
    // Flex/Turbo do ML lidos antes de 04/12/2026 guardaram o tipo de endereço (RESIDENCIAL/COMERCIAL) como nome
    const flexAntigo = typeof p.nome === 'string' && TIPO_ENDERECO.test(p.nome) && /^envio/.test(p.tipo || '');
    if ((p.nome !== undefined && !flexAntigo) || !/^(\d{8,}|TikTok)/.test(p.id)) continue;
    const img = imagemDo(p.jid);
    if (!img) continue;
    try { p.nome = await nomeDaImagem(img, /^TikTok/.test(p.id)); } catch (_) { p.nome = ''; } // '' = já tentou
    if (flexAntigo && !/Flex|Turbo/.test(p.tipo)) {
      let turbo = false;
      try { turbo = (await lerLeituras(img)).some((linhas) => linhas.some((l) => /turbo/i.test(l.t))); } catch (_) { /* fica Flex */ }
      p.tipo = p.tipo.replace(/^envio/, `envio ${turbo ? 'Turbo' : 'Flex'}`);
    }
  }
  gravarHistorico();
}
if (!process.env.ETIQUETA_DADOS) setTimeout(() => completarNomes().catch(() => {}), 5000).unref();

// linha do tempo de cada etiqueta (o app mostra no detalhe da fila); até 30 eventos por etiqueta
function evento(p, tipo, detalhe = '') {
  if (!Array.isArray(p.eventos)) p.eventos = [];
  p.eventos.push({ quando: new Date().toISOString(), tipo, detalhe: String(detalhe).slice(0, 200) });
  if (p.eventos.length > 30) p.eventos.splice(1, p.eventos.length - 30);
  // Windows: parar a ponte (supervisor, Gerenciador de Tarefas) encerra o processo sem aviso, e a
  // gravação de 3 em 3 s perderia o último evento. Grava logo depois desta mudança terminar.
  if (plataforma.WINDOWS && !gravacaoAgendada) { gravacaoAgendada = true; setImmediate(() => { gravacaoAgendada = false; gravarHistorico(); }); }
}
let gravacaoAgendada = false;

// gancho do selo no envio (definido por servidor.js): (img, zpl) => img carimbada ou null
let seloNoEnvio = null;
function definirSeloNoEnvio(fn) { seloNoEnvio = typeof fn === 'function' ? fn : null; }

function registrar(id, tipo, origem, img) {
  const jid = `${carimbo()}-${++seq}`;
  const p = { jid, id, tipo, origem, canal: canalDe(origem, { id, tipo }), hora: new Date().toISOString(), estado: 'aguardando', erro: '', impressoes: 0 };
  evento(p, 'chegou', origem);
  fs.writeFileSync(path.join(DADOS, 'previa', `${jid}.png`), paraPng(img));
  pedidos.unshift(p);
  imagens.set(jid, img);
  podarHistorico();
  gravarHistorico();
  return p;
}

// Mercado Livre com a rua no lugar do nome de quem recebe: entra o nome do comprador (src/endereco/destinatario.js).
// Troca a imagem guardada, então a prévia mostra o mesmo que sai no papel. Sem certeza, a etiqueta fica como veio.
async function corrigirNome(p) {
  const { nomeEhEndereco, trocarNome } = require('./endereco/destinatario');
  if (!p || !nomeEhEndereco(p.nome) || !/^\d{8,14}$/.test(p.id || '') || !/^envio/.test(p.tipo || '')) return false;
  const { comprador, nick } = vendas.doEnvio(p);
  const img = comprador && imagemDo(p.jid);
  const nova = img && await trocarNome(img, { nome: p.nome, nick, comprador }).catch(() => null);
  if (!nova) { log(`Nome: ${p.id} veio com endereço no lugar do nome e não foi corrigido (${comprador ? 'linha do nome não reconhecida' : 'comprador ainda não conhecido'})`); return false; }
  imagens.set(p.jid, nova);
  fs.writeFileSync(path.join(DADOS, 'previa', `${p.jid}.png`), paraPng(nova));
  p.nome = comprador; gravarHistorico();
  evento(p, 'nome corrigido', 'a etiqueta veio com o endereço no lugar do nome');
  return true;
}

async function imprimirPedido(jid) {
  const p = pedidos.find((x) => x.jid === jid);
  await corrigirNome(p);
  const img = p && imagemDo(jid);
  if (!p || !img) throw new Error('etiqueta não encontrada no histórico (passou do prazo de guarda?)');
  if (p.tipo === 'erro') throw new Error('esta etiqueta não foi montada: imprima de novo pelo Mercado Livre ou pela Shopee (a ponte já aceita a nova tentativa)');
  p.estado = 'enviando';
  try {
    // trava aprendida com drivers TSPL prontos: não gastar etiqueta em branco
    if (cobertura(img) < 0.01) throw new Error('etiqueta saiu quase em branco na montagem; não foi enviada');
    if ((cfg.conexao || {}).tipo === 'computador' && !SAIDA_TESTE) {
      // vai pronta para o computador da impressora; a chave (computador + jid) não deixa sair duas vezes lá
      // fora do ar: falha na hora (sem 3 tentativas de rede por etiqueta) e sai sozinha quando ele responder
      if (!impRede().vivo()) throw new Error(impRede().motivo() || 'o outro computador está fora da rede');
      const chave = `${require('os').hostname().replace(/[^\w.-]/g, '').slice(0, 40)}:${p.jid}`;
      const r = await impRede().enviar({ chave, png: paraPng(img).toString('base64'), id: p.id || '', tipo: p.tipo || '', canal: p.canal || '', nome: p.nome || '', rastreio: p.rastreio || '', pedido: p.pedido || '' });
      p.estado = 'impresso'; p.erro = ''; p.impressoes++; p.conferido = false; delete p.suspeita; p.impressaEm = new Date().toISOString();
      p.impressaEmOutro = r.computador;
      evento(p, 'enviada para imprimir', `${r.computador}${r.repetida ? ' (já estava lá)' : ''}`);
      if (p.rastreio) marcarImpressoTikTok(p.rastreio); else marcarImpressoMl(p.id);
      apagarSeImprimiu(p.arquivo);
      return p;
    }
    // Bluetooth: compacta (faixas com tinta). A comprimida (BITMAP modo 3) fica só com cfg.compressao=true:
    // a OIA-8370-B imprimiu um teste pequeno, mas descartou etiquetas inteiras em 18/11/2026
    // cabo USB também vai compacta: a OIA-8370-B recebe ~17 KB/s mesmo no cabo (19/11/2026: 120 KB = 7 s
    // por etiqueta); a compacta manda só as faixas com tinta e a etiqueta seguinte sai logo depois
    await enviar((tipo) => semOffsetSeContinua(tipo === 'ble' && cfg.compressao === true ? paraTsplZlib(img, cfg.calib) : cfg.usbCheia === true && tipo !== 'ble' ? paraTspl(img, cfg.calib) : paraTsplCompacto(img, cfg.calib)), `${p.jid}-${p.id || 'teste'}-${p.tipo}`.replace(/[^\w.+-]+/g, '_'));
    p.estado = 'impresso'; p.erro = ''; p.impressoes++;
    p.conferido = false; delete p.suspeita; p.impressaEm = new Date().toISOString();
    evento(p, 'impressa', p.impressoes > 1 ? `${p.impressoes}ª vez` : '');
    if (p.rastreio) marcarImpressoTikTok(p.rastreio); else marcarImpressoMl(p.id);
    apagarSeImprimiu(p.arquivo);
    // fica no histórico (cfg.historicoDias) para reimprimir depois de um papel travado
  } catch (e) {
    p.estado = 'erro'; p.erro = e.message;
    evento(p, 'falhou', e.message);
    if (cfg.imprimir === 'direto' && !pausado(p.canal || canalDe(p.origem, p))) p.repetir = true;
    throw e;
  }
  return p;
}

// Etiquetas que outro computador da casa mandou pela rede (17/12/2026, bancada-rede.js /imprimir/receber).
// Cada uma chega pronta (PNG 1 bit da etiqueta montada lá) com uma chave única: repetir o envio não duplica.
// Sem impressora aqui, recusa tudo antes de registrar, e a etiqueta fica na fila do outro computador.
const recebidasRede = new Map(); // chave -> jid (as mais novas; o histórico também guarda p.chaveRede)
function receberDaRede(itens, { computador = '', usuario = '' } = {}) {
  const motivo = motivoSemImprimir();
  if (motivo) { log(`rede: ${itens.length} etiqueta(s) de ${computador} recusada(s): ${motivo}`); return { semImpressora: true, erro: `o computador da impressora está sem imprimir agora (${motivo})` }; }
  const { PNG } = require('pngjs');
  const resultado = [];
  for (const e of itens) {
    const chave = String((e && e.chave) || '').slice(0, 120);
    try {
      if (!/^[\w.:-]{6,120}$/.test(chave)) throw new Error('etiqueta sem chave');
      const ja = recebidasRede.get(chave) || (pedidos.find((p) => p.chaveRede === chave) || {}).jid;
      if (ja) { resultado.push({ chave, ok: true, jid: ja, repetida: true }); continue; }
      const canal = CANAIS.includes(e.canal) ? e.canal : '';
      if (canal && pausado(canal)) throw new Error(`impressão pausada aqui (${canal})`);
      const png = PNG.sync.read(Buffer.from(String(e.png || ''), 'base64'));
      if (png.width < 400 || png.width > 900 || png.height < 600 || png.height > 1400) throw new Error('imagem fora do tamanho de uma etiqueta 10x15');
      const bits = new Uint8Array(png.width * png.height);
      for (let i = 0; i < bits.length; i++) bits[i] = png.data[i * 4] < 128 ? 1 : 0;
      const id = String(e.id || '').slice(0, 60), tipo = String(e.tipo || 'envio').slice(0, 40);
      const p = registrar(id, tipo, `rede: ${computador}`.slice(0, 60), { l: png.width, a: png.height, bits });
      if (canal) p.canal = canal;
      for (const k of ['nome', 'rastreio', 'pedido']) if (e[k]) p[k] = String(e[k]).slice(0, 80);
      p.chaveRede = chave;
      evento(p, 'veio da rede', `${computador}${usuario ? ` (${usuario})` : ''}`);
      recebidasRede.set(chave, p.jid);
      if (recebidasRede.size > 2000) recebidasRede.delete(recebidasRede.keys().next().value);
      naFilaDeImpressao(() => imprimirPedido(p.jid)).catch((err) => log(`ERRO ao imprimir ${p.id} vinda de ${computador}: ${err.message} (vai tentar de novo sozinho)`));
      resultado.push({ chave, ok: true, jid: p.jid });
    } catch (err) { resultado.push({ chave, ok: false, erro: err.message }); }
  }
  gravarHistorico();
  log(`rede: ${resultado.filter((r) => r.ok).length} de ${itens.length} etiqueta(s) de ${computador} na fila daqui`);
  return { ok: true, etiquetas: resultado };
}

// PDF 10x15 com as etiquetas escolhidas da fila (17/12/2026), para imprimir em outro computador.
// Baixar não marca como impressa: só registra o evento na etiqueta.
function pdfDaFila(jids) {
  const lista = [...new Set((Array.isArray(jids) ? jids : []).map(String))].slice(0, 200);
  const imgs = [], usadas = [];
  for (const jid of lista) {
    const p = pedidos.find((x) => x.jid === jid);
    if (!p || p.tipo === 'erro') continue;
    const img = imagemDo(jid);
    if (!img) continue;
    imgs.push(img); usadas.push(p);
  }
  if (!imgs.length) throw new Error('nenhuma das etiquetas escolhidas tem imagem guardada');
  const pdf = require('./pdf-etiquetas').pdfEtiquetas(imgs, { titulo: 'Etiquetas' });
  for (const p of usadas) evento(p, 'baixada', 'PDF para imprimir em outro computador');
  gravarHistorico();
  log(`fila: ${usadas.length} etiqueta(s) baixada(s) em PDF`);
  return { pdf, n: usadas.length };
}

function descartarPedido(jid) {
  const p = pedidos.find((x) => x.jid === jid);
  if (p && (p.estado === 'aguardando' || p.estado === 'erro')) { p.estado = 'descartado'; p.repetir = false; evento(p, 'descartada'); }
  return p;
}

// Rastreios do TikTok que já saíram na térmica (3 dias, em disco): a extensão confere e reimprime o
// que foi criado no TikTok mas não chegou aqui (TikTok lento, arquivo que não baixou).
const ARQ_IMPRESSOS_TT = path.join(DADOS, 'logs', 'tiktok-impressos.json');
let impressosTikTok = {};
try { impressosTikTok = JSON.parse(fs.readFileSync(ARQ_IMPRESSOS_TT, 'utf8')); } catch (_) { /* primeira vez */ }
function marcarImpressoTikTok(rastreio) {
  if (!rastreio) return;
  const lim = Date.now() - 3 * 864e5;
  for (const k of Object.keys(impressosTikTok)) if (impressosTikTok[k] < lim) delete impressosTikTok[k];
  impressosTikTok[rastreio] = Date.now();
  try { fs.writeFileSync(ARQ_IMPRESSOS_TT, JSON.stringify(impressosTikTok)); } catch (_) { /* fica na memória */ }
}
const rastreiosImpressosTikTok = () => Object.keys(impressosTikTok);
// Rastreios do TikTok que já estão na fila esperando a térmica (sem conexão ou na vez): a ponte imprime
// sozinha quando ela voltar; o robô da extensão não deve mandar de novo (06/12: NF 73 entrou 2 vezes).
const rastreiosNaFilaTikTok = () => pedidos.filter((p) => p.rastreio && (p.estado === 'aguardando' || p.estado === 'enviando' || (p.estado === 'erro' && p.repetir))).map((p) => p.rastreio);
// Mercado Livre: envios (id numérico do ZPL) já impressos, 3 dias. A automação da extensão consulta antes
// de clicar em "Imprimir etiqueta", para nunca mandar o mesmo envio duas vezes.
const ARQ_IMPRESSOS_ML = path.join(DADOS, 'logs', 'ml-impressos.json');
let impressosMl = {};
try { impressosMl = JSON.parse(fs.readFileSync(ARQ_IMPRESSOS_ML, 'utf8')); } catch (_) { /* primeira vez */ }
function marcarImpressoMl(envio) {
  if (!/^\d{8,14}$/.test(String(envio || ''))) return;
  const lim = Date.now() - 3 * 864e5;
  for (const k of Object.keys(impressosMl)) if (impressosMl[k] < lim) delete impressosMl[k];
  impressosMl[envio] = Date.now();
  try { fs.writeFileSync(ARQ_IMPRESSOS_ML, JSON.stringify(impressosMl)); } catch (_) { /* fica na memória */ }
}
const enviosImpressosMl = () => Object.keys(impressosMl);
// Shopee (16/12/2026): pacotes (número OFG do pacote) cuja etiqueta a automação da extensão já mandou, 5 dias.
// A extensão consulta antes de pedir o documento à Shopee: o mesmo pacote nunca sai duas vezes.
const ARQ_IMPRESSOS_SP = path.join(DADOS, 'logs', 'shopee-impressos.json');
let impressosSp = {};
try { impressosSp = JSON.parse(fs.readFileSync(ARQ_IMPRESSOS_SP, 'utf8')); } catch (_) { /* primeira vez */ }
function marcarImpressoSp(pacotes) {
  const lim = Date.now() - 5 * 864e5;
  for (const k of Object.keys(impressosSp)) if (impressosSp[k] < lim) delete impressosSp[k];
  for (const p of [].concat(pacotes || [])) if (/^[A-Z0-9]{6,40}$/i.test(String(p))) impressosSp[String(p)] = Date.now();
  try { fs.writeFileSync(ARQ_IMPRESSOS_SP, JSON.stringify(impressosSp)); } catch (_) { /* fica na memória */ }
}
const pacotesImpressosSp = () => Object.keys(impressosSp);
// ZIP "Térmica ZPL" que a extensão baixou na página da Shopee (sem passar por Downloads)
async function receberArquivoShopee(base64, pacotes) {
  const buf = Buffer.from(String(base64 || ''), 'base64');
  if (!buf.length || buf.length > 20 * 1024 * 1024) throw new Error('arquivo da Shopee vazio ou grande demais');
  let zpl = '';
  if (buf.toString('latin1', 0, 2) === 'PK') {
    for (const n of zip.nomes(buf).filter((x) => /\.(txt|zpl)$/i.test(x))) { const t = zip.extrair(buf, n).toString('utf8'); if (/\^XA/.test(t)) zpl += t + '\n'; }
  } else zpl = buf.toString('utf8');
  if (!/\^XA/.test(zpl)) throw new Error('o arquivo da Shopee não trouxe etiqueta ZPL');
  log(`Shopee (sem baixar): ${[].concat(pacotes || []).length} pacote(s)`);
  const feitos = await receberZpl(zpl, { origem: 'Shopee', esperarImpressao: false });
  marcarImpressoSp(pacotes);
  return { etiquetas: feitos.length };
}

// Uma fila de impressão para tudo (Mercado Livre, Shopee, TikTok, Downloads): as etiquetas saem na
// ordem em que ficaram prontas, uma atrás da outra, enquanto as seguintes ainda estão sendo montadas.
let filaImpressao = Promise.resolve();
let naFila = 0; // etiquetas na fila de impressão, contando a que está saindo agora
function naFilaDeImpressao(tarefa) {
  naFila++;
  const vez = filaImpressao.then(tarefa).finally(() => { naFila--; });
  filaImpressao = vez.catch(() => {});
  return vez;
}
// Sequência contínua: com OFFSET > 0 a impressora empurra o papel até o picote depois de cada
// etiqueta e puxa de volta antes da próxima ("recua e avança"). Se já há outra etiqueta esperando,
// esta sai com OFFSET 0 e a próxima emenda direto; só a última da sequência para no picote.
function semOffsetSeContinua(bytes) {
  if (cfg.sequenciaContinua === false || naFila <= 1) return bytes;
  const ini = bytes.toString('latin1', 0, Math.min(bytes.length, 4096));
  const m = ini.match(/OFFSET [\d.]+ mm\r\n/);
  if (!m || m[0] === 'OFFSET 0 mm\r\n') return bytes;
  return Buffer.concat([bytes.subarray(0, m.index), Buffer.from('OFFSET 0 mm\r\n', 'latin1'), bytes.subarray(m.index + m[0].length)]);
}

// Recebe ZPL (um ou vários envios), monta as etiquetas 10x15 e imprime ou segura para conferência.
async function receberZpl(zpl, { origem = 'manual', imprimir = cfg.imprimir === 'direto', modo = cfg.modo, danfesTikTok = null, esperarImpressao = true, repetir = false } = {}) {
  // repetir: a pessoa mandou imprimir de propósito (pelo Imprimir do Mac); não passa pela trava de repetido
  const envios = separarEnvios(zpl);
  if (!envios.length) throw new Error('ZPL sem etiqueta (^XA...^XZ)');
  const feitos = [];
  const impressoes = [];
  // TikTok: espera até 8 s o endereço que a extensão manda pelo rastreio; se não vier para uma
  // etiqueta, lê da própria etiqueta, e as próximas do mesmo arquivo não esperam de novo
  let esperaEndereco = 8000;
  for (const [n, envio] of envios.entries()) {
    // SHA1 normalizado: remove espaços e quebras de linha para que API e Downloads
    // com o mesmo conteúdo (mas formatação diferente) tenham o mesmo hash.
    const normalizado = envio.replace(/[\s\r\n]+/g, '');
    const hash = crypto.createHash('sha1').update(normalizado).digest('hex').slice(0, 10);
    const antes = recentes.get(hash);
    // Janela de 180s para TODOS os caminhos: ML manda por API e Downloads quase simultaneamente
    if (!repetir && antes && Date.now() - antes < 180000) {
      log(`ignorado envio repetido (SHA1 ${hash}) via ${origem} — já recebido há ${Math.round((Date.now() - antes) / 1000)}s`);
      feitos.ignorados = (feitos.ignorados || 0) + 1;
      continue;
    }
    recentes.set(hash, Date.now());
    // Extrai o número do envio para dedup secundária (caso o SHA1 difira por dados variáveis)
    const numero = (envio.match(/"id"\s*:\s*"(\d+)"/) || envio.match(/ID:(\d+)/i) || envio.match(/Envio\s+(\d{10,})/i) || [])[1];
    const outro = numero && porNumero.get(numero);
    if (!repetir && outro && Date.now() - outro.quando < 180000) {
      log(`envio ${numero} já veio por ${outro.origem}; ignorada a cópia que chegou por ${origem}`);
      feitos.ignorados = (feitos.ignorados || 0) + 1;
      continue;
    }
    if (numero) porNumero.set(numero, { origem, quando: Date.now() });
    let etiquetas;
    try {
      // padrão: faixa simples igual às outras plataformas; DANFE completo só com cfg.tiktokDanfeCompleto
      etiquetas = await montar(envio, modo, { ...(danfesTikTok && cfg.tiktokDanfeCompleto ? { danfes: danfesTikTok } : {}), esperarEnderecoMs: esperaEndereco });
      for (const e of etiquetas) if (e.aviso) { log(`TikTok: ${e.aviso}`); if (e.semExtensao) esperaEndereco = 0; }
      // selo FRÁGIL na etiqueta de envio dos pedidos com squishy (Padrões de impressão; desligado por padrão)
      if (seloNoEnvio && etiquetas.length && etiquetas[0].img && etiquetas[0].tipo !== 'fiscal') {
        try { const r = await seloNoEnvio(etiquetas[0].img, envio); if (r) etiquetas[0].img = r; } catch (e) { log(`selo no envio: ${e.message}`); }
      }
    } catch (e) {
      // nunca some em silêncio: libera para uma nova tentativa (não conta como repetido), guarda o
      // ZPL para ajuste e põe um item com o erro na fila do painel
      recentes.delete(hash);
      if (numero) porNumero.delete(numero);
      const idErro = numero || `sem-id-${n + 1}`;
      try {
        const dir = path.join(DADOS, 'logs', 'falhas');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${carimbo()}-${idErro}.zpl`), envio);
      } catch (_) { /* segue */ }
      const p = registrar(idErro, 'erro', origem, { l: 800, a: 1200, bits: new Uint8Array(800 * 1200) });
      p.estado = 'erro'; p.erro = `Não deu para montar a etiqueta: ${e.message}. Arquivo guardado em logs/falhas para ajuste.`;
      feitos.push(p); feitos.falhas = (feitos.falhas || 0) + 1;
      log(`ERRO ao montar o envio ${idErro} (via ${origem}): ${e.message}; ZPL guardado em logs/falhas`);
      continue;
    }
    const id = etiquetas[0].id || `sem-id-${n + 1}`;
    if (cfg.guardarHistorico) fs.writeFileSync(path.join(DADOS, 'recebidos', `${carimbo()}-${id}.zpl`), envio);
    // envio + documento fiscal que não couberam numa etiqueta só: guarda o ZPL neste computador
    // (fora do git, apagado em 7 dias) para dar para ajustar o modelo depois, mesmo sem histórico ligado
    if (etiquetas.some((e) => e.tipo === 'fiscal')) {
      try {
        const dir = path.join(DADOS, 'logs', 'nao-juntou');
        fs.mkdirSync(dir, { recursive: true });
        for (const f of fs.readdirSync(dir)) if (Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > 7 * 864e5) fs.rmSync(path.join(dir, f), { force: true });
        fs.writeFileSync(path.join(dir, `${carimbo()}-${id}.zpl`), envio);
        log(`envio ${id}: documento fiscal saiu em etiqueta separada; ZPL guardado em logs/nao-juntou para ajuste`);
      } catch (e) { log(`não guardou o ZPL de ${id}: ${e.message}`); }
    }
    for (const e of etiquetas) {
      const p = registrar(id, e.tipo, origem, e.img);
      if (e.rastreio) p.rastreio = e.rastreio;
      if (e.despachar) p.despachar = e.despachar; // prazo escrito na etiqueta: a Separação usa quando a planilha ainda não traz
      if (e.nome) p.nome = e.nome; // a fila mostra o mesmo nome do checklist
      if (e.pedido) p.pedido = e.pedido; // Shopee: número do pedido lido na etiqueta (a Separação liga ao rastreio)
      const rem = remetenteDe(envio);
      if (rem) p.remetente = rem;
      feitos.push(p);
      // fluxo contínuo: a etiqueta entra na fila de impressão e a próxima já começa a ser montada
      const sai = imprimir && !pausado(p.canal);
      if (imprimir && !sai) { evento(p, 'pausada', `impressão automática pausada (${p.canal})`); log(`pausado (${p.canal}): envio ${id} guardado na fila`); }
      if (sai) impressoes.push(naFilaDeImpressao(() => imprimirPedido(p.jid)).catch((err) => { p.repetir = true; log(`ERRO ao imprimir ${id}: ${err.message} (vai tentar de novo sozinho)`); }));
    }
    log(`${imprimir ? 'na fila de impressão' : 'aguardando conferência'}: envio ${id} via ${origem} (${etiquetas.map((e) => e.tipo).join(', ')})`);
    await new Promise((ok) => setImmediate(ok)); // deixa a impressão andar entre uma montagem e outra
  }
  // esperarImpressao=false: devolve assim que tudo foi montado e entrou na fila (o site do Mercado
  // Livre manda o próximo lote e ele já começa a ser montado enquanto este imprime)
  if (esperarImpressao) await Promise.all(impressoes);
  return feitos;
}

// remetente da etiqueta (quem vende): "NOME REMETENTE: Fulano" ou o cabeçalho "^FDFulano 1169409809" do ML.
// A cartinha da loja usa isso para pular etiquetas de outras lojas impressas aqui (ex.: Rabisque).
function remetenteDe(zpl) {
  const t = String(zpl || '');
  const m = t.match(/NOME REMETENTE:\s*([^\^]+)/i) || t.match(/\^FD([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ .'&-]{2,60}?)\s+\d{6,12}\^FS/);
  return m ? m[1].replace(/_[0-9A-F]{2}/gi, ' ').replace(/\s+/g, ' ').trim() : '';
}

// ---------- entrada por arquivo (.txt ou .zip do Mercado Livre e da Shopee) ----------
function lerZplDeArquivo(caminho) {
  const cab = Buffer.alloc(4);
  const fd = fs.openSync(caminho, 'r'); fs.readSync(fd, cab, 0, 4, 0); fs.closeSync(fd);
  if (cab.toString('latin1', 0, 2) !== 'PK') {
    const t = fs.readFileSync(caminho, 'utf8');
    return /\^XA/.test(t) ? t : '';
  }
  // zip: junta todos os .txt que tiverem ZPL (o PDF da declaração fica de fora)
  const buf = fs.readFileSync(caminho);
  const nomes = zip.nomes(buf).filter((n) => /\.(txt|zpl)$/i.test(n));
  let zpl = '';
  for (const n of nomes) {
    const t = zip.extrair(buf, n).toString('utf8');
    if (/\^XA/.test(t)) zpl += t + '\n';
  }
  return zpl;
}

// Apaga de vez o arquivo baixado quando todas as etiquetas que vieram dele já imprimiram.
// Enquanto alguma estiver parada na fila, o arquivo fica. Só vale para arquivos que a vigia importou.
function apagarSeImprimiu(arquivo) {
  if (!arquivo || !cfg.limparDownloads) return;
  if (motivoSemImprimir()) return; // impressora fora ou impressão desligada: o arquivo fica para usar em outro computador
  const dele = pedidos.filter((p) => p.arquivo === arquivo);
  if (!dele.length || !dele.every((p) => p.estado === 'impresso')) return;
  try {
    fs.rmSync(arquivo, { force: true });
    for (const p of dele) p.arquivo = '';
    log(`arquivo apagado depois de imprimir: ${path.basename(arquivo)}`);
  } catch (e) { log(`não deu para apagar ${path.basename(arquivo)}: ${e.message}`); }
}

// Vigia a pasta Downloads: etiqueta baixada do Mercado Livre ou da Shopee entra sozinha.
// Idempotente: cada arquivo (nome + tamanho + data) é processado uma vez só, mesmo após reiniciar.
const PASTA = plataforma.pastaDownloads();
const lotesTikTok = new Map(); // "<data>" do nome do arquivo -> { etiqueta, nfe }
function descartarNfeTikTok(caminho, nome) {
  log(`TikTok: ${nome} não imprime separado; o DANFE simplificado vai junto na etiqueta de envio`);
  if (cfg.limparDownloads && !motivoSemImprimir('tiktok')) { try { fs.rmSync(caminho, { force: true }); } catch (_) { /* fica */ } }
}
async function imprimirNfeSozinha(lote) {
  const l = lotesTikTok.get(lote);
  if (!l || !l.nfe || l.etiqueta) return;
  const { caminho, nome } = l.nfe; l.nfe = null;
  log(`TikTok: a etiqueta de envio do lote ${lote} não chegou em 10 min; imprimindo ${nome} sozinho`);
  try {
    const feitos = await receberZpl(lerZplDeArquivo(caminho), { origem: 'Downloads' });
    for (const p of feitos) p.arquivo = caminho;
    apagarSeImprimiu(caminho);
    for (const c of l.copias || []) if (cfg.limparDownloads) { try { fs.rmSync(c, { force: true }); } catch (_) { /* fica */ } }
    l.copias = [];
  } catch (e) { log(`ERRO ao imprimir ${nome}: ${e.message}`); }
}
// a NF-e e a etiqueta do mesmo lote podem sair com 1 ou 2 segundos de diferença no nome
// ("23-53-08_NF-e.txt" e "23-53-09_Shipping label.txt"): junta no lote já aberto até 5 s antes ou depois
function segundosDoLote(l) { const [mm, dd, h, mi, se] = l.split(/[-_]/).map(Number); return (((mm * 31 + dd) * 24 + h) * 60 + mi) * 60 + se; }
function loteTikTok(l) {
  if (!l) return l;
  if (lotesTikTok.has(l)) return l;
  const s = segundosDoLote(l);
  for (const k of lotesTikTok.keys()) if (Math.abs(segundosDoLote(k) - s) <= 5) return k;
  return l;
}
const ARQ_VISTOS = path.join(DADOS, 'logs', 'arquivos-vistos.json');
let vistos = {};
try { vistos = JSON.parse(fs.readFileSync(ARQ_VISTOS, 'utf8')); } catch (_) { /* primeira vez */ }
const vigia = { ativo: false, texto: 'Desligado' };
// .zip só com nome de etiqueta; .txt/.zpl qualquer nome (o TikTok baixa "<data>_Packing slip.txt" e
// "<data>_Shipping label.txt"), desde que o conteúdo seja ZPL (lerZplDeArquivo confere o ^XA)
const NOME_ETIQUETA = /etiqueta|shipping|label|envio|zpl|packing|slip|tiktok/i;
let varrendo = false;
async function varrerDownloads(inicial) {
  if (varrendo || !cfg.vigiarDownloads) { if (!cfg.vigiarDownloads) { vigia.ativo = false; vigia.texto = 'Desligado'; } return; }
  varrendo = true;
  try {
    const agora = Date.now();
    for (const nome of fs.readdirSync(PASTA)) {
      if (!/\.(zip|txt|zpl)$/i.test(nome) || (/\.zip$/i.test(nome) && !NOME_ETIQUETA.test(nome))) continue;
      const caminho = path.join(PASTA, nome);
      let st; try { st = fs.statSync(caminho); } catch (_) { continue; }
      if (!st.isFile() || st.size === 0 || st.size > 64 * 1024 * 1024 || (!/\.zip$/i.test(nome) && st.size > 8 * 1024 * 1024)) continue;
      const chave = `${nome}|${st.size}|${Math.round(st.mtimeMs)}`;
      if (vistos[chave]) continue;
      // o Chrome baixa em .crdownload e só renomeia no fim; a folga curta cobre outros navegadores
      if (agora - st.mtimeMs < 400) { setTimeout(varrerJa, 450); continue; } // ainda baixando: pega já já
      vistos[chave] = agora;
      // TikTok Shop: o mesmo lote vem em dois arquivos ("<data>_NF-e.txt" e "<data>_Shipping label.txt").
      // A etiqueta de envio já sai casada com a DANFE (chave + faixa fiscal), então o arquivo de NF-e
      // do mesmo lote não é impresso. Se a etiqueta não chegar em 10 minutos, a NF-e imprime sozinha.
      const lote = loteTikTok((nome.match(/^(\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_/) || [])[1]);
      if (!inicial && lote && /_NF-e/i.test(nome)) {
        const l = lotesTikTok.get(lote) || {};
        lotesTikTok.set(lote, l);
        if (l.etiqueta) { descartarNfeTikTok(caminho, nome); continue; }
        // o navegador às vezes baixa em dobro ("NF-e (1).txt"): guarda todas as cópias para apagar juntas
        if (l.nfe) { l.copias = (l.copias || []).concat(caminho); log(`TikTok: ${nome} é cópia de ${l.nfe.nome}; será apagado junto`); continue; }
        l.nfe = { caminho, nome, relogio: setTimeout(() => imprimirNfeSozinha(lote), 10 * 60 * 1000) };
        log(`TikTok: ${nome} guardado; a DANFE sai junto com a etiqueta de envio do mesmo lote (até 10 min)`);
        continue;
      }
      let danfesTikTok = null;
      if (!inicial && lote && /_Shipping label/i.test(nome)) {
        const l = lotesTikTok.get(lote) || {};
        lotesTikTok.set(lote, l);
        // o TikTok baixa a NF-e e a etiqueta quase juntas: espera a NF-e do lote por até 15 s
        if (!l.nfe && (!l.espera || agora - l.espera < 15000)) { if (!l.espera) l.espera = agora; delete vistos[chave]; continue; }
        l.etiqueta = true;
        if (l.nfe) {
          clearTimeout(l.nfe.relogio);
          try {
            const { separarEnvios: sep } = require('./etiqueta');
            danfesTikTok = [];
            for (const pg of sep(lerZplDeArquivo(l.nfe.caminho))) danfesTikTok.push((await montar(pg, 'cheio'))[0].img);
          } catch (e) { log(`TikTok: não li as páginas de ${l.nfe.nome} (${e.message}); sai a faixa simples`); danfesTikTok = null; }
          descartarNfeTikTok(l.nfe.caminho, l.nfe.nome); l.nfe = null;
          for (const c of l.copias || []) if (cfg.limparDownloads) { try { fs.rmSync(c, { force: true }); } catch (_) { /* fica */ } }
          l.copias = [];
        }
      }
      // na primeira volta só marca o que já existia, para não imprimir arquivo antigo
      if (!inicial) {
        try {
          const zpl = lerZplDeArquivo(caminho);
          if (zpl) {
            log(`arquivo novo em Downloads: ${nome}`);
            // não espera imprimir: o próximo arquivo (ex.: o 2º pacote de um lote grande) já entra e
            // as etiquetas dele vão para a mesma fila, sem buraco entre um pacote e outro
            receberZpl(zpl, { origem: 'Downloads', danfesTikTok }).then((feitos) => {
              // o arquivo só é apagado depois que TODAS as etiquetas dele imprimirem (ver apagarSeImprimiu)
              for (const p of feitos) p.arquivo = caminho;
              apagarSeImprimiu(caminho);
              // arquivo só com cópias do que já veio pelo site: não tem mais serventia
              if (!feitos.length && feitos.ignorados && cfg.limparDownloads) {
                try { fs.rmSync(caminho, { force: true }); log(`arquivo apagado (cópia do que já foi impresso): ${nome}`); } catch (_) { /* fica */ }
              }
            }).catch((e) => log(`ERRO ao ler ${nome}: ${e.message}`));
          }
        } catch (e) { log(`ERRO ao ler ${nome}: ${e.message}`); }
      }
    }
    for (const k of Object.keys(vistos)) if (agora - vistos[k] > 30 * 24 * 3600 * 1000) delete vistos[k];
    fs.writeFileSync(ARQ_VISTOS, JSON.stringify(vistos));
    vigia.ativo = true; vigia.texto = 'Vigiando a pasta Downloads';
  } catch (e) {
    vigia.ativo = false;
    vigia.texto = /EPERM|EACCES|not permitted/i.test(e.message) ? 'Sem permissão para ler a pasta Downloads' : `Pasta Downloads: ${e.message}`;
  }
  varrendo = false;
}
// arquivo novo em Downloads entra na hora (aviso do sistema); a volta a cada 1 s fica de reserva
let varrerDeNovo = false, relogioVigia = null;
async function varrerJa() {
  if (varrendo) { varrerDeNovo = true; return; }
  await varrerDownloads(false);
  if (varrerDeNovo) { varrerDeNovo = false; setTimeout(varrerJa, 150); }
}
function iniciarVigia() {
  varrerDownloads(true).then(() => {
    setInterval(varrerJa, 1000);
    try {
      fs.watch(PASTA, { persistent: false }, () => { clearTimeout(relogioVigia); relogioVigia = setTimeout(varrerJa, 200); });
    } catch (e) { log(`aviso de arquivo novo indisponível (${e.message}); conferindo a cada 1 s`); }
  });
}

// Reimpressão automática: no modo direto, etiqueta (TikTok, Mercado Livre, Shopee) que falhou por
// falta de conexão sai sozinha assim que alguma impressora estiver disponível, até 24 h depois.
// (06/12/2026: com a janela de 30 min, 7 etiquetas ficaram presas 1 h depois de a térmica voltar.)
// Só a primeira impressão: o que já saiu uma vez não volta sozinho. O mesmo envio repetido na fila
// (ex.: NF do TikTok mandada de novo com a térmica fora) sai uma vez só; as cópias são descartadas.
const JANELA_REENVIO = 24 * 3600 * 1000;
function escolherReenvio(lista, agora = Date.now()) {
  const imprimir = [], descartar = [];
  const jaSaiu = new Set(lista.filter((p) => p.estado === 'impresso' && p.id && agora - new Date(p.hora).getTime() < JANELA_REENVIO).map((p) => p.id));
  const vistos = new Set();
  // só as do mesmo dia: etiqueta de ontem não sai sozinha de manhã (fica para baixar ou imprimir escolhendo)
  const dia = (t) => new Date(t).toDateString();
  const candidatos = lista.filter((p) => p.repetir && p.estado === 'erro' && !p.impressoes && agora - new Date(p.hora).getTime() < JANELA_REENVIO && dia(p.hora) === dia(agora))
    .sort((a, b) => new Date(a.hora) - new Date(b.hora));
  for (const p of candidatos) {
    if (p.id && (jaSaiu.has(p.id) || vistos.has(p.id))) { descartar.push(p); continue; }
    if (p.id) vistos.add(p.id);
    imprimir.push(p);
  }
  return { imprimir, descartar };
}
let repetindo = false;
setInterval(async () => {
  if (repetindo || cfg.imprimir !== 'direto') return;
  const { imprimir, descartar } = escolherReenvio(pedidos.filter((p) => !pausado(p.canal || canalDe(p.origem, p))));
  if (!imprimir.length && !descartar.length) return;
  if (!conexoesDisponiveis().length) return;
  repetindo = true;
  for (const p of descartar) { p.estado = 'descartado'; p.repetir = false; evento(p, 'descartada', 'cópia do mesmo envio; saiu uma vez só'); log(`cópia repetida descartada: envio ${p.id}`); }
  for (const p of imprimir) {
    if (!conexoesDisponiveis().length) break;
    try { await naFilaDeImpressao(() => imprimirPedido(p.jid)); p.repetir = false; log(`reenviado sozinho: envio ${p.id}`); } catch (e) { p.repetir = true; }
  }
  repetindo = false;
}, 5000);

// Trabalho vindo do driver de sistema (qualquer programa do Mac). Cada página vira um item da
// fila, com prévia, igual às etiquetas dos marketplaces: aparece no painel, pode ser reimpressa
// e, se a impressora não estiver disponível, fica parada e sai sozinha quando ela voltar.
const { paginasDoTspl } = require('./previaTspl'); // mesmo leitor da prévia: o que a tela mostra é o que sai
let seqBruto = 0;
async function enviarBruto(bytes, { direto = false, rotulo = 'interno' } = {}) {
  // direto: TSPL montado pela própria ponte (estoque, selos, SKU, Full), já no rolo certo. Vai como está,
  // do mesmo jeito que a prévia desenha; só o trabalho do driver do Mac é remontado em páginas 10x15.
  if (direto) {
    if (bytes.length < 20 || !/SIZE \d/.test(bytes.toString('latin1', 0, Math.min(bytes.length, 4096)))) throw new Error('o trabalho não é TSPL');
    await enviar(() => bytes, `${carimbo()}-${rotulo}-${++seqBruto}`);
    return;
  }
  const inicio = bytes.toString('latin1', 0, Math.min(bytes.length, 4096));
  // o filtro do driver achou código ZPL no documento (arquivo .txt de etiqueta aberto e mandado
  // imprimir pelo Mac): desenha a etiqueta em vez de imprimir o código como texto
  if (inicio.startsWith('%ETIQUETA-ZPL')) {
    const zpl = bytes.toString('utf8').replace(/^%ETIQUETA-ZPL\r?\n/, '');
    const feitos = await receberZpl(zpl, { origem: 'Imprimir do Mac', repetir: true });
    log(`documento com código ZPL impresso pelo Mac: ${feitos.length} etiqueta(s) desenhada(s)`);
    return;
  }
  if (bytes.length < 20 || !/SIZE \d/.test(inicio)) throw new Error('o trabalho não é TSPL');
  const paginas = paginasDoTspl(bytes);
  if (!paginas.length) { // comando sem imagem: manda como veio
    await enviar(() => bytes, `${carimbo()}-driver-${++seqBruto}`);
    return;
  }
  const n = ++seqBruto;
  for (const [i, img] of paginas.entries()) {
    const p = registrar(`Documento ${n}${paginas.length > 1 ? ` (pág. ${i + 1})` : ''}`, 'impresso por outro programa', 'driver', img);
    if (cfg.imprimir === 'direto') await imprimirPedido(p.jid).catch((e) => { p.repetir = true; log(`ERRO ao imprimir ${p.id}: ${e.message} (vai tentar de novo sozinho)`); });
  }
  log(`${cfg.imprimir === 'direto' ? 'impresso' : 'aguardando conferência'}: documento ${n} do driver de sistema (${paginas.length} página(s))`);
}

// ---------- diagnóstico ----------
async function diagnostico(tipo) {
  if (tipo === 'regua') {
    const p = registrar('', 'régua de calibração', 'painel', await etiquetaRegua());
    await imprimirPedido(p.jid);
    return p;
  }
  const comandos = {
    autoteste: `${PREAMBULO}SELFTEST\r\n`,
    // <ESC>!R reinicia a impressora e apaga o que estava na memória dela (útil depois de papel travado)
    reiniciar: '\x1b!R',
    // enche de branco o que a impressora ainda esperava de uma etiqueta incompleta e fecha a linha
    destravar: '\xff'.repeat(130000) + '\r\n\r\nCLS\r\n',
    detectar: `${PREAMBULO}SIZE 100 mm,150 mm\r\nGAP ${cfg.calib.gapMm} mm,0 mm\r\nGAPDETECT\r\n`,
    avancar: `${PREAMBULO}SIZE 100 mm,150 mm\r\nGAP ${cfg.calib.gapMm} mm,0 mm\r\nFORMFEED\r\n`,
  };
  if (!comandos[tipo]) throw new Error('diagnóstico desconhecido');
  await enviar(() => Buffer.from(comandos[tipo], 'latin1'), `${carimbo()}-${tipo}`);
  return { tipo };
}

// O driver do fabricante está instalado? Mac: filtro e modelos que o instalador dele grava.
// Windows (11/12/2026): lista de drivers do Windows, lida em segundo plano a cada minuto (o PowerShell demora).
let driverWin = { instalado: false, modelos: 0, quando: 0 };
function lerDriverWindows() {
  if (Date.now() - driverWin.quando < 60000) return;
  driverWin.quando = Date.now();
  const cmd = "@(Get-PrinterDriver | Where-Object { $_.Name -match 'label|tspl|8370' -and $_.Manufacturer -notmatch '^Microsoft' }).Count";
  require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeout: 20000, windowsHide: true },
    (e, so) => { if (!e) { const n = parseInt(String(so).trim(), 10) || 0; driverWin = { instalado: n > 0, modelos: n, quando: driverWin.quando }; } });
}
function driverDoFabricante() {
  if (plataforma.WINDOWS) { lerDriverWindows(); return { instalado: driverWin.instalado, modelos: driverWin.modelos }; }
  try {
    const filtro = fs.existsSync('/Library/Printers/LabelPOS/rastertodlabel');
    const modelos = fs.readdirSync('/Library/Printers/PPDs/Contents/Resources').filter((n) => /^Label_TSPL/i.test(n)).length;
    return { instalado: filtro || modelos > 0, modelos };
  } catch (_) { return { instalado: false, modelos: 0 }; }
}

// Uma impressora com o NOSSO driver de sistema já está instalada neste Mac?
function driverProprio() {
  try { return fs.existsSync('/Library/Printers/EtiquetaTermica/rastertotspl'); } catch (_) { return false; }
}

// nome de quem recebe (lido da etiqueta) por envio/rastreio: a Separação mostra quando difere do comprador
function nomeDoEnvio(codigo) {
  const c = String(codigo || '');
  if (!c) return '';
  const p = pedidos.find((x) => x.nome && (x.id === c || x.rastreio === c));
  return p ? p.nome : '';
}
function estado() {
  const config = { ...cfg, conexao: conexaoSemChave(), loja: cfg.loja ? { url: cfg.loja.url, temChave: !!(cfg.loja.chave && cfg.loja.segredo) } : undefined, ml: cfg.ml ? { appId: cfg.ml.appId, conectado: !!(cfg.ml.tokens && cfg.ml.tokens.refresh) } : undefined, mlEtiquetas: cfg.mlEtiquetas ? { ligado: !!cfg.mlEtiquetas.ligado, contas: (cfg.mlEtiquetas.contas || []).map((c) => c.apelido) } : undefined };
  return { config, limites: LIMITES, bleVivo: bleVivo(), bt: Date.now() - bleInfo.quando < 8000 ? bleInfo.bt : undefined, sistema: plataforma.WINDOWS ? 'windows' : 'mac', conector: { instalado: plataforma.existe('bluetooth'), rodando: Date.now() - bleInfo.quando < 20000 }, driver: driverDoFabricante(), driverProprio: driverProprio(), vigia, fila: situacaoFila(), conexoes: listarConexoes(), pedidos: pedidos.map((p) => ({ ...p, ...vendas.doEnvio(p) })), log: ultimasLinhas.slice(-25).reverse() };
}

// TikTok sem baixar: a extensão lê os arquivos da janela "Imprimir resultado" direto da página e manda
// o conteúdo aqui (nada cai em Downloads). Mesma regra da vigia: a etiqueta de envio sai casada com a
// DANFE do mesmo lote; NF-e sem etiqueta no lote, ou outro documento, sai sozinho.
const LOTE_TT = /^(\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_/;
// A extensão às vezes manda a NF-e e a etiqueta do mesmo lote em chamadas separadas (17/12/2026: a
// DANFE do TikTok saiu sozinha e a etiqueta casada saiu logo depois). A NF-e sem etiqueta na chamada
// espera a etiqueta do lote; se a etiqueta casada já veio (antes ou depois), a NF-e não sai sozinha.
const ESPERA_NFE_TT = Math.max(1000, Number(process.env.ETIQUETA_TT_ESPERA_NFE_MS) || 2 * 60 * 1000); // o teste usa uma espera curta
const lotesTtSite = new Map(); // lote -> { nfe: { nome, zpl, relogio }, casada: quando, quando }
function loteTtSite(l) {
  if (!l) return '';
  for (const [k, v] of lotesTtSite) if (!v.nfe && Date.now() - v.quando > 30 * 60 * 1000) lotesTtSite.delete(k);
  for (const k of lotesTtSite.keys()) if (Math.abs(segundosDoLote(k) - segundosDoLote(l)) <= 5) return k;
  return l;
}
async function receberArquivosTikTok(arquivos, { esperaNfeMs = ESPERA_NFE_TT } = {}) {
  const lista = (Array.isArray(arquivos) ? arquivos : []).slice(0, 20)
    .map((a) => ({ nome: String((a && a.nome) || '').slice(0, 120), zpl: String((a && a.conteudo) || '') }))
    .filter((a) => /\^XA/i.test(a.zpl) && a.zpl.length <= 8 * 1024 * 1024);
  if (!lista.length) throw new Error('nenhum arquivo com etiqueta em ZPL');
  const lote = (a) => (a.nome.match(LOTE_TT) || [])[1] || '';
  const etiquetas = lista.filter((a) => /_Shipping label/i.test(a.nome));
  const nfes = lista.filter((a) => /_NF-e/i.test(a.nome));
  const outros = lista.filter((a) => !etiquetas.includes(a) && !nfes.includes(a));
  const usadas = new Set();
  const { separarEnvios: sep } = require('./etiqueta');
  let n = 0;
  for (const e of etiquetas) {
    // NF-e do mesmo lote (nome igual ou até 5 s de diferença); com um só par no envio, casa direto
    let par = nfes.find((x) => !usadas.has(x) && lote(x) && lote(e) && Math.abs(segundosDoLote(lote(x)) - segundosDoLote(lote(e))) <= 5)
      || (etiquetas.length === 1 && nfes.length === 1 ? nfes[0] : null);
    if (par) usadas.add(par);
    // NF-e do mesmo lote que chegou numa chamada anterior e está esperando: vai junto e não sai sozinha
    const k = loteTtSite(lote(e));
    const reg = k && lotesTtSite.get(k);
    if (!par && reg && reg.nfe) { clearTimeout(reg.nfe.relogio); par = reg.nfe; reg.nfe = null; }
    let danfesTikTok = null;
    if (par) {
      try { danfesTikTok = []; for (const pg of sep(par.zpl)) danfesTikTok.push((await montar(pg, 'cheio'))[0].img); }
      catch (err) { log(`TikTok: não li as páginas de ${par.nome} (${err.message}); sai a faixa simples`); danfesTikTok = null; }
    }
    log(`TikTok (sem baixar): ${e.nome}${par ? ' + ' + par.nome : ''}`);
    const feitos = await receberZpl(e.zpl, { origem: 'TikTok', danfesTikTok, esperarImpressao: false });
    n += feitos.length;
    // etiqueta que saiu casada (com a DANFE): a NF-e deste lote que chegar depois não sai sozinha
    if (k && feitos.some((p) => /^envio\b.*\+/i.test(p.tipo || ''))) {
      const r = lotesTtSite.get(k) || { quando: Date.now() };
      r.casada = Date.now(); r.quando = Date.now(); lotesTtSite.set(k, r);
    }
  }
  let aguardando = 0;
  for (const a of nfes.filter((x) => !usadas.has(x))) {
    const k = loteTtSite(lote(a));
    if (k) {
      const r = lotesTtSite.get(k) || { quando: Date.now() };
      lotesTtSite.set(k, r);
      if (r.casada) { log(`TikTok (sem baixar): ${a.nome} não sai sozinha; a DANFE já saiu junto com a etiqueta do lote`); continue; }
      if (r.nfe) { log(`TikTok (sem baixar): ${a.nome} é cópia de ${r.nfe.nome}; ignorada`); continue; }
      const nfe = { nome: a.nome, zpl: a.zpl };
      nfe.relogio = setTimeout(() => {
        if (r.nfe !== nfe) return;
        r.nfe = null;
        log(`TikTok (sem baixar): a etiqueta do lote de ${a.nome} não chegou em ${Math.round(esperaNfeMs / 1000)} s; a NF-e sai sozinha`);
        receberZpl(a.zpl, { origem: 'TikTok', esperarImpressao: false }).catch((err) => log(`ERRO ao imprimir ${a.nome}: ${err.message}`));
      }, esperaNfeMs);
      if (nfe.relogio.unref) nfe.relogio.unref();
      r.nfe = nfe; r.quando = Date.now(); aguardando++;
      log(`TikTok (sem baixar): ${a.nome} guardada; a DANFE sai junto com a etiqueta de envio do mesmo lote`);
      continue;
    }
    log(`TikTok (sem baixar): ${a.nome}`);
    n += (await receberZpl(a.zpl, { origem: 'TikTok', esperarImpressao: false })).length;
  }
  for (const a of outros) {
    log(`TikTok (sem baixar): ${a.nome}`);
    n += (await receberZpl(a.zpl, { origem: 'TikTok', esperarImpressao: false })).length;
  }
  return { arquivos: lista.length, etiquetas: n, aguardando };
}

// fila sem montar o estado inteiro (o ícone da extensão consulta a cada 5 s)
const aguardandoNoCanal = (canal) => pedidos.filter((p) => p.estado === 'aguardando' && (p.canal || canalDe(p.origem, p)) === canal);
module.exports = { impRede, receberDaRede, pdfDaFila, receberArquivoShopee, pacotesImpressosSp, motivoSemImprimir, _escreverBle: escreverBle, definirSeloNoEnvio, aguardandoNoCanal, pausa, canalDe, pausado, CANAIS, remetenteDe, escolherReenvio, nomeDoEnvio, automacao, lojaAtiva, bleSaude, conferirPapel, receberArquivosTikTok, ehTermica, usbEscolhida, conexoesDisponiveis, DADOS, rastreiosImpressosTikTok, rastreiosNaFilaTikTok, enviosImpressosMl, enviarBruto, bleInformar, lerZplDeArquivo, iniciarVigia, bleProximo, bleTem, bleFeito, receberZpl, imprimirPedido, descartarPedido, diagnostico, salvarConfig, estado, log, cfg, RAIZ };
