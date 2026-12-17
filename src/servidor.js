#!/usr/bin/env node
// Ponte local que responde como o "Zebra Browser Print" (http://127.0.0.1:9100).
// O botão "Imprimir etiquetas" do Mercado Livre manda o ZPL para cá; a ponte monta a
// etiqueta 10x15 (envio + DACE) e imprime na térmica. Escuta SOMENTE em 127.0.0.1.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const plataforma = require('./plataforma');
let siteVisto = 0; // última vez que o site do Mercado Livre procurou a impressora
const { aguardandoNoCanal, pausa, CANAIS, automacao, lojaAtiva, bleSaude, conferirPapel, enviarBruto, bleInformar, lerZplDeArquivo, iniciarVigia, bleProximo, bleFeito, receberZpl, imprimirPedido, descartarPedido, diagnostico, salvarConfig, estado, log, cfg, RAIZ, DADOS } = require('./impressora');
const loja = require('./loja');
loja.iniciar({ cfg, log, RAIZ: DADOS });
const ml = require('./ml');
ml.iniciar({ cfg, log, RAIZ: DADOS, loja });
ml.aoSalvarConfig(() => salvarConfig({}));
// etiquetas que chegaram com a impressão pausada e ainda não saíram
const esperando = (canal) => aguardandoNoCanal(canal);
const impressaoEstado = () => ({ pausa: { ...pausa() }, esperando: Object.fromEntries(CANAIS.map((c) => [c, esperando(c).length])), conferirTudo: cfg.imprimir === 'conferir' });
const separacao = require('./separacao');
const vendas = require('./vendas');
const folha = require('./folha');
separacao.iniciar({ log, RAIZ, nomeDoEnvio: (c) => require('./impressora').nomeDoEnvio(c) });
// arquivos fixos (cartinha da loja) e regras Quando/Se/Então, na impressora de folha (nunca na térmica)
// ação "checklist" das regras: pacotes do lote da separação (de hoje ou todos) que passam no SE da regra
async function checklistDaRegra({ fila, copias = 1, escopo = 'hoje', se = {} }) {
  const r = await separacao.repassar('GET', 'state', null);
  if (r.status !== 200) throw new Error('a separação não respondeu');
  const d = new Date(), hoje = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const { passaSe } = require('./arquivos');
  const itens = (JSON.parse(r.corpo).items || []).filter((i) => (escopo === 'todos' || i.ship_late || (i.ship_date && i.ship_date <= hoje)) && passaSe(i, se));
  if (!itens.length) return { itens: 0 };
  const pdf = await separacao.repassar('POST', 'pdf', JSON.stringify({ ids: itens.map((i) => i.id), allow_partial: true }));
  if (pdf.status !== 200) throw new Error((() => { try { return JSON.parse(pdf.corpo).erro; } catch (_) { return 'checklist não gerado'; } })());
  let feito;
  for (let c = 0; c < copias; c++) feito = await folha.imprimirPdf(pdf.corpo, fila, 'longo');
  return { itens: itens.length, fila: feito.fila || fila, trabalho: feito.trabalho };
}
const arquivos = require('./arquivos').iniciar({ dados: DADOS, log, folha, pedidos: () => estado().pedidos, filaPadrao: () => cfg.impressoraFolha || '', checklist: checklistDaRegra,
  contasMl: () => ((cfg.mlEtiquetas && cfg.mlEtiquetas.contas) || []).map((c) => c.apelido) });
// bancada de vídeo em outro computador da rede (07/12/2026): desligada até ligar no painel; só com login
const bancadaRede = require('./bancada-rede').criar({
  cfg, log, salvar: () => salvarConfig({}), dados: DADOS,
  imprimirRecebido: async (itens, quem) => require('./impressora').receberDaRede(itens, quem),
  permitirLocal: !!process.env.ETIQUETA_SAIDA_TESTE,
  lote: async () => { const r = await separacao.repassar('GET', 'state', null); if (r.status !== 200) throw new Error('a separação não respondeu'); const j = JSON.parse(r.corpo); return { items: j.items || [], embalagens: j.embalagens || {}, modalidades: j.modalidades || {}, cancelados: cancelados.todos() }; },
  marcarEmbalado: async (b) => { const r = await separacao.repassar('POST', 'embalado', JSON.stringify(b)); const j = JSON.parse(r.corpo); if (r.status !== 200) throw new Error(j.erro || 'não marquei'); return j; },
});
// 17/12/2026: versão instalada, versão nova e o botão Atualizar do painel (src/atualizacao.js)
const atualizacao = require('./atualizacao').criar({ raiz: RAIZ, dados: DADOS, cfg, log });
atualizacao.iniciar();
const mlEtiquetas = require('./mlEtiquetas');
mlEtiquetas.iniciar({ cfg, log, RAIZ: DADOS, receberZpl, salvarConfig: () => salvarConfig({}) });
// o Mercado Livre segue a chave geral + a caixa da loja (Configurações > Impressão automática). A caixa liga a
// automação pela extensão do Chrome (conta logada); a da API (mlEtiquetas) só roda se houver conta conectada.
function aplicarAutomacao() {
  const lig = lojaAtiva('mercadoLivre') && (cfg.mlEtiquetas.contas || []).length > 0;
  if (!!cfg.mlEtiquetas.ligado !== lig) mlEtiquetas.salvarConfig({ ligado: lig });
}
aplicarAutomacao();

// ---------- watchdog (doc/WATCHDOG.md) ----------
const emTeste = !!process.env.ETIQUETA_SAIDA_TESTE;
const { criarWatchdog, notificadorMac, registradorArquivo } = require('./watchdog');
const LABEL_CONECTOR = 'br.local.etiqueta-ml.bluetooth';
let pulsoExt = null; // último pulso da extensão (pendências fiscais do TikTok vêm nele)
const watchdog = criarWatchdog({
  notificar: notificadorMac({ ativo: !emTeste }),
  registrar: registradorArquivo(path.join(DADOS, 'logs'), log),
  reiniciarConector: () => { if (!emTeste) plataforma.reiniciarConector(LABEL_CONECTOR); },
  ler: () => {
    const e = estado();
    const usaBluetooth = e.conector.instalado && (cfg.conexao.tipo === 'ble' || (cfg.conexao.tipo === 'usb' && !require('./impressora').usbEscolhida(e.conexoes.usb)));
    const tiktok = lojaAtiva('tiktok');
    return {
      ble: bleSaude(), usaBluetooth, conectorInstalado: e.conector.instalado, conectorRodando: e.conector.rodando,
      pedidos: e.pedidos, imprimirDireto: cfg.imprimir === 'direto',
      temTrabalho: e.pedidos.some((p) => p.estado === 'erro' || p.estado === 'aguardando'),
      automacaoLigada: tiktok || lojaAtiva('mercadoLivre'), automacaoTikTok: tiktok || lojaAtiva('mercadoLivre'), // as duas lojas rodam pela extensão
    };
  },
});
if (!emTeste) { setTimeout(() => watchdog.rodar(), 15000).unref(); setInterval(() => watchdog.rodar(), 30000).unref(); }

