// Arquivos fixos + regras "Quando / Se / Então" (07/12/2026).
// Arquivos (cartinha da loja, folheto...) ficam guardados e saem na impressora de folha, nunca na térmica.
// Cada regra: QUANDO (horários + dias da semana), SE (canal e conta das etiquetas), ENTÃO (imprimir um arquivo
// fixo, 1 por etiqueta ou número fixo; imprimir o checklist de separação). Cada horário roda uma vez por dia;
// Mac desligado no horário roda quando ligar, até 5 h depois; passou disso fica "pulado" com o motivo no log.
// Log com data e hora em logs/arquivos.log.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TOLERANCIA_MIN = 5 * 60; // depois disso o horário perdido é pulado (não imprime cartinha da manhã à noite)
const TIPOS = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
const MAX_BYTES = 20 * 1024 * 1024;
const CANAIS = ['ml', 'tiktok'];
const PAPEIS = ['A4', '10x15', 'A6'];
const TODOS_DIAS = [0, 1, 2, 3, 4, 5, 6];
const MAX_HISTORICO = 60;

// ---------- regras puras (testadas em teste/teste-arquivos.js) ----------
const canalDe = (p) => (/tiktok/i.test(`${p.tipo || ''} ${p.origem || ''} ${p.channel || ''}`) ? 'tiktok' : 'ml');
// conta VENDEDORA: só a impressão automática do ML grava (origem "ML <apelido>"). p.nick é o comprador, nunca usar.
const contaDe = (p) => ((String(p.origem || '').match(/^ML (.+)$/) || [])[1] || '').trim();
// loja que NÃO leva a cartinha: parte do nome do remetente ou da conta (sem acento, sem maiúscula), ex. "rabisque"
const semAcento = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const lojaFora = (p, fora = []) => fora.some((f) => f && [p.remetente, contaDe(p), p.origem].some((x) => semAcento(x).includes(semAcento(f).trim())));
// SE: canais vazio = qualquer; contas vazio = qualquer conta do ML (conta só filtra pedidos do Mercado Livre);
// lojasFora = etiquetas de outras lojas impressas aqui que não levam a nossa cartinha
function passaSe(p, se = {}) {
  if (se.lojasFora && se.lojasFora.length && lojaFora(p, se.lojasFora)) return false;
  const canal = canalDe(p);
  if (se.canais && se.canais.length && !se.canais.includes(canal)) return false;
  if (canal === 'ml' && se.contas && se.contas.length && !se.contas.includes(contaDe(p))) return false;
  return true;
}
// hora de cada etiqueta de envio: a 1ª impressão (reimpressão não conta de novo)
function primeiraImpressao(p) {
  const ev = (p.eventos || []).filter((e) => e.tipo === 'impressa').map((e) => Date.parse(e.quando)).filter(Number.isFinite);
  if (ev.length) return Math.min(...ev);
  return p.impressaEm ? Date.parse(p.impressaEm) : NaN;
}
// etiquetas de envio impressas pela 1ª vez em [desde, ate) que passam no SE: uma por envio, sem página fiscal
function contarEtiquetas(pedidos, desde, ate, se) {
  const ids = new Set();
  for (const p of pedidos || []) {
    if (!p || !p.impressoes || !/^envio/i.test(String(p.tipo || ''))) continue;
    if (!passaSe(p, se)) continue;
    const t = primeiraImpressao(p);
    if (t >= desde && t < ate) ids.add(String(p.id));
  }
  return ids.size;
}
const doisDig = (n) => String(n).padStart(2, '0');
const diaLocal = (d) => `${d.getFullYear()}-${doisDig(d.getMonth() + 1)}-${doisDig(d.getDate())}`;
const horaLocal = (d) => `${doisDig(d.getHours())}:${doisDig(d.getMinutes())}`;
const minutos = (h) => { const [a, b] = String(h).split(':').map(Number); return a * 60 + b; };
// horários de hoje que precisam de ação agora: [{ chave, hora, acao: 'rodar' | 'pular' }]
function pendentes(regra, agora) {
  if (!regra || !regra.ligada) return [];
  const q = regra.quando || {};
  if (!(q.dias || TODOS_DIAS).includes(agora.getDay())) return [];
  const hoje = diaLocal(agora), m = agora.getHours() * 60 + agora.getMinutes();
  const out = [];
  for (const h of [...(q.horarios || [])].sort()) {
    const chave = `${hoje} ${h}`;
    if (minutos(h) > m || (regra.ultimas || {})[chave]) continue;
    out.push({ chave, hora: h, acao: m - minutos(h) <= TOLERANCIA_MIN ? 'rodar' : 'pular' });
  }
  return out;
}
// próximo horário (até 8 dias à frente) que ainda não rodou
function proxima(regra, agora) {
  if (!regra || !regra.ligada) return null;
  const q = regra.quando || {};
  for (let d = 0; d <= 8; d++) {
    const dia = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + d);
    if (!(q.dias || TODOS_DIAS).includes(dia.getDay())) continue;
    for (const h of [...(q.horarios || [])].sort()) {
      const [a, b] = h.split(':').map(Number);
      const t = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate(), a, b);
      if (d === 0 && (t < agora || (regra.ultimas || {})[`${diaLocal(t)} ${h}`])) continue;
      return t.toISOString();
    }
  }
  return null;
}
// cópias de uma ação "arquivo" para N etiquetas: 0 = não imprime
const copiasDe = (acao, n) => (acao.copias && acao.copias.modo === 'fixo' ? Math.max(1, Number(acao.copias.n) || 1) : n);

