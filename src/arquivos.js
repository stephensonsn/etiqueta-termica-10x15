// Arquivos fixos (07/12/2026): cartinha da loja, folheto... ficam guardados e saem na impressora de folha
// (nunca na térmica), em rascunho. Um deles "acompanha os pedidos": todo dia no horário (padrão 07:00) sai
// uma cópia por etiqueta de envio impressa desde a última vez. Uma vez por dia; Mac desligado no horário
// roda quando ligar, até 12:00. Log com data e hora em logs/arquivos.log.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const LIMITE_DIA = '12:00'; // depois disso o agendamento do dia é pulado (não imprime cartinha à tarde)
const TIPOS = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
const MAX_BYTES = 20 * 1024 * 1024;

// ---------- regras puras (testadas em teste/teste-arquivos.js) ----------
// hora de cada etiqueta de envio: a 1ª impressão (reimpressão não conta de novo)
function primeiraImpressao(p) {
  const ev = (p.eventos || []).filter((e) => e.tipo === 'impressa').map((e) => Date.parse(e.quando)).filter(Number.isFinite);
  if (ev.length) return Math.min(...ev);
  return p.impressaEm ? Date.parse(p.impressaEm) : NaN;
}
// etiquetas de envio impressas pela 1ª vez em [desde, ate): uma por envio, sem página fiscal/extra
function contarEtiquetas(pedidos, desde, ate) {
  const ids = new Set();
  for (const p of pedidos || []) {
    if (!p || !p.impressoes || !/^envio/i.test(String(p.tipo || ''))) continue;
    const t = primeiraImpressao(p);
    if (t >= desde && t < ate) ids.add(String(p.id));
  }
  return ids.size;
}
const doisDig = (n) => String(n).padStart(2, '0');
const diaLocal = (d) => `${d.getFullYear()}-${doisDig(d.getMonth() + 1)}-${doisDig(d.getDate())}`;
const horaLocal = (d) => `${doisDig(d.getHours())}:${doisDig(d.getMinutes())}`;
// o que fazer agora: 'rodar', 'pular' (passou do limite sem rodar) ou null
function decidir(agenda, agora) {
  if (!agenda || !agenda.ligado || !agenda.acompanha) return null;
  const hoje = diaLocal(agora), h = horaLocal(agora);
  if (agenda.ultima && agenda.ultima.dia === hoje) return null;
  if (h < (agenda.hora || '07:00')) return null;
  return h < LIMITE_DIA ? 'rodar' : 'pular';
}