// Pendências para o ícone vermelho da extensão: impressora/ponte, etiquetas com erro na fila,
// pedidos parados (sem NF-e) e automações que pararam (Mercado Livre aqui, TikTok pela extensão).
const pendenciasExtensao = new Map(); // fonte -> { texto, quando }
const cancelados = require('./cancelados').criar({ dados: DADOS, log });
// Mercado Livre Full: lista de preparação, análise, etiqueta do produto e conferência por volume
const full = require('./full');
const fullEnvios = full.criar({ dados: DADOS, log });
const mlFull = require('./mlFull').criar({ chamar: ml.chamar, conectado: ml.conectado, dados: DADOS, log });
// Padrões de impressão (selo FRÁGIL e outros avisos): modelos salvos, prévia e selo no envio
const padroes = require('./padroes').criar({ dados: DADOS, log });
const selos = require('./selos');
const previaTspl = require('./previaTspl');
const faixaSquishy = (m = {}) => selos.faixaEstoque(padroes.doSquishy(), Math.round((Number(m.larguraMm) || 35) * 8) - 32);
// cópia da prévia em <dados>/previa (as 20 mais novas de cada tipo), para conferir depois sem imprimir
function guardarPrevia(tipo, png) {
  const dir = path.join(DADOS, 'previa');
  try {
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    const nome = `${tipo}-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}.png`;
    fs.writeFileSync(path.join(dir, nome), png);
    const velhas = fs.readdirSync(dir).filter((f) => f.startsWith(`${tipo}-`)).sort().reverse().slice(20);
    for (const f of velhas) fs.rmSync(path.join(dir, f), { force: true });
    return path.join(dir, nome);
  } catch (e) { log(`prévia não guardada: ${e.message}`); return ''; }
}
function imgParaPng(img, escala = 1) {
  const { PNG } = require('pngjs');
  const p = new PNG({ width: img.l * escala, height: img.a * escala });
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const v = img.bits[Math.floor(y / escala) * img.l + Math.floor(x / escala)] ? 0 : 255, k = (y * p.width + x) * 4;
    p.data[k] = p.data[k + 1] = p.data[k + 2] = v; p.data[k + 3] = v ? 0 : 255; // fundo transparente
  }
  return PNG.sync.write(p);
}
// selo de um padrão no tamanho de cada rolo; "rascunho" vem da tela antes de salvar
async function seloDoPadrao(p, rolo, medidas) {
  const n = require('./padroes').normalizar({ nome: 'rascunho', ...p });
  return selos.montarSelo(n, selos.caixaDoRolo(rolo || n.rolo, medidas));
}
// selo no envio: só com a chave ligada e "squishy" escrito na etiqueta (título no DANFE/DACE ou no envio)
require('./impressora').definirSeloNoEnvio(async (img, zpl) => {
  if (!padroes.envioLigado() || !selos.ehSquishy(selos.textoDoZpl(zpl))) return null;
  const p = padroes.doSquishy();
  for (const [l, a] of [[36, 24], [30, 20], [24, 16], [28, 12], [22, 10], [18, 8]]) {
    const selo = await selos.montarSelo({ ...p, posicao: p.posicao === 'texto' ? 'texto' : 'esquerda', tamanhoMm: Math.min(p.tamanhoMm, a / 3) }, { l: l * 8, a: a * 8 });
    const r = selos.carimbar(img, selo);
    if (r) { log(`selo "${p.nome}" carimbado na etiqueta de envio (squishy)`); return r; }
  }
  log('selo no envio: sem espaço livre na etiqueta; saiu sem o selo para não encavalar');
  return null;
});
const produtosLoja = () => { try { return loja.estadoLoja().produtos || []; } catch { return []; } };
// medidas do rolo vindas da tela (as mesmas do Estoque); só números dentro de limites
function medidasRolo(o = {}) {
  const n = (v, min, max, pad) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : pad);
  return { larguraMm: n(o.larguraMm, 20, 108, 35), alturaMm: n(o.alturaMm, 15, 60, 25), colunas: Math.round(n(o.colunas, 1, 3, 3)), espacoColunasMm: n(o.espacoColunasMm, 0, 10, 2.2),
    margemEsqMm: n(o.margemEsqMm, 0, 10, 1), gapMm: n(o.gapMm, 0, 10, 2), densidade: Math.round(n(o.densidade, 1, 15, 8)), velocidade: Math.round(n(o.velocidade, 1, 6, 4)),
    folha: o.folha === true };
}
function pendencias() {
  const out = [...cancelados.pendencias()]; // cancelado depois de impresso vem primeiro: a etiqueta não pode sair
  const e = estado();
  if (!e.fila.ok) out.push({ tipo: 'impressora', texto: e.fila.texto });
  for (const p of e.pedidos) if (p.estado === 'erro') out.push({ tipo: 'etiqueta', texto: p.erro || `etiqueta ${p.id} com erro na fila` });
  for (const p of e.pedidos) if (p.estado === 'impresso' && p.suspeita) out.push({ tipo: 'etiqueta', texto: `${p.nome || p.id}: confira o papel, ${p.suspeita}` });
  out.push(...watchdog.falhas());
  out.push(...mlEtiquetas.pendencias());
  if (pulsoExt && pulsoExt.semAcessoMl && lojaAtiva('mercadoLivre') && Date.now() - pulsoExt.quando < 15 * 60000) {
    out.push({ tipo: 'automacao', texto: 'Mercado Livre: a extensão do Chrome está sem acesso ao site, por isso não emite nem imprime. Clique no ícone da extensão e em Permitir.' });
  }
  for (const [fonte, v] of pendenciasExtensao) if (Date.now() - v.quando < 6 * 3600 * 1000) out.push({ tipo: 'automacao', texto: `${fonte}: ${v.texto}` });
  return out;
}

// Pendências de dado fiscal (NF-e não sai porque falta NCM/origem no cadastro): uma linha por
// produto, com a página de edição dele. TikTok vem da extensão (pulso); Mercado Livre da ponte.
const URL_SEGURA = /^https:\/\/(seller-br\.tiktok\.com|(www|myaccount|vendedores)\.mercadolivre\.com\.br)\//;
function limparFiscal(f) {
  if (!f || typeof f !== 'object' || !/^\d{6,25}$/.test(String(f.pedido || ''))) return null;
  const produtos = (Array.isArray(f.produtos) ? f.produtos : []).slice(0, 10).map((p) => ({
    id: String(p.id || '').slice(0, 30), nome: String(p.nome || '').slice(0, 200), variacao: String(p.variacao || '').slice(0, 80),
    imagem: /^https:\/\//.test(p.imagem || '') ? String(p.imagem).slice(0, 500) : '', url: URL_SEGURA.test(p.url || '') ? String(p.url).slice(0, 300) : '',
  })).filter((p) => p.id);
  return { pedido: String(f.pedido), motivo: String(f.motivo || '').slice(0, 300), quando: Number(f.quando) || 0, produtos };
}
function pendenciasFiscais() {
  const recente = pulsoExt && Date.now() - pulsoExt.quando < 15 * 60000;
  const tiktok = recente ? pulsoExt.fiscais : [];
  const mlExt = recente ? pulsoExt.fiscaisMl || [] : [];
  const lista = [
    ...tiktok.map((f) => ({ loja: 'TikTok', ...f })),
    ...mlExt.map((f) => ({ loja: 'Mercado Livre', ...f })),
    ...mlEtiquetas.fiscais().map((f) => ({ loja: 'Mercado Livre', ...f })),
  ];
  // agrupa por produto: o mesmo produto travando vários pedidos vira uma linha só
  const porProduto = new Map();
  for (const f of lista) {
    const produtos = f.produtos.length ? f.produtos : [{ id: 'pedido-' + f.pedido, nome: `Pedido ${f.pedido}`, url: '' }];
    for (const p of produtos) {
      const k = f.loja + ':' + p.id;
      const g = porProduto.get(k) || { loja: f.loja, produto: p, pedidos: [], motivo: f.motivo, desde: f.quando };
      g.pedidos.push(f.pedido); g.desde = Math.min(g.desde || f.quando, f.quando || g.desde);
      porProduto.set(k, g);
    }
  }
  return { itens: [...porProduto.values()], tiktokConectado: !!pulsoExt && Date.now() - pulsoExt.quando < 5 * 60000 };
}

const DISPOSITIVO = {
  deviceType: 'printer',
  uid: 'etiqueta-ml-10x15',
  provider: 'com.zebra.ds.webdriver.desktop.provider.DefaultDeviceProvider',
  name: 'Termica 10x15 (ponte local)',
  connection: 'usb',
  version: 2,
  manufacturer: 'Zebra Technologies',
};

// Resposta do comando ~HQES sem erros. O site lê os caracteres 70, 84, 87 e 88.
const STATUS_OK = (() => {
  const cab = '\u0002\r\n\r\nPRINTER STATUS'.padEnd(49, ' ') + '\r\n';
  return `${cab}   ERRORS:         0 00000000 00000000\r\n   WARNINGS:       0 00000000 00000000\r\n\u0003`;
})();

// ---------- app do painel (React, build em src/web) ----------
const WEB = path.join(__dirname, 'web');
const roboImprimir = new Set(); // rastreios do TikTok que o robô da extensão imprime na próxima rodada
const ROTAS_APP = new Set(['/', '/fila', '/separacao', '/arquivos', '/estoque', '/full', '/padroes', '/mercado-livre', '/impressora', '/impressora/configurar', '/configuracoes']);
const TIPOS = { '.html': 'text/html;charset=UTF-8', '.js': 'text/javascript;charset=UTF-8', '.css': 'text/css;charset=UTF-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' };
const SEGURANCA = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer' };
function arquivoDoApp(rota) {
  if (!rota.startsWith('/assets/') && !rota.startsWith('/images/')) return null;
  const arq = path.normalize(path.join(WEB, rota));
  return arq.startsWith(WEB + path.sep) && fs.existsSync(arq) && fs.statSync(arq).isFile() ? arq : null;
}