function validarRegra(r, arquivos) {
  const nome = String(r.nome || '').trim().slice(0, 60);
  if (!nome) throw new Error('dê um nome para a regra');
  const q = r.quando || {};
  const horarios = [...new Set((q.horarios || []).map(String))].sort();
  if (!horarios.length) throw new Error('escolha pelo menos um horário');
  for (const h of horarios) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(h)) throw new Error(`horário inválido: ${h} (use HH:MM)`);
  const dias = [...new Set((q.dias || []).map(Number))].filter((d) => TODOS_DIAS.includes(d)).sort();
  if (!dias.length) throw new Error('escolha pelo menos um dia da semana');
  const se = r.se || {};
  const canais = [...new Set(se.canais || [])].filter((c) => CANAIS.includes(c));
  const contas = [...new Set((se.contas || []).map((c) => String(c).trim()).filter(Boolean))];
  const lojasFora = [...new Set((se.lojasFora || []).map((c) => String(c).trim().slice(0, 60)).filter(Boolean))].slice(0, 20);
  const entao = (r.entao || []).map((a) => {
    if (a.tipo === 'arquivo') {
      if (!arquivos.some((x) => x.id === a.arquivo)) throw new Error('escolha um arquivo da biblioteca');
      const modo = a.copias && a.copias.modo === 'fixo' ? 'fixo' : 'por_etiqueta';
      const n = Math.max(1, Math.min(500, Math.floor(Number(a.copias && a.copias.n) || 1)));
      return { tipo: 'arquivo', arquivo: a.arquivo, copias: { modo, n }, fila: String(a.fila || ''), qualidade: a.qualidade === 'normal' ? 'normal' : 'rascunho', papel: PAPEIS.includes(a.papel) ? a.papel : 'A4', escala: a.escala === 'real' ? 'real' : 'ajustar' };
    }
    if (a.tipo === 'checklist') return { tipo: 'checklist', fila: String(a.fila || ''), copias: Math.max(1, Math.min(10, Math.floor(Number(a.copias) || 1))), escopo: a.escopo === 'todos' ? 'todos' : 'hoje' };
    throw new Error('ação desconhecida');
  });
  if (!entao.length) throw new Error('adicione pelo menos uma ação em "Então"');
  return { nome, ligada: r.ligada !== false, quando: { horarios, dias }, se: { canais, contas, lojasFora }, entao };
}