// ---------- serviço ----------
function criar({ dados, log = () => {}, pedidos = () => [], folha, filaPadrao = () => '', esperar = (ms) => new Promise((r) => setTimeout(r, ms)), agora = () => new Date(), downloads = process.env.ETIQUETA_DOWNLOADS || path.join(os.homedir(), 'Downloads') }) {
  const pasta = path.join(dados, 'arquivos');
  const meta = path.join(pasta, 'arquivos.json');
  const arqLog = path.join(dados, 'logs', 'arquivos.log');
  fs.mkdirSync(pasta, { recursive: true }); fs.mkdirSync(path.dirname(arqLog), { recursive: true });
  const registrar = (txt) => {
    const d = agora();
    try { fs.appendFileSync(arqLog, `${diaLocal(d)} ${horaLocal(d)}:${doisDig(d.getSeconds())} ${txt}\n`); } catch (_) { /* sem disco */ }
    log(`Arquivos: ${txt}`);
  };
  let st = { arquivos: [], agenda: { ligado: true, hora: '07:00', fila: '', acompanha: '', ultima: null } };
  try { const lido = JSON.parse(fs.readFileSync(meta, 'utf8')); st = { arquivos: lido.arquivos || [], agenda: { ...st.agenda, ...(lido.agenda || {}) } }; } catch (_) { /* primeira vez */ }
  const gravar = () => { const tmp = meta + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(st, null, 2)); fs.renameSync(tmp, meta); };
  const caminho = (a) => path.join(pasta, a.arquivo);

  function adicionar(nome, conteudo) {
    const ext = path.extname(String(nome)).toLowerCase();
    if (!TIPOS[ext]) throw new Error('envie PDF, PNG ou JPG');
    if (!conteudo || !conteudo.length) throw new Error('arquivo vazio');
    if (conteudo.length > MAX_BYTES) throw new Error('arquivo maior que 20 MB');
    if (ext === '.pdf' && conteudo.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('o arquivo não é um PDF válido');
    const id = crypto.randomBytes(6).toString('hex');
    const a = { id, nome: path.basename(String(nome)).slice(0, 120), arquivo: id + ext, tipo: TIPOS[ext], bytes: conteudo.length, em: agora().toISOString() };
    fs.writeFileSync(caminho(a), conteudo);
    st.arquivos.push(a);
    if (!st.agenda.acompanha) st.agenda.acompanha = id;
    gravar(); registrar(`arquivo guardado: ${a.nome} (${Math.round(a.bytes / 1024)} KB)`);
    return a;
  }
  function remover(id) {
    const a = st.arquivos.find((x) => x.id === id);
    if (!a) throw new Error('arquivo não encontrado');
    fs.rmSync(caminho(a), { force: true });
    st.arquivos = st.arquivos.filter((x) => x.id !== id);
    if (st.agenda.acompanha === id) st.agenda.acompanha = '';
    gravar(); registrar(`arquivo removido: ${a.nome}`);
  }
  function ler(id) {
    const a = st.arquivos.find((x) => x.id === id);
    if (!a) throw new Error('arquivo não encontrado');
    return { ...a, conteudo: fs.readFileSync(caminho(a)) };
  }
  // 3 tentativas com espera crescente (2 s, 4 s)
  async function imprimir(id, copias, fila) {
    const a = ler(id);
    const f = fila || st.agenda.fila || filaPadrao();
    let ultimo;
    for (let t = 1; t <= 3; t++) {
      try {
        const r = await folha.imprimirArquivo(a.conteudo, a.arquivo, f, { copias, rascunho: true });
        registrar(`${a.nome}: ${r.copias} cópia(s) para ${r.fila} (${r.trabalho || 'sem número'}, ${r.situacao})`);
        return r;
      } catch (e) {
        ultimo = e; registrar(`${a.nome}: tentativa ${t} de 3 falhou (${e.message})`);
        if (t < 3) await esperar(2000 * t);
      }
    }
    throw ultimo;
  }
  function desde() {
    const u = st.agenda.ultima;
    return u && u.em ? Date.parse(u.em) : agora().getTime() - 864e5;
  }
  const previa = () => contarEtiquetas(pedidos(), desde(), agora().getTime());

  // roda o agendamento (ou "imprimir agora"): grava o dia ANTES de mandar, para não repetir ao reiniciar
  async function rodar(motivo = 'agendado') {
    const a = st.arquivos.find((x) => x.id === st.agenda.acompanha);
    if (!a) throw new Error('nenhum arquivo marcado para acompanhar os pedidos');
    const fim = agora(), n = contarEtiquetas(pedidos(), desde(), fim.getTime());
    st.agenda.ultima = { dia: diaLocal(fim), em: fim.toISOString(), qtd: n, situacao: 'enviando', motivo };
    gravar();
    if (!n) { st.agenda.ultima.situacao = 'nada'; gravar(); registrar(`${motivo}: nenhuma etiqueta de envio impressa desde a última vez; nada a imprimir`); return st.agenda.ultima; }
    registrar(`${motivo}: ${n} etiqueta(s) de envio desde a última vez; imprimindo ${n} cópia(s) de ${a.nome}`);
    try {
      const r = await imprimir(a.id, n, st.agenda.fila);
      Object.assign(st.agenda.ultima, { situacao: 'impresso', fila: r.fila, trabalho: r.trabalho });
    } catch (e) {
      Object.assign(st.agenda.ultima, { situacao: 'falhou', erro: e.message });
      registrar(`${motivo}: não saiu depois de 3 tentativas (${e.message}); use "Imprimir agora" no painel`);
    }
    gravar();
    return st.agenda.ultima;
  }
  let rodando = false;
  async function tique() {
    if (rodando) return;
    const o = decidir(st.agenda, agora());
    if (!o) return;
    rodando = true;
    try {
      if (o === 'rodar') await rodar('agendado');
      else {
        st.agenda.ultima = { dia: diaLocal(agora()), em: (st.agenda.ultima && st.agenda.ultima.em) || null, qtd: 0, situacao: 'pulado', motivo: 'agendado' };
        gravar(); registrar(`agendamento de hoje pulado: o computador estava desligado entre ${st.agenda.hora} e ${LIMITE_DIA}`);
      }
    } catch (e) { registrar(`agendamento: ${e.message}`); } finally { rodando = false; }
  }
  function salvarAgenda(novo = {}) {
    const a = st.agenda;
    if (novo.ligado !== undefined) a.ligado = novo.ligado === true;
    if (novo.hora !== undefined) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(novo.hora))) throw new Error('horário inválido (use HH:MM)'); a.hora = String(novo.hora); }
    if (novo.fila !== undefined) a.fila = String(novo.fila);
    if (novo.acompanha !== undefined) {
      if (novo.acompanha && !st.arquivos.some((x) => x.id === novo.acompanha)) throw new Error('arquivo não encontrado');
      a.acompanha = String(novo.acompanha || '');
    }
    gravar(); registrar(`agendamento: ${a.ligado ? 'ligado' : 'desligado'}, ${a.hora}, ${a.fila || 'impressora padrão'}`);
  }
  const estado = () => ({ arquivos: st.arquivos, agenda: st.agenda, previa: previa(), limite: LIMITE_DIA });

  // primeira vez neste computador: a cartinha da loja que estiver em Downloads vira o arquivo que acompanha
  if (!st.arquivos.length) {
    const carta = path.join(downloads, 'cartinha_trendtoy_10x15cm.pdf');
    try { if (fs.existsSync(carta)) adicionar('Cartinha Trend Toy 10x15.pdf', fs.readFileSync(carta)); } catch (e) { registrar(`não carreguei a cartinha de Downloads: ${e.message}`); }
  }
  return { adicionar, remover, ler, imprimir, rodar, tique, salvarAgenda, estado };
}

function iniciar(opcoes) {
  const s = criar(opcoes);
  setInterval(() => { s.tique(); }, 60 * 1000).unref();
  setTimeout(() => { s.tique(); }, 15000).unref();
  return s;
}

module.exports = { contarEtiquetas, decidir, criar, iniciar, LIMITE_DIA };