const ORIGENS = /^https:\/\/([a-z0-9-]+\.)*(mercadolivre\.com\.br|mercadolibre\.com(\.[a-z]{2})?)$/i;
let respostaPendente = '';
let fila = Promise.resolve();

function cabecalhos(req) {
  const origem = req.headers.origin || '';
  const h = { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain;charset=UTF-8' };
  if (ORIGENS.test(origem)) {
    h['Access-Control-Allow-Origin'] = origem;
    h['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = req.headers['access-control-request-headers'] || 'content-type';
    h['Access-Control-Allow-Private-Network'] = 'true';
    h.Vary = 'Origin';
  }
  return h;
}

function corpo(req, limite = 32 * 1024 * 1024, bruto = false) {
  return new Promise((ok, erro) => {
    const partes = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limite) { erro(new Error('corpo grande demais')); req.destroy(); } else partes.push(c);
    });
    req.on('end', () => ok(bruto ? Buffer.concat(partes) : Buffer.concat(partes).toString('utf8')));
    req.on('error', erro);
  });
}

const servidor = http.createServer(async (req, res) => {
  const rota = req.url.split('?')[0];
  const h = cabecalhos(req);
  const origem = req.headers.origin || '';
  try {

    // ---------- ícone do painel (imagem pública, sem dado nenhum) ----------
    if (req.method === 'GET' && (rota === '/favicon.ico' || rota === '/icone.svg')) {
      const svg = rota === '/icone.svg';
      let img; // lê antes de responder: arquivo faltando vira 404, nunca derruba a ponte
      try { img = fs.readFileSync(path.join(__dirname, svg ? 'icone.svg' : 'favicon.ico')); } catch { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': svg ? 'image/svg+xml' : 'image/x-icon', 'Cache-Control': 'max-age=86400' });
      return res.end(img);
    }

    // ---------- painel local (só o próprio computador) ----------
    if (ROTAS_APP.has(rota) || rota === '/painel' || rota === '/ml/retorno' || rota.startsWith('/api/') || rota.startsWith('/assets/') || rota.startsWith('/images/')) {
      const host = (req.headers.host || '').toLowerCase();
      const proprio = [`127.0.0.1:${cfg.porta}`, `localhost:${cfg.porta}`];
      // a extensão do Chrome (ícone de pendências) só pode ler e avisar pendências; o resto é só do painel
      const daExtensao = /^chrome-extension:\/\/[a-p]{32}$/.test(origem) && (rota === '/api/pendencias' || rota === '/api/pendencias/extensao' || rota.startsWith('/api/impressao') || rota === '/api/tiktok/enderecos' || rota === '/api/tiktok/impressos' || rota === '/api/tiktok/arquivos' || rota === '/api/shopee/arquivo' || rota === '/api/shopee/impressos' || rota === '/api/pulso' || rota === '/api/ml/impressos' || rota === '/api/automacao/abertos' || rota === '/api/automacao/interromper' || rota === '/api/ml/compradores' || rota === '/api/produtos/medidas' || rota === '/api/tiktok/robo-log' || rota === '/api/tiktok/robo-imprimir' || rota === '/api/cancelados');
      if (!proprio.includes(host) || (origem && !daExtensao && !proprio.map((x) => `http://${x}`).includes(origem))) {
        res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('acesso negado');
      }
      // Chrome com o acesso da extensão a 127.0.0.1 retido (só o TikTok liberado): o background passa
      // a valer como site comum e precisa de CORS. Libera só a extensão e só as rotas acima.
      const cors = daExtensao ? { 'Access-Control-Allow-Origin': origem, Vary: 'Origin' } : {};
      if (req.method === 'OPTIONS' && daExtensao) {
        res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' });
        return res.end();
      }
      const json = (obj, cod = 200) => { res.writeHead(cod, { 'Content-Type': 'application/json;charset=UTF-8', 'Cache-Control': 'no-store', ...cors }); res.end(JSON.stringify(obj)); };
      // páginas originais: /painel sempre; /estoque quando aberta dentro do app (iframe) ou sem o app compilado
      const semApp = !fs.existsSync(path.join(WEB, 'index.html'));
      const embutida = req.headers['sec-fetch-dest'] === 'iframe';
      if (req.method === 'GET' && (rota === '/painel' || (rota === '/' && semApp))) {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=UTF-8', 'Cache-Control': 'no-store', ...SEGURANCA });
        return res.end(fs.readFileSync(path.join(__dirname, 'painel.html')));
      }
      if (req.method === 'GET' && rota === '/full' && (embutida || semApp)) {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=UTF-8', 'Cache-Control': 'no-store', ...SEGURANCA });
        return res.end(fs.readFileSync(path.join(__dirname, 'full.html')));
      }
      if (req.method === 'GET' && rota === '/estoque' && (embutida || semApp)) {
        res.writeHead(200, { 'Content-Type': 'text/html;charset=UTF-8', 'Cache-Control': 'no-store', ...SEGURANCA });
        return res.end(fs.readFileSync(path.join(__dirname, 'estoque.html')));
      }
      if (req.method === 'GET' && ROTAS_APP.has(rota)) {
        if (embutida) { res.writeHead(302, { Location: '/painel' }); return res.end(); } // app nunca dentro dele mesmo
        res.writeHead(200, { 'Content-Type': 'text/html;charset=UTF-8', 'Cache-Control': 'no-store', ...SEGURANCA });
        return res.end(fs.readFileSync(path.join(WEB, 'index.html')));
      }
      if (req.method === 'GET' && (rota.startsWith('/assets/') || rota.startsWith('/images/'))) {
        const arq = arquivoDoApp(rota);
        if (!arq) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': TIPOS[path.extname(arq)] || 'application/octet-stream', 'Cache-Control': rota.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'max-age=86400', 'X-Content-Type-Options': 'nosniff' });
        return res.end(fs.readFileSync(arq));
      }
      // separação do dia: repassa para o app Python (planilhas -> checklist A4)
      // checklist direto na impressora de folha (Brother, HP...), sem baixar
      if (req.method === 'GET' && rota === '/api/arquivos') return json(arquivos.estado());
      if (req.method === 'GET' && rota === '/api/arquivos/ver') {
        try {
          const a = arquivos.ler(new URL(req.url, 'http://x').searchParams.get('id') || '');
          res.writeHead(200, { 'Content-Type': a.tipo, 'Content-Disposition': `inline; filename="${encodeURIComponent(a.nome)}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          return res.end(a.conteudo);
        } catch (e) { return json({ erro: e.message }, 404); }
      }
      if (req.method === 'POST' && rota.startsWith('/api/arquivos/')) {
        try {
          const b = JSON.parse((await corpo(req, 30 * 1024 * 1024)) || '{}');
          const acao = rota.slice('/api/arquivos/'.length);
          if (acao === 'enviar') arquivos.adicionar(String(b.nome || ''), Buffer.from(String(b.base64 || ''), 'base64'));
          else if (acao === 'remover') arquivos.remover(String(b.id || ''));
          else if (acao === 'imprimir') return json({ ...(await arquivos.imprimir(String(b.id || ''), b.copias, String(b.fila || ''), { rascunho: b.qualidade !== 'normal', papel: b.papel || 'A4', ajustar: b.escala !== 'real' })), estado: arquivos.estado() });
          else if (acao === 'regra') return json({ regra: arquivos.salvarRegra(b), estado: arquivos.estado() });
          else if (acao === 'regra/ligar') arquivos.ligar(String(b.id || ''), b.ligada === true);
          else if (acao === 'regra/excluir') arquivos.excluirRegra(String(b.id || ''));
          else if (acao === 'regra/duplicar') arquivos.duplicarRegra(String(b.id || ''));
          else if (acao === 'regra/executar') { const u = await arquivos.executarAgora(String(b.id || '')); if (u.situacao === 'falhou') return json({ erro: u.erro, estado: arquivos.estado() }, 400); return json({ execucao: u, estado: arquivos.estado() }); }
          else return json({ erro: 'ação desconhecida' }, 404);
          return json(arquivos.estado());
        } catch (e) { log(`ERRO em arquivos: ${e.message}`); return json({ erro: e.message }, 400); }
      }
      if (req.method === 'GET' && rota === '/api/folha/impressoras') return json(await folha.impressoras(cfg.impressoraFolha));
      if (req.method === 'POST' && rota === '/api/folha/separacao') {
        try {
          const b = JSON.parse((await corpo(req, 2 * 1024 * 1024)) || '{}');
          const fila = String(b.fila || '') || (await folha.impressoras(cfg.impressoraFolha)).escolhida;
          const r = await separacao.repassar('POST', 'pdf', JSON.stringify({ ids: b.ids, allow_partial: b.allow_partial === true }));
          if (r.status !== 200) return json(JSON.parse(r.corpo), r.status);
          const feito = await folha.imprimirPdf(r.corpo, fila, Object.hasOwn(folha.LADOS, b.lados) ? b.lados : 'longo');
          salvarConfig({ impressoraFolha: fila }); // da próxima vez já vem escolhida
          log(`separação enviada para ${fila} (${feito.trabalho || 'sem número'}): ${feito.situacao}`);
          return json(feito);
        } catch (e) { log(`ERRO ao imprimir a separação: ${e.message}`); return json({ erro: e.message }, 400); }
      }
      const mSep = rota.match(/^\/api\/separacao\/([a-z]+)$/);
      if (mSep && (req.method === 'GET' || req.method === 'POST')) {
        try {
          const r = await separacao.repassar(req.method, mSep[1], req.method === 'POST' ? await corpo(req, 44 * 1024 * 1024) : null);
          const cab = { 'Content-Type': r.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' };
          for (const k of ['content-disposition', 'x-filename']) if (r.headers[k]) cab[k] = r.headers[k];
          res.writeHead(r.status, cab); return res.end(r.corpo);
        } catch (e) { log(`ERRO na separação: ${e.message}`); return json({ erro: e.message }, 502); }
      }
      if (req.method === 'GET' && rota === '/api/bancada-rede') return json(bancadaRede.estado());
      // imprimir em outro computador da casa (17/12/2026): procurar, parear (a senha só passa, não fica), usar, esquecer
      if (req.method === 'GET' && rota === '/api/impressao-rede') { const r = require('./impressora').impRede(); await r.conferir(); return json(r.estado()); }
      if (req.method === 'POST' && rota.startsWith('/api/impressao-rede/')) {
        try {
          const r = require('./impressora').impRede();
          const b = JSON.parse((await corpo(req, 16 * 1024)) || '{}');
          const acao = rota.slice('/api/impressao-rede/'.length);
          if (acao === 'achar') return json({ computadores: await r.achar() });
          if (acao === 'parear') return json(await r.parear({ host: String(b.host || '').trim(), porta: Number(b.porta) || 9180, usuario: String(b.usuario || '').toLowerCase().trim(), senha: String(b.senha || '') }));
          if (acao === 'esquecer') return json(r.esquecer());
          return json({ erro: 'ação desconhecida' }, 404);
        } catch (e) { log(`ERRO imprimir em outro computador: ${e.message}`); return json({ erro: e.message }, 400); }
      }
      if (req.method === 'POST' && rota === '/api/bancada-rede') {
        try { return json(await bancadaRede.configurar(JSON.parse((await corpo(req, 64 * 1024)) || '{}'))); }
        catch (e) { return json({ erro: e.message }, 400); }
      }
      if (req.method === 'GET' && rota === '/api/estado') return json({ ...estado(), siteVisto });
      if (rota === '/api/atualizacao' && req.method === 'GET') return json(atualizacao.estado());
      if (req.method === 'POST' && (rota === '/api/atualizacao/procurar' || rota === '/api/atualizacao/instalar')) {
        await corpo(req, 4 * 1024);
        // instalar troca o programa: só do próprio computador e só do painel (que manda X-Ponte)
        const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
        if (!local || req.headers['x-ponte'] !== '1') return json({ erro: 'só o painel deste computador pode atualizar' }, 403);
        return json(rota.endsWith('/procurar') ? await atualizacao.procurar() : await atualizacao.instalar());
      }
      if (req.method === 'GET' && rota === '/api/loja') return json(loja.estadoLoja());
      // volta do login do Mercado Livre (a página de retorno HTTPS repassa ?code e ?state para cá)
      if (req.method === 'GET' && rota === '/ml/retorno') {
        const q = new URL(req.url, 'http://x').searchParams;
        let destino = '/configuracoes?secao=mercado-livre&', aviso; // impressão automática fica em Configurações
        try {
          if (q.get('erro')) throw new Error('o Mercado Livre não autorizou (' + q.get('erro').slice(0, 60) + ')');
          const r = await ml.concluirRetorno(q.get('code'), q.get('state'));
          if (r.destino === 'etiquetas') { const c = await mlEtiquetas.adicionarComTokens(r.tokens); aviso = `ok:Conta ${c.apelido} conectada`; }
          else { destino = '/estoque?'; aviso = 'ok:Conta conectada'; ml.sincronizarAnuncios().catch(() => {}); }
        } catch (e) { aviso = 'erro:' + e.message; log(`ML retorno: ${e.message}`); }
        res.writeHead(302, { Location: `${destino}ml=${encodeURIComponent(aviso)}#sec-ml`, 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (req.method === 'GET' && rota === '/api/ml') return json(ml.estadoMl());
      if (req.method === 'GET' && rota === '/api/pendencias') return json({ pendencias: pendencias() });
      // pausa da impressão automática por canal (ícone da extensão e Fila de impressão)
      if (req.method === 'GET' && rota === '/api/impressao') return json(impressaoEstado());
      if (req.method === 'GET' && rota === '/api/saude/detalhe') return json(watchdog.detalhe());
      if (req.method === 'GET' && rota === '/api/pendencias-fiscais') return json(pendenciasFiscais());
      // robô do TikTok sem aba: pedidos de impressão à mão (por rastreio), entregues uma vez só
      if (req.method === 'GET' && rota === '/api/tiktok/robo-imprimir') { const lista = [...roboImprimir]; roboImprimir.clear(); return json({ rastreios: lista }); } // entrega uma vez só (o fetch do fundo da extensão vai sem Origin)
      if (req.method === 'POST' && rota === '/api/tiktok/robo-imprimir' && !daExtensao) {
        const { rastreios } = JSON.parse(await corpo(req) || '{}');
        for (const r of (Array.isArray(rastreios) ? rastreios : []).map(String).filter((x) => /^[0-9A-Z]{8,30}$/.test(x)).slice(0, 20)) roboImprimir.add(r);
        log(`robô TikTok: impressão à mão pedida para ${[...roboImprimir].join(', ')}`);
        return json({ rastreios: [...roboImprimir] });
      }
      if (req.method === 'POST' && rota === '/api/tiktok/robo-log') {
        // log do robô (uma linha por passo, com data e hora) e o gravador passivo da criação de etiqueta
        const b = JSON.parse(await corpo(req, 2 * 1024 * 1024) || '{}');
        const pasta = path.join(require('./impressora').DADOS, 'logs');
        const linhas = (Array.isArray(b.linhas) ? b.linhas : []).map((l) => String(l).replace(/[\r\n]+/g, ' ').slice(0, 500)).slice(0, 100);
        if (linhas.length) fs.appendFileSync(path.join(pasta, 'robo-tiktok.log'), linhas.join('\n') + '\n');
        const cap = (Array.isArray(b.captura) ? b.captura : []).slice(0, 10).map((c) => JSON.stringify({ quando: new Date().toISOString(), ...c }).slice(0, 60000));
        if (cap.length) {
          // teto de 10 MB (15/12/2026: chegou a 128 MB): passou do teto, o arquivo vira .1 e começa outro
          const arq = path.join(pasta, 'robo-tiktok-captura.jsonl');
          try { if (fs.statSync(arq).size > 10 * 1024 * 1024) fs.renameSync(arq, arq.replace(/\.jsonl$/, '.1.jsonl')); } catch (_) { /* ainda não existe */ }
          fs.appendFileSync(arq, cap.join('\n') + '\n');
        }
        return json({ ok: true });
      }
      if (req.method === 'GET' && rota === '/api/ml/fotos') {   // fotos do anúncio para o catálogo da visão (só leitura)
        try { return json(await mlEtiquetas.fotosDoAnuncio(new URL(req.url, 'http://x').searchParams.get('item'))); }
        catch (e) { return json({ erro: e.message }, e.definitivo ? 400 : 502); }
      }
      if (req.method === 'GET' && rota === '/api/cancelados') return json({ cancelados: cancelados.todos() });
      if (req.method === 'GET' && rota.startsWith('/api/full/')) {
        const q = new URL(req.url, 'http://x').searchParams;
        try {
          if (rota === '/api/full/envios') return json({ envios: fullEnvios.listar(), contaMl: ml.conectado(), checklist: full.CHECKLIST });
          if (rota === '/api/full/envio') {
            const e = fullEnvios.ler(q.get('id'));
            if (!e) return json({ erro: 'envio não encontrado' }, 404);
            const { leituras, ...resto } = e;
            const barras = {};
            for (const it of e.itens) { try { barras[it.codigoMl] = full.codificar128(it.codigoMl).larguras; } catch { /* código sem barras */ } }
            return json({ envio: resto, ultimas: leituras.slice(-8).reverse(), analise: full.analisar(e, produtosLoja()), avisosEtiqueta: full.etiquetas(e).avisos, barras, contaMl: ml.conectado() });
          }
          if (rota === '/api/full/estoque') {
            const e = fullEnvios.ler(q.get('id'));
            if (!e) return json({ erro: 'envio não encontrado' }, 404);
            const r = [];
            for (const it of e.itens) r.push(await mlFull.estoqueFull(it.codigoMl).catch((x) => ({ codigoMl: it.codigoMl, erro: x.message })));
            return json({ estoque: r });
          }
          if (rota === '/api/full/concorrencia') {
            return json(await mlFull.ficha({ ean: q.get('ean') || '', item: q.get('item') || '', titulo: q.get('titulo') || '' }, { forcar: q.get('forcar') === '1' }));
          }
        } catch (e) { return json({ erro: e.message, semConta: !!e.semConta }, e.semConta ? 409 : 400); }
      }
      if (req.method === 'POST' && rota === '/api/cancelados') {
        // o robô do TikTok avisa os pedidos cancelados depois de a etiqueta sair (o fetch do fundo da extensão vai sem Origin)
        const b = JSON.parse(await corpo(req, 64 * 1024) || '{}');
        return json({ novos: cancelados.registrar(b.cancelados), cancelados: cancelados.todos() });
      }
      if (req.method === 'GET' && rota === '/api/tiktok/impressos') return json({ rastreios: require('./impressora').rastreiosImpressosTikTok(), naFila: require('./impressora').rastreiosNaFilaTikTok() });
      if (req.method === 'GET' && rota === '/api/ml/impressos') {
        // envios do ML já impressos: a lista própria (3 dias) mais o histórico da fila (o que veio antes dela)
        const hist = estado().pedidos.filter((p) => p.impressoes > 0 && !p.rastreio && /^\d{8,14}$/.test(String(p.id))).map((p) => String(p.id));
        return json({ envios: [...new Set([...require('./impressora').enviosImpressosMl(), ...hist])] });
      }
      if (req.method === 'GET' && rota === '/api/ml-etiquetas') return json(mlEtiquetas.estado());
      if (req.method === 'GET' && rota === '/api/ml-etiquetas/autorizar') { try { return json({ url: mlEtiquetas.urlAutorizacao() }); } catch (e) { return json({ erro: e.message }, 400); } }
      if (req.method === 'GET' && rota === '/api/ml/autorizar') { try { return json({ url: ml.urlAutorizacao() }); } catch (e) { return json({ erro: e.message }, 400); } }
      if (req.method === 'GET' && rota === '/api/ble/proximo') return json(bleProximo(/^Mozilla\//.test(req.headers['user-agent'] || '')) || {});
      if (req.method === 'GET' && rota === '/api/ble/tem') return json({ tem: require('./impressora').bleTem() });
      const mPrevia = rota.match(/^\/api\/previa\/([0-9]+-[0-9]+)\.png$/);
      if (req.method === 'GET' && mPrevia) {
        const arq = path.join(DADOS, 'previa', `${mPrevia[1]}.png`);
        if (!fs.existsSync(arq)) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600' }); return res.end(fs.readFileSync(arq));
      }
      if (req.method === 'GET' && rota === '/api/padroes') return json(padroes.listar());
      const mPicto = rota.match(/^\/api\/selos\/picto\/([a-z]+)\.png$/);
      if (req.method === 'GET' && mPicto) {
        if (!selos.PICTOGRAMAS[mPicto[1]]) { res.writeHead(404); return res.end(); }
        const h = Math.max(16, Math.min(200, Number(new URL(req.url, 'http://x').searchParams.get('h')) || 64));
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600' });
        return res.end(imgParaPng(selos.pictograma(mPicto[1], h)));
      }
      if (req.method === 'GET' && rota === '/api/selo/faixa.png') {
        // faixa do topo da etiqueta de estoque (taça + FRÁGIL), no tamanho real em pontos: a prévia do Estoque usa
        const larg = Number(new URL(req.url, 'http://x').searchParams.get('larguraMm')) || 35;
        try {
          const img = await faixaSquishy({ larguraMm: Math.max(20, Math.min(108, larg)) });
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Selo-Y': String(selos.FAIXA.y) });
          return res.end(imgParaPng(img));
        } catch (e) { return json({ erro: e.message }, 400); }
      }
      if (req.method === 'POST' && rota === '/api/zpl') {
        // aceita o .txt ou o .zip inteiro (Mercado Livre e Shopee)
        const dados = await corpo(req, 64 * 1024 * 1024, true);
        const tmp = path.join(os.tmpdir(), `etiqueta-${process.pid}-${Date.now()}`);
        try {
          fs.writeFileSync(tmp, dados);
          const zpl = lerZplDeArquivo(tmp);
          if (!zpl) return json({ erro: 'o arquivo não tem etiqueta em ZPL' }, 400);
          return json(await receberZpl(zpl, { origem: 'painel', imprimir: false }));
        } catch (e) {
          log(`ERRO no painel (${rota}): ${e.message}`);
          return json({ erro: e.message }, 400);
        } finally { fs.rmSync(tmp, { force: true }); }
      }
      if (req.method === 'POST' && rota === '/api/full/importar-pdf') {
        // lista de preparação do envio Full (PDF que o Mercado Livre entrega), lida aqui no computador
        try {
          const lido = full.lerPreparacao(await full.textoDoPdf(await corpo(req, 15 * 1024 * 1024, true)));
          return json({ envio: fullEnvios.importar(lido), avisos: lido.avisos });
        } catch (e) { log(`ERRO Full importar PDF: ${e.message}`); return json({ erro: e.message }, 400); }
      }
      if (req.method === 'GET' && rota === '/api/shopee/impressos') return json({ pacotes: require('./impressora').pacotesImpressosSp() });
      if (req.method === 'POST' && rota === '/api/shopee/arquivo') {
        // 16/12/2026: ZIP "Térmica ZPL" que a automação da Shopee baixou na página (a ponte imprime)
        try {
          const { base64, pacotes } = JSON.parse(await corpo(req, 28 * 1024 * 1024) || '{}');
          const motivo = require('./impressora').motivoSemImprimir('shopee');
          if (motivo) { log(`Shopee: arquivo não recebido (${motivo}); o navegador baixa para Downloads`); return json({ erro: motivo, baixar: true }, 409); }
          return json(await require('./impressora').receberArquivoShopee(base64, pacotes));
        } catch (e) { log(`ERRO Shopee sem baixar: ${e.message}`); return json({ erro: e.message }, 400); }
      }
      if (req.method === 'POST' && rota === '/api/tiktok/arquivos') {
        // arquivos da janela "Imprimir resultado" do TikTok, lidos pela extensão sem baixar
        try {
          const { arquivos, dePagina } = JSON.parse(await corpo(req, 24 * 1024 * 1024) || '{}');
          // vindo da página (o navegador ia baixar): sem imprimir agora, recusa e o arquivo cai em Downloads
          const motivo = dePagina && require('./impressora').motivoSemImprimir('tiktok');
          if (motivo) { log(`TikTok: arquivo não recebido (${motivo}); o navegador baixa para Downloads`); return json({ erro: motivo, baixar: true }, 409); }
          return json(await require('./impressora').receberArquivosTikTok(arquivos));
        } catch (e) { log(`ERRO TikTok sem baixar: ${e.message}`); return json({ erro: e.message }, 400); }
      }
      if (req.method === 'POST') {
        const txt = await corpo(req);
        try {
          if (rota === '/api/impressao') { const b = JSON.parse(txt || '{}'); salvarConfig({ pausa: b.pausa || {} }); return json(impressaoEstado()); }
          if (rota === '/api/impressao/imprimir-esperando') {
            const { canal } = JSON.parse(txt || '{}');
            if (!CANAIS.includes(canal)) return json({ erro: 'canal desconhecido' }, 400);
            const lista = esperando(canal).reverse(); // ordem de chegada
            let n = 0;
            for (const p of lista) { try { await imprimirPedido(p.jid); n++; } catch (e) { log(`ERRO ao imprimir ${p.id} (esperando ${canal}): ${e.message}`); } }
            return json({ impressas: n, ...impressaoEstado() });
          }
          if (rota === '/api/config') { const r = salvarConfig(JSON.parse(txt || '{}')); aplicarAutomacao(); return json(r); }
          // pulso da extensão a cada minuto: prova que o caminho Chrome -> ponte funciona; leva o estado
          // da automação do TikTok e os pedidos travados por dado fiscal. A resposta devolve o que a
          // pessoa escolheu nas Configurações (o mais recente vence: app ou quadrinho).
          // pedidos ainda em aberto em cada loja (lidos pela extensão): a separação solta o que já saiu
          // comprador e apelido de cada envio do ML (a etiqueta traz só quem recebe): para a busca da Fila
          if (rota === '/api/ml/compradores') {
            const b = JSON.parse(txt || '{}');
            const lista = (Array.isArray(b.compradores) ? b.compradores : []).slice(0, 200).map((c) => ({
              code: /^\d{8,14}$/.test(String(c && c.envio)) ? String(c.envio) : '',
              order: /^\d{10,20}$/.test(String(c && c.venda)) ? String(c.venda) : '',
              comprador: String((c && c.comprador) || '').slice(0, 80), nick: String((c && c.nick) || '').slice(0, 40),
              // 16/12/2026: o que foi vendido no envio, para a Separação mostrar o produto e calcular a embalagem
              produtos: (Array.isArray(c && c.produtos) ? c.produtos : []).slice(0, 20).map((p) => ({
                titulo: String((p && p.titulo) || '').trim().slice(0, 160), variacao: String((p && p.variacao) || '').trim().slice(0, 120),
                sku: String((p && p.sku) || '').trim().slice(0, 60), qtd: Math.max(1, Math.min(999, parseInt(p && p.qtd, 10) || 1)),
                anuncio: /^MLB\d{6,14}$/.test(String(p && p.anuncio)) ? String(p.anuncio) : '',
              })).filter((p) => p.titulo),
            })).filter((c) => c.code);
            vendas.ligar(lista);
            return json({ ok: true, recebidos: lista.length });
          }
          if (rota === '/api/produtos/medidas') {
            // peso e medidas do pacote cadastrados no anúncio (TikTok, pela extensão): a Separação sugere a embalagem
            const b = JSON.parse(txt || '{}');
            const num = (v) => (Number(v) > 0 && Number(v) < 10000 ? Number(v) : null);
            const produtos = (Array.isArray(b.produtos) ? b.produtos : []).slice(0, 500).map((p) => {
              const m = Array.isArray(p && p.medidas) && p.medidas.length === 3 && p.medidas.every(num) ? p.medidas.map(Number) : null;
              return { chave: String((p && p.chave) || '').slice(0, 120), peso: num(p && p.peso), medidas: m, nome: String((p && p.nome) || '').slice(0, 80) };
            }).filter((p) => /^(sku|skuid|anuncio):./.test(p.chave) && (p.peso || p.medidas));
            if (!produtos.length) return json({ gravados: 0 });
            const r = await separacao.repassar('POST', 'medidas', JSON.stringify({ produtos }));
            return json(JSON.parse(r.corpo || '{}'), r.status);
          }
          if (rota === '/api/automacao/abertos') {
            const b = JSON.parse(txt || '{}');
            if (!['mercadoLivre', 'tiktok'].includes(b.loja) || !Array.isArray(b.pedidos)) return json({ erro: 'loja ou pedidos inválidos' }, 400);
            const pedidos = b.pedidos.map(String).filter((x) => /^\d{6,25}$/.test(x)).slice(0, 2000);
            const r = await separacao.repassar('POST', 'sincronizar', JSON.stringify({ loja: b.loja, pedidos, completo: b.completo === true }));
            const res2 = JSON.parse(r.corpo || '{}');
            if (res2.liberados) log(`separação: ${res2.liberados} pedido(s) do ${b.loja === 'tiktok' ? 'TikTok' : 'Mercado Livre'} saíram da fila e foram liberados${res2.zerado ? '; lote zerado' : ''}`);
            return json(res2, r.status);
          }
          if (rota === '/api/pulso') {
            const b = JSON.parse(txt || '{}');
            const a = automacao();
            // quem liga e desliga é só o app (Configurações > Impressão automática). 14/12/2026: a extensão
            // religava o TikTok por conta própria e a ponte aceitava como se fosse escolha da pessoa
            pulsoExt = {
              quando: Date.now(), versao: String(b.versao || '').slice(0, 20),
              fiscais: (Array.isArray(b.fiscais) ? b.fiscais : []).slice(0, 50).map(limparFiscal).filter(Boolean),
              fiscaisMl: (Array.isArray(b.fiscaisMl) ? b.fiscaisMl : []).slice(0, 50).map(limparFiscal).filter(Boolean),
              semAcessoMl: b.semAcessoMl === true,
            };
            watchdog.receberPulso({ automacao: b.automacao === true, sinalAba: Number(b.sinalAba) || 0, conferencia: String(b.conferencia || '').slice(0, 20), versao: pulsoExt.versao });
            // 15/12/2026: canal pausado = nada roda no Chrome para aquela loja (a aba da automação fecha e o navegador fica leve)
            const { pausado: pz } = require('./impressora');
            const roda = (l) => lojaAtiva(l) && !pz(l);
            return json({ automacao: { tiktok: roda('tiktok'), mercadoLivre: roda('mercadoLivre'), shopee: roda('shopee'), em: a.alteradoEm || 0 }, pausa: require('./impressora').pausa() });
          }
          // "Interromper a automação" no aviso da aba da automação (15/12/2026): só desmarca a loja.
          // Ligar de novo continua só no app (Configurações > Impressão automática).
          if (rota === '/api/automacao/interromper') {
            const loja = String(JSON.parse(txt || '{}').loja || '');
            if (!['mercadoLivre', 'tiktok', 'shopee'].includes(loja)) return json({ erro: 'loja desconhecida' }, 400);
            salvarConfig({ automacao: { lojas: { [loja]: false } } }); aplicarAutomacao();
            log(`impressão automática: ${loja} desligada pelo aviso da aba da automação`);
            return json({ ok: true, loja, ligada: lojaAtiva(loja) });
          }
          // ---------- loja virtual (WooCommerce) ----------
          if (rota === '/api/loja/config') { loja.salvarConfig(JSON.parse(txt || '{}')); salvarConfig({}); return json(loja.estadoLoja()); }
          if (rota === '/api/loja/sincronizar') { const n = await loja.sincronizar(); return json({ ...loja.estadoLoja(), importados: n }); }
          if (rota === '/api/loja/bipe') return json(await loja.bipar(JSON.parse(txt || '{}')));
          // ---------- Mercado Livre ----------
          if (rota === '/api/ml-etiquetas/autorizar') { await mlEtiquetas.adicionarConta(JSON.parse(txt || '{}').colado); return json(mlEtiquetas.estado()); }
          if (rota === '/api/ml-etiquetas/config') {
            const b = JSON.parse(txt || '{}');
            // liga/desliga do ML passa pela impressão automática por loja (uma fonte só da verdade)
            if (typeof b.ligado === 'boolean') { salvarConfig({ automacao: { ...(b.ligado ? { ligado: true } : {}), lojas: { mercadoLivre: b.ligado } } }); delete b.ligado; }
            mlEtiquetas.salvarConfig(b); aplicarAutomacao();
            return json(mlEtiquetas.estado());
          }
          if (rota === '/api/ml-etiquetas/rodada') { await mlEtiquetas.rodada(); return json(mlEtiquetas.estado()); }
          // endereços dos pedidos do TikTok (só na memória, 1 h), para escrever rua e número antes do complemento
          if (rota === '/api/tiktok/enderecos' || rota === '/api/tiktok/impressos') {
            const n = require('./etiqueta').registrarEnderecosTikTok(JSON.parse(txt || '{}').lista);
            log(`TikTok: ${n} endereço(s) recebido(s) da extensão`);
            return json({ recebidos: n });
          }
          if (rota === '/api/pendencias/extensao') {
            const { fonte, texto } = JSON.parse(txt || '{}');
            if (fonte) { if (texto) pendenciasExtensao.set(String(fonte).slice(0, 40), { texto: String(texto).slice(0, 300), quando: Date.now() }); else pendenciasExtensao.delete(String(fonte)); }
            return json({ pendencias: pendencias() });
          }
          if (rota === '/api/ml/config') { ml.salvarConfig(JSON.parse(txt || '{}')); return json(ml.estadoMl()); }
          if (rota === '/api/ml/autorizar') { await ml.concluirAutorizacao(JSON.parse(txt || '{}').colado); return json(ml.estadoMl()); }
          if (rota === '/api/ml/anuncios') { const n = await ml.sincronizarAnuncios(); return json({ ...ml.estadoMl(), lidos: n }); }
          if (rota === '/api/ml/vincular') { ml.vincular(JSON.parse(txt || '{}')); return json(ml.estadoMl()); }
          if (rota === '/api/ml/enviar-estoque') { const n = await ml.enviarTodos(); return json({ ...ml.estadoMl(), produtos: n }); }
          if (rota === '/api/loja/codigo') return json(await loja.definirCodigo(JSON.parse(txt || '{}')));
          if (rota === '/api/loja/gerar-ean') return json(await loja.gerarEan13(JSON.parse(txt || '{}')));
          if (rota === '/api/ble/estado') { const b = JSON.parse(txt || '{}'); bleInformar({ achadosSemConexao: Number.isInteger(b.achadosSemConexao) ? b.achadosSemConexao : 0, bt: Number.isInteger(b.bt) ? b.bt : undefined, conectada: b.conectada === true, solta: b.solta === true, nome: String(b.nome || '').slice(0, 60), jaRespondeu: b.jaRespondeu === true, respondeAgora: b.respondeAgora === true, estado: Number.isInteger(b.estado) ? b.estado : undefined }); return json({}); }
          if (rota === '/api/ble/feito') { const b = JSON.parse(txt || '{}'); bleFeito(Number(b.id), b.ok === true, String(b.erro || '').slice(0, 200)); return json({}); }
          if (rota === '/api/conferir-papel') {
            const b = JSON.parse(txt || '{}');
            const lista = (v) => (Array.isArray(v) ? v.map(String).slice(0, 5000) : []);
            return json(conferirPapel({ ok: lista(b.ok), falhou: lista(b.falhou) }));
          }
          if (rota === '/api/teste') return json(await diagnostico(JSON.parse(txt || '{}').tipo));
          if (rota === '/api/abrir-ajustes') {
            // abre a tela certa dos Ajustes do Sistema para a pessoa liberar a permissão
            const alvo = plataforma.TELAS[JSON.parse(txt || '{}').qual];
            if (!alvo) return json({ erro: 'tela desconhecida' }, 400);
            plataforma.abrir(alvo);
            return json({ ok: true });
          }
          if (rota === '/api/instalar-driver' && plataforma.WINDOWS) return json({ erro: 'o driver de sistema por enquanto existe só no Mac' }, 400);
          if (rota === '/api/driver-fabricante' && plataforma.WINDOWS) {
            // 11/12/2026: no Windows baixa (soma conferida) e abre o instalador do fabricante; o Windows pede o administrador
            const script = path.join(RAIZ, 'windows', 'driver-fabricante.ps1');
            if (!fs.existsSync(script)) return json({ erro: 'o script do driver não veio nesta instalação' }, 400);
            const f = require('child_process').spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Raiz', RAIZ, '-SemEsperar'],
              { detached: true, stdio: 'ignore', windowsHide: true });
            f.unref();
            log('driver do fabricante: baixando e abrindo o instalador (log em logs\\driver-fabricante.log)');
            return json({ ok: true });
          }
          if (rota === '/api/instalar-driver') {
            // driver de sistema: o próprio macOS pede a senha de administrador, na janela padrão dele
            const script = path.join(RAIZ, 'driver-mac', 'instalar-driver.sh');
            if (!fs.existsSync(script)) return json({ erro: 'o driver de sistema não veio nesta instalação' }, 400);
            const cmd = `do shell script quoted form of "${script.replace(/"/g, '')}" with administrator privileges`;
            const r = await new Promise((ok) => require('child_process').execFile('/usr/bin/osascript', ['-e', cmd], { timeout: 180000 }, (e, so, se) => ok({ e, se })));
            if (r.e) return json({ erro: /cancel/i.test(String(r.se)) ? 'instalação cancelada' : `não instalou: ${String(r.se || r.e.message).trim().slice(0, 160)}` }, 400);
            return json({ ok: true });
          }
          if (rota === '/api/driver-fabricante') {
            // driver do fabricante: baixa pelo link direto (o site só tem uma página que redireciona),
            // confere assinatura e abre o instalador da Apple, que pede a senha na tela dele
            const script = path.join(RAIZ, 'driver-mac', 'baixar-driver-fabricante.sh');
            if (!fs.existsSync(script)) return json({ erro: 'o script do driver não veio nesta instalação' }, 400);
            const f = require('child_process').spawn('/bin/bash', [script], { detached: true, stdio: 'ignore' });
            f.unref();
            log('driver do fabricante: baixando e abrindo o instalador (log em ~/Downloads/driver-etiqueta/baixar-driver.log)');
            return json({ ok: true });
          }
          if (rota.startsWith('/api/full/')) {
            const b = JSON.parse(txt || '{}');
            const imprimirLista = async (lista) => {
              const { paraTsplSku } = require('./etiqueta');
              await enviarBruto(paraTsplSku(lista, medidasRolo(b.opts)), { direto: true, rotulo: 'full' });
              return lista.length;
            };
            if (rota === '/api/full/salvar') return json(fullEnvios.salvar(b.id, b));
            if (rota === '/api/full/conferir') return json(fullEnvios.conferir(b.id, b.codigo, produtosLoja()));
            if (rota === '/api/full/desfazer') return json(fullEnvios.desfazer(b.id));
            if (rota === '/api/full/zerar') return json(fullEnvios.zerarConferencia(b.id));
            if (rota === '/api/full/remover') return json(fullEnvios.remover(b.id));
            if (rota === '/api/full/fechar-volume') {
              const r = fullEnvios.fecharVolume(b.id);
              if (b.imprimir) await imprimirLista([r.etiqueta]);
              return json(r);
            }
            if (rota === '/api/full/imprimir') {
              const e = fullEnvios.ler(b.id);
              if (!e) return json({ erro: 'envio não encontrado' }, 404);
              const an = full.analisar(e, produtosLoja());
              if (!an.podeEtiquetar && !b.mesmoComErro) return json({ erro: 'há produto com erro na análise; corrija antes de etiquetar' }, 400);
              const quantidades = {};
              for (const [k, v] of Object.entries(b.quantidades || {})) quantidades[String(k)] = Math.max(0, Math.min(999, Math.floor(Number(v) || 0)));
              let { etiquetas: lista, avisos } = full.etiquetas(e, { sobraPct: Number(b.sobra ?? 2), quantidades, larguraMm: medidasRolo(b.opts).larguraMm });
              if (b.so) lista = lista.filter((x) => x.barcode === String(b.so));
              if (b.teste) { const m = medidasRolo(b.opts); const g = require('./etiqueta').gradeFolha(m.larguraMm, m.alturaMm); lista = lista.slice(0, m.folha ? g.cols * g.lins : m.colunas); }
              if (!lista.length) return json({ erro: 'nenhuma etiqueta para imprimir' }, 400);
              const n = await imprimirLista(lista);
              log(`Full: envio ${e.id}: ${n} etiqueta(s) de produto${b.teste ? ' (teste)' : ''}`);
              return json({ ok: true, quantidade: n, avisos });
            }
            return json({ erro: 'rota do Full desconhecida' }, 404);
          }
          if (rota === '/api/padroes/salvar') return json(padroes.salvar(JSON.parse(txt || '{}').padrao));
          if (rota === '/api/padroes/duplicar') return json(padroes.duplicar(JSON.parse(txt || '{}').id));
          if (rota === '/api/padroes/excluir') return json(padroes.excluir(JSON.parse(txt || '{}').id));
          if (rota === '/api/padroes/envio') return json(padroes.envio(JSON.parse(txt || '{}').ligado === true));
          if (rota === '/api/padroes/previa' || rota === '/api/padroes/imprimir') {
            // prévia (PNG) ou impressão de "quantidade" selos sozinhos, no rolo de 3 colunas ou na folha 10x15
            const b = JSON.parse(txt || '{}');
            const p = b.id ? padroes.ler(b.id) : b.padrao;
            if (!p) return json({ erro: 'padrão não encontrado' }, 404);
            const rolo = selos.ROLOS[b.rolo] ? b.rolo : (selos.ROLOS[p.rolo] ? p.rolo : 'estoque3');
            const m = medidasRolo(b.opts);
            const selo = await seloDoPadrao(p, rolo, m);
            if (!selo) return json({ erro: 'o padrão está vazio' }, 400);
            const qtd = Math.max(1, Math.min(999, Math.floor(Number(b.quantidade) || 1)));
            if (rota === '/api/padroes/previa') {
              const porPagina = rolo === 'folha10x15' ? 8 : rolo === 'etiqueta10x15' ? 1 : m.colunas;
              const r = await previaTspl.png(selos.tsplSelos(selo, Math.min(qtd, porPagina), rolo, m), { etiquetas: rolo === 'estoque3' ? previaTspl.caixasRolo(m) : null });
              if (b.guardar) guardarPrevia('selo', r.png);
              res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Largura-Mm': String(r.l / 8), 'X-Altura-Mm': String(r.a / 8) });
              return res.end(r.png);
            }
            await enviarBruto(selos.tsplSelos(selo, qtd, rolo, m), { direto: true, rotulo: 'selos' });
            log(`selos: ${qtd} "${p.nome || 'sem nome'}" enviado(s) para a impressora (${selos.ROLOS[rolo].nome})`);
            return json({ ok: true, quantidade: qtd });
          }
          if (rota === '/api/sku/previa') {
            // prévia da primeira linha do rolo de estoque, do mesmo comando que vai para a impressora
            const { etiquetas, opts } = JSON.parse(txt || '{}');
            if (!Array.isArray(etiquetas) || !etiquetas.length) return json({ erro: 'lista de etiquetas vazia' }, 400);
            const m = medidasRolo(opts);
            const linha = etiquetas.slice(0, m.colunas);
            const o = { ...(opts || {}), ...m, folha: false };
            if (linha.some((e) => e && e.fragil)) o.selo = await faixaSquishy(m);
            const r = await previaTspl.png(require('./etiqueta').paraTsplSku(linha, o), { etiquetas: previaTspl.caixasRolo(m) });
            const arq = guardarPrevia('estoque', r.png);
            res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Arquivo': encodeURIComponent(path.basename(arq)) });
            return res.end(r.png);
          }
          if (rota === '/api/sku/imprimir') {
            const { etiquetas, opts } = JSON.parse(txt || '{}');
            if (!Array.isArray(etiquetas) || !etiquetas.length) return json({ erro: 'lista de etiquetas vazia' }, 400);
            const { paraTsplSku } = require('./etiqueta');
            const o = { ...(opts || {}) };
            if (etiquetas.some((e) => e && e.fragil)) o.selo = await faixaSquishy(medidasRolo(opts));
            const tspl = paraTsplSku(etiquetas, o);
            await enviarBruto(tspl, { direto: true, rotulo: 'sku' });
            log(`SKU: impressas ${etiquetas.length} etiqueta(s) via /api/sku/imprimir`);
            return json({ ok: true, quantidade: etiquetas.length });
          }
          if (rota === '/api/fila/baixar') {
            const { jids } = JSON.parse(txt || '{}');
            const { pdf, n } = require('./impressora').pdfDaFila(jids);
            const d = new Date(), z = (x) => String(x).padStart(2, '0');
            const nome = `Etiquetas-10x15-${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.pdf`;
            res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${nome}"`, 'X-Etiquetas': String(n), 'Cache-Control': 'no-store' });
            return res.end(pdf);
          }
          const mAcao = rota.match(/^\/api\/pedido\/([0-9]+-[0-9]+)\/(imprimir|descartar)$/);
          if (mAcao) return json(mAcao[2] === 'imprimir' ? await imprimirPedido(mAcao[1]) : descartarPedido(mAcao[1]));
        } catch (e) {
          log(`ERRO no painel (${rota}): ${e.message}`);
          return json({ erro: e.message }, 400);
        }
      }
      res.writeHead(404); return res.end();
    }

    if (req.method === 'OPTIONS') { res.writeHead(204, h); return res.end(); }
    // páginas de outros sites não podem usar a impressora
    if (origem && !ORIGENS.test(origem)) { res.writeHead(403, h); return res.end('origem nao permitida'); }

    if (origem && ORIGENS.test(origem)) siteVisto = Date.now(); // o site do marketplace já enxerga a ponte
    if (req.method === 'GET' && rota === '/default') { res.writeHead(200, h); return res.end(JSON.stringify(DISPOSITIVO)); }
    if (req.method === 'GET' && rota === '/available') { res.writeHead(200, h); return res.end(JSON.stringify({ printer: [DISPOSITIVO] })); }
    if (req.method === 'GET' && rota === '/config') { res.writeHead(200, h); return res.end(JSON.stringify({ application: { version: '1.3.2.489', build_number: 489, api_level: 5, platform: plataforma.WINDOWS ? 'windows' : 'macos', supportedConversions: {} } })); }
    if (req.method === 'GET' && rota === '/saude') { res.writeHead(200, h); return res.end('ok'); }

    if (req.method === 'POST' && rota === '/write') {
      const txt = await corpo(req);
      let dados = txt;
      try { dados = JSON.parse(txt).data ?? ''; } catch (_) { /* corpo já é o ZPL */ }
      if (/\^XA/i.test(dados)) {
        // responde logo e imprime em fila, um pedido por vez
        // a fila do site só ordena a montagem; a impressão segue na fila contínua da ponte
        fila = fila.then(() => receberZpl(dados, { origem: origem || 'local', esperarImpressao: false })).catch((e) => log(`ERRO ao receber: ${e.message}`));
      } else if (/~HQES/i.test(dados)) {
        respostaPendente = STATUS_OK;
      } else if (/~HS/i.test(dados)) {
        respostaPendente = '\u0002030,0,0,1245,000,0,0,0,000,0,0,0\u0003\r\n\u0002000,0,0,0,1,2,6,0,00000000,1,000\u0003\r\n\u00021234,0\u0003\r\n';
      } else {
        log(`comando ignorado: ${JSON.stringify(dados.slice(0, 60))}`);
      }
      res.writeHead(200, h); return res.end('');
    }
    if (req.method === 'POST' && rota === '/read') {
      await corpo(req);
      const r = respostaPendente; respostaPendente = '';
      res.writeHead(200, h); return res.end(r);
    }
    res.writeHead(404, h); res.end('');
  } catch (e) {
    log(`ERRO na rota ${rota}: ${e.message}`);
    res.writeHead(500, h); res.end('');
  }
});

// Porta para o driver de sistema: o macOS entrega aqui o trabalho já em TSPL (fila "socket://127.0.0.1:porta").
// O macOS não aceita programas de entrega de terceiros, então a entrega usa o envio por rede que já vem nele.
const portaDriver = Number(process.env.ETIQUETA_PORTA_DRIVER) || cfg.portaDriver || 9102;
net.createServer((c) => {
  const partes = [];
  let total = 0;
  c.setTimeout(120000, () => c.destroy());
  c.on('data', (d) => { total += d.length; if (total > 64 * 1024 * 1024) c.destroy(); else partes.push(d); });
  c.on('error', () => {});
  c.on('end', () => {
    fila = fila.then(() => enviarBruto(Buffer.concat(partes))).catch((e) => log(`ERRO no trabalho do driver: ${e.message}`));
  });
}).on('error', (e) => log(`ERRO na porta do driver (${portaDriver}): ${e.message}`)).listen(portaDriver, '127.0.0.1');

servidor.on('error', (e) => { log(`ERRO do servidor: ${e.message}`); process.exit(1); });
servidor.listen(cfg.porta, '127.0.0.1', () => { bancadaRede.aplicar(); iniciarVigia(); log(`ponte ativa em http://127.0.0.1:${cfg.porta} -> fila ${cfg.fila} (imprimir=${cfg.imprimir}); painel em http://127.0.0.1:${cfg.porta}/painel`); });