// ---------- serviço ----------
function criar({ dados, log = () => {}, pedidos = () => [], folha, filaPadrao = () => '', checklist = null, contasMl = () => [], esperar = (ms) => new Promise((r) => setTimeout(r, ms)), agora = () => new Date(), downloads = process.env.ETIQUETA_DOWNLOADS || path.join(os.homedir(), 'Downloads') }) {
  const pasta = path.join(dados, 'arquivos');
  const meta = path.join(pasta, 'arquivos.json');
  const arqLog = path.join(dados, 'logs', 'arquivos.log');
  fs.mkdirSync(pasta, { recursive: true }); fs.mkdirSync(path.dirname(arqLog), { recursive: true });
  const registrar = (txt) => {
    const d = agora();
    try { fs.appendFileSync(arqLog, `${diaLocal(d)} ${horaLocal(d)}:${doisDig(d.getSeconds())} ${txt}\n`); } catch (_) { /* sem disco */ }
    log(`Arquivos: ${txt}`);
  };
  let st = { arquivos: [], regras: [], historico: [] };
  let lido = null;
  try { lido = JSON.parse(fs.readFileSync(meta, 'utf8')); } catch (_) { /* primeira vez */ }
  if (lido) st = { arquivos: lido.arquivos || [], regras: lido.regras || [], historico: lido.historico || [] };
  const gravar = () => { const tmp = meta + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(st, null, 2)); fs.renameSync(tmp, meta); };
  const caminho = (a) => path.join(pasta, a.arquivo);
  const novoId = () => crypto.randomBytes(6).toString('hex');

  // migração: o agendamento único (versão da manhã de 07/12) vira a 1ª regra
  if (lido && lido.agenda && !lido.regras) {
    const ag = lido.agenda;
    if (ag.acompanha && st.arquivos.some((x) => x.id === ag.acompanha)) {
      const nomeArq = (st.arquivos.find((x) => x.id === ag.acompanha).nome || 'Arquivo').replace(/\.(pdf|png|jpe?g)$/i, '');
      const ultimas = {};
      if (ag.ultima && ag.ultima.dia) ultimas[`${ag.ultima.dia} ${ag.hora || '07:00'}`] = { em: ag.ultima.em, qtd: ag.ultima.qtd, situacao: ag.ultima.situacao };
      st.regras.push({ id: novoId(), nome: nomeArq, ligada: ag.ligado !== false, quando: { horarios: [ag.hora || '07:00'], dias: [...TODOS_DIAS] }, se: { canais: [], contas: [] },
        entao: [{ tipo: 'arquivo', arquivo: ag.acompanha, copias: { modo: 'por_etiqueta', n: 1 }, fila: ag.fila || '', qualidade: 'rascunho', papel: 'A4', escala: 'ajustar' }],
        desde: (ag.ultima && ag.ultima.em) || null, ultimas });
    }
    gravar(); registrar('agendamento antigo convertido em regra');
  }

  function adicionar(nome, conteudo) {
    const ext = path.extname(String(nome)).toLowerCase();
    if (!TIPOS[ext]) throw new Error('envie PDF, PNG ou JPG');
    if (!conteudo || !conteudo.length) throw new Error('arquivo vazio');
    if (conteudo.length > MAX_BYTES) throw new Error('arquivo maior que 20 MB');
    if (ext === '.pdf' && conteudo.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('o arquivo não é um PDF válido');
    const id = novoId();
    const a = { id, nome: path.basename(String(nome)).slice(0, 120), arquivo: id + ext, tipo: TIPOS[ext], bytes: conteudo.length, em: agora().toISOString() };
    fs.writeFileSync(caminho(a), conteudo);
    st.arquivos.push(a);
    gravar(); registrar(`arquivo guardado: ${a.nome} (${Math.round(a.bytes / 1024)} KB)`);
    return a;
  }
  const regrasQueUsam = (id) => st.regras.filter((r) => (r.entao || []).some((x) => x.tipo === 'arquivo' && x.arquivo === id));
  function remover(id) {
    const a = st.arquivos.find((x) => x.id === id);
    if (!a) throw new Error('arquivo não encontrado');
    const usam = regrasQueUsam(id);
    if (usam.length) throw new Error(`o arquivo está na regra "${usam[0].nome}"; tire ele da regra antes de remover`);
    fs.rmSync(caminho(a), { force: true });
    st.arquivos = st.arquivos.filter((x) => x.id !== id);
    gravar(); registrar(`arquivo removido: ${a.nome}`);
  }
  function ler(id) {
    const a = st.arquivos.find((x) => x.id === id);
    if (!a) throw new Error('arquivo não encontrado');
    return { ...a, conteudo: fs.readFileSync(caminho(a)) };
  }
  // 3 tentativas com espera crescente (2 s, 4 s)
  async function tentar(rotulo, fn) {
    let ultimo;
    for (let t = 1; t <= 3; t++) {
      try { return await fn(); } catch (e) {
        ultimo = e; registrar(`${rotulo}: tentativa ${t} de 3 falhou (${e.message})`);
        if (t < 3) await esperar(2000 * t);
      }
    }
    throw ultimo;
  }
  async function imprimir(id, copias, fila, { rascunho = true, papel = 'A4', ajustar = true } = {}) {
    const a = ler(id);
    const f = fila || filaPadrao();
    const r = await tentar(a.nome, () => folha.imprimirArquivo(a.conteudo, a.arquivo, f, { copias, rascunho, papel, ajustar }));
    registrar(`${a.nome}: ${r.copias} cópia(s) para ${r.fila}, ${papel}${ajustar ? ' ajustado à folha' : ' tamanho real'}${rascunho ? ', rascunho' : ''} (${r.trabalho || 'sem número'}, ${r.situacao})`);
    return r;
  }

  const desdeDe = (r) => (r.desde ? Date.parse(r.desde) : agora().getTime() - 864e5);
  const previaDe = (r) => contarEtiquetas(pedidos(), desdeDe(r), agora().getTime(), r.se);
  function guardarHistorico(r, chave, u) {
    st.historico.unshift({ regra: r.id, nome: r.nome, chave, ...u });
    st.historico = st.historico.slice(0, MAX_HISTORICO);
    // ultimas: só os últimos 14 dias
    const corte = diaLocal(new Date(agora().getTime() - 14 * 864e5));
    for (const k of Object.keys(r.ultimas || {})) if (k.slice(0, 10) < corte) delete r.ultimas[k];
  }

  // executa uma regra (horário agendado ou "executar agora"): grava ANTES de mandar, para não repetir ao reiniciar
  async function executar(r, chave, motivo) {
    const fim = agora();
    const n = contarEtiquetas(pedidos(), desdeDe(r), fim.getTime(), r.se);
    r.ultimas = r.ultimas || {};
    const u = { em: fim.toISOString(), qtd: n, situacao: 'enviando', motivo, acoes: [] };
    r.ultimas[chave] = u; r.desde = fim.toISOString();
    gravar();
    registrar(`regra "${r.nome}" (${motivo}): ${n} etiqueta(s) desde a última vez`);
    for (const a of r.entao || []) {
      try {
        if (a.tipo === 'arquivo') {
          const c = copiasDe(a, n);
          if (!c) { u.acoes.push({ tipo: 'arquivo', situacao: 'nada' }); registrar(`regra "${r.nome}": nenhuma etiqueta, arquivo não impresso`); continue; }
          const feito = await imprimir(a.arquivo, c, a.fila, { rascunho: a.qualidade !== 'normal', papel: a.papel || 'A4', ajustar: a.escala !== 'real' });
          u.acoes.push({ tipo: 'arquivo', situacao: 'impresso', copias: feito.copias, fila: feito.fila, trabalho: feito.trabalho });
        } else if (a.tipo === 'checklist') {
          if (!checklist) throw new Error('checklist indisponível neste computador');
          const feito = await tentar('checklist', () => checklist({ fila: a.fila || filaPadrao(), copias: a.copias || 1, escopo: a.escopo || 'hoje', se: r.se }));
          if (!feito || !feito.itens) { u.acoes.push({ tipo: 'checklist', situacao: 'nada' }); registrar(`regra "${r.nome}": nenhum pacote para o checklist`); continue; }
          u.acoes.push({ tipo: 'checklist', situacao: 'impresso', itens: feito.itens, fila: feito.fila, trabalho: feito.trabalho });
          registrar(`regra "${r.nome}": checklist com ${feito.itens} item(ns) para ${feito.fila} (${feito.trabalho || 'sem número'})`);
        }
      } catch (e) {
        u.acoes.push({ tipo: a.tipo, situacao: 'falhou', erro: e.message });
        registrar(`regra "${r.nome}": ${a.tipo} não saiu depois de 3 tentativas (${e.message}); use "Executar agora"`);
      }
    }
    const sit = u.acoes.map((x) => x.situacao);
    u.situacao = sit.includes('falhou') ? 'falhou' : sit.includes('impresso') ? 'impresso' : 'nada';
    u.erro = (u.acoes.find((x) => x.erro) || {}).erro;
    guardarHistorico(r, chave, u);
    gravar();
    return u;
  }
  async function executarAgora(id) {
    const r = st.regras.find((x) => x.id === id);
    if (!r) throw new Error('regra não encontrada');
    const d = agora();
    return executar(r, `${diaLocal(d)} manual ${horaLocal(d)}:${doisDig(d.getSeconds())}`, 'executar agora');
  }

  let rodando = false;
  async function tique() {
    if (rodando) return;
    rodando = true;
    try {
      for (const r of st.regras) {
        for (const p of pendentes(r, agora())) {
          try {
            if (p.acao === 'rodar') await executar(r, p.chave, `agendado ${p.hora}`);
            else {
              r.ultimas = r.ultimas || {};
              const u = { em: agora().toISOString(), qtd: 0, situacao: 'pulado', motivo: `agendado ${p.hora}` };
              r.ultimas[p.chave] = u; guardarHistorico(r, p.chave, u); gravar();
              registrar(`regra "${r.nome}": horário ${p.hora} pulado, o computador estava desligado até mais de 5 h depois`);
            }
          } catch (e) { registrar(`regra "${r.nome}": ${e.message}`); }
        }
      }
    } finally { rodando = false; }
  }

  function salvarRegra(dadosRegra = {}) {
    const limpa = validarRegra(dadosRegra, st.arquivos);
    let r = dadosRegra.id && st.regras.find((x) => x.id === dadosRegra.id);
    if (r) Object.assign(r, limpa);
    else { r = { id: novoId(), ...limpa, desde: null, ultimas: {} }; st.regras.push(r); }
    gravar(); registrar(`regra salva: "${r.nome}" (${r.ligada ? 'ligada' : 'desligada'}, ${r.quando.horarios.join(', ')})`);
    return r;
  }
  function ligar(id, ligada) {
    const r = st.regras.find((x) => x.id === id);
    if (!r) throw new Error('regra não encontrada');
    r.ligada = ligada === true; gravar(); registrar(`regra "${r.nome}" ${r.ligada ? 'ligada' : 'desligada'}`);
  }
  function excluirRegra(id) {
    const r = st.regras.find((x) => x.id === id);
    if (!r) throw new Error('regra não encontrada');
    st.regras = st.regras.filter((x) => x.id !== id); gravar(); registrar(`regra excluída: "${r.nome}"`);
  }
  function duplicarRegra(id) {
    const r = st.regras.find((x) => x.id === id);
    if (!r) throw new Error('regra não encontrada');
    const c = { ...JSON.parse(JSON.stringify(r)), id: novoId(), nome: `${r.nome} (cópia)`.slice(0, 60), ligada: false, desde: null, ultimas: {} };
    st.regras.push(c); gravar(); registrar(`regra duplicada: "${c.nome}"`);
    return c;
  }
  function opcoes() {
    const contas = new Set((contasMl() || []).filter(Boolean));
    for (const p of pedidos() || []) if (canalDe(p) === 'ml' && contaDe(p)) contas.add(contaDe(p));
    const remetentes = new Set();
    for (const p of pedidos() || []) if (p && p.remetente) remetentes.add(p.remetente);
    return { contas: [...contas].sort(), remetentes: [...remetentes].sort(), papeis: PAPEIS, tolerancia: TOLERANCIA_MIN };
  }
  const estado = () => {
    const d = agora();
    return {
      arquivos: st.arquivos.map((a) => ({ ...a, usadoEm: regrasQueUsam(a.id).map((r) => r.nome) })),
      regras: st.regras.map((r) => {
        const n = previaDe(r);
        const ult = Object.entries(r.ultimas || {}).sort((a, b) => String(a[1].em).localeCompare(String(b[1].em))).pop();
        return { ...r, previa: n, copiasAgora: (r.entao || []).filter((a) => a.tipo === 'arquivo').reduce((s, a) => s + copiasDe(a, n), 0), proxima: proxima(r, d), ultima: ult ? { chave: ult[0], ...ult[1] } : null };
      }),
      historico: st.historico.slice(0, 20),
      opcoes: opcoes(),
    };
  };

  // primeira vez neste computador: a cartinha da loja que estiver em Downloads vira arquivo + regra das 07:00
  if (!st.arquivos.length && !st.regras.length) {
    const carta = path.join(downloads, 'cartinha_trendtoy_10x15cm.pdf');
    try {
      if (fs.existsSync(carta)) {
        const a = adicionar('Cartinha Trend Toy 10x15.pdf', fs.readFileSync(carta));
        salvarRegra({ nome: 'Cartinha Trend Toy', quando: { horarios: ['07:00'], dias: TODOS_DIAS }, se: {}, entao: [{ tipo: 'arquivo', arquivo: a.id, copias: { modo: 'por_etiqueta' }, qualidade: 'rascunho', papel: 'A4', escala: 'ajustar' }] });
      }
    } catch (e) { registrar(`não carreguei a cartinha de Downloads: ${e.message}`); }
  }
  return { adicionar, remover, ler, imprimir, executarAgora, tique, salvarRegra, ligar, excluirRegra, duplicarRegra, estado, opcoes };
}

function iniciar(opcoes) {
  const s = criar(opcoes);
  setInterval(() => { s.tique(); }, 60 * 1000).unref();
  setTimeout(() => { s.tique(); }, 15000).unref();
  return s;
}

module.exports = { lojaFora, canalDe, contaDe, passaSe, contarEtiquetas, pendentes, proxima, validarRegra, criar, iniciar, TOLERANCIA_MIN };
