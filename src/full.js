// Envio ao Mercado Livre Full (07/12/2026): importar a lista de preparação, analisar antes de etiquetar,
// gerar as etiquetas de produto (código ML em Code 128, 35 x 25 mm) e conferir unidade a unidade por volume.
//
// O que o Mercado Livre pede (ajuda 5163, 5220 e 41136):
//  - cada unidade com a etiqueta do produto (o "Código ML", ex.: BZZX75784, um por anúncio/variação),
//    visível na parte de fora de uma embalagem translúcida que cubra todo o produto;
//  - o código universal (EAN) igual ao do anúncio; dois produtos com o mesmo EAN: etiquetar todos;
//  - cobrir os códigos de barras que não são do produto (por isso a etiqueta interna de volume não tem barras).
// Recusas no centro de distribuição: multiple_identifier (EAN repetido), empty_identifier (sem etiqueta
// e sem EAN), invalid_identifier (EAN errado), multiple_sku.
//
// A lista de preparação é o PDF "Inbound-<n>-preparation-instructions.pdf" que o Mercado Livre entrega
// ao criar o envio (Frete #, Código ML, Código universal, SKU, título, unidades, identificação).
// Lido com o pdftotext (poppler), no próprio computador.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { PADROES, decodificarLarguras } = require('./code128');

// ---------- código universal (GTIN-8/12/13/14) ----------
function gtinValido(c) {
  const s = String(c || '');
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(s)) return false;
  const d = [...s].map(Number), ver = d.pop();
  let soma = 0;
  d.reverse().forEach((v, i) => { soma += v * (i % 2 === 0 ? 3 : 1); });
  return (10 - (soma % 10)) % 10 === ver;
}
const PREFIXO_INTERNO = /^2\d{12}$/;            // faixa 20-29 da GS1: uso interno, não serve para anúncio
const PREFIXO_BRASIL = /^78[9]|^790/;            // GS1 Brasil
const CODIGO_ML = /^[A-Z]{4}\d{5}$/;             // formato visto nas listas de preparação (BZZX75784)

// ---------- Code 128 com troca B/C (o código ML tem letras e números) ----------
// Escolhe B para letras e C para trechos de 4+ dígitos (no fim) ou 6+ (no meio): é o que mais encurta.
function codificar128(txt) {
  const s = String(txt || '');
  if (!s || /[^\x20-\x7e]/.test(s)) throw new Error('o código tem caractere que o Code 128 B não escreve');
  const simbolos = [];
  let i = 0, modo = null;
  const corrida = (p) => { let n = 0; while (p + n < s.length && /\d/.test(s[p + n])) n++; return n; };
  while (i < s.length) {
    const n = corrida(i);
    const noFim = i + n === s.length, noInicio = i === 0;
    const usaC = n >= 4 && (noFim || noInicio || n >= 6);
    if (usaC) {
      let k = n;
      if (k % 2) { // ímpar: o primeiro dígito vai em B (ou, no começo, o último sai em B depois)
        if (modo === null) { simbolos.push(104); modo = 'B'; }
        if (modo !== 'B') { simbolos.push(100); modo = 'B'; }
        simbolos.push(s.charCodeAt(i) - 32); i++; k--;
      }
      if (modo === null) { simbolos.push(105); modo = 'C'; } else if (modo !== 'C') { simbolos.push(99); modo = 'C'; }
      for (let j = 0; j < k; j += 2) simbolos.push(Number(s.slice(i + j, i + j + 2)));
      i += k;
    } else {
      if (modo === null) { simbolos.push(104); modo = 'B'; } else if (modo !== 'B') { simbolos.push(100); modo = 'B'; }
      const fim = i + Math.max(n, 1);
      for (; i < fim; i++) simbolos.push(s.charCodeAt(i) - 32);
    }
  }
  let soma = simbolos[0];
  for (let j = 1; j < simbolos.length; j++) soma += simbolos[j] * j;
  const completo = [...simbolos, soma % 103, 106];
  const larguras = completo.flatMap((c) => [...PADROES[c]].map(Number));
  const modulos = larguras.reduce((a, b) => a + b, 0);
  // conteúdo do BARCODE "128M" da TSPL: !103/!104/!105 = início A/B/C, !099 = vai para C, !100 = vai para B
  let tspl = '', m = null;
  for (const c of simbolos) {
    if (c >= 103) { tspl += `!${c}`; m = c === 105 ? 'C' : 'B'; continue; }
    if (c === 99 && m !== 'C') { tspl += '!099'; m = 'C'; continue; }
    if (c === 100 && m === 'C') { tspl += '!100'; m = 'B'; continue; }
    tspl += m === 'C' ? String(c).padStart(2, '0') : String.fromCharCode(c + 32);
  }
  return { texto: s, simbolos: completo, larguras, modulos, tspl };
}

// prova de leitura: decodifica as barras geradas (largura de cada barra/espaço, em pontos da impressora,
// com a barra "engordando" meio ponto como na térmica) e confere que volta o mesmo texto
function provaDeLeitura(cod, pontosPorModulo = 2) {
  const w = cod.larguras.map((v, i) => v * pontosPorModulo + (i % 2 === 0 ? 0.5 : -0.5));
  return decodificarLarguras(w) === cod.texto && decodificarLarguras(cod.larguras) === cod.texto;
}

// ---------- lista de preparação do Mercado Livre (texto do pdftotext -layout) ----------
function lerPreparacao(texto) {
  const t = String(texto || '').replace(/\r/g, '');
  const frete = (t.match(/Frete\s*#\s*(\d+)/i) || [])[1] || '';
  const tot = t.match(/Produtos do envio:\s*(\d+)\s*\|\s*Total de unidades:\s*(\d+)/i);
  const registros = [];
  let cols = null, atual = null;
  for (const linha of t.split('\n')) {
    if (/PRODUTO\s+UNIDADES\s+IDENTIF/i.test(linha)) {
      const un = linha.search(/UNIDADES/i), id = linha.search(/IDENTIF/i), ins = linha.search(/INSTRU/i);
      cols = { un: Math.max(0, un - 2), id: Math.max(0, id - 2), ins: ins > 0 ? ins - 2 : linha.length + 200 };
      continue;
    }
    if (!cols) continue;
    const esq = linha.slice(0, cols.un).trim(), uni = linha.slice(cols.un, cols.id).trim(), ide = linha.slice(cols.id, cols.ins).trim();
    if (/^C[óo]digo ML:/i.test(esq)) { atual = { esq: [esq], uni: '', ide: [] }; registros.push(atual); }
    else if (!atual) continue;
    else if (esq && !/^P[áa]gina\s+\d/i.test(esq)) atual.esq.push(esq);
    if (uni && !atual.uni && /^\d+$/.test(uni)) atual.uni = uni;
    if (ide) atual.ide.push(ide);
  }
  const itens = [], avisos = [];
  for (const r of registros) {
    const s = r.esq.join(' ').replace(/\s+/g, ' ').trim();
    const m = s.match(/^C[óo]digo ML:\s*(\S+)\s+C[óo]digo universal:\s*(\S+)\s+SKU:\s*(\S+)\s*(.*)$/i);
    if (!m) { avisos.push(`linha não reconhecida: ${s.slice(0, 80)}`); continue; }
    const semValor = (v) => (/^(N\/A|-|—)$/i.test(v) ? '' : v);
    itens.push({
      codigoMl: m[1].toUpperCase(), ean: semValor(m[2]), sku: semValor(m[3]), titulo: m[4].trim(),
      unidades: Number(r.uni) || 0, identificacao: r.ide.join(' ').replace(/\s+/g, ' ').trim(),
    });
  }
  const somaUn = itens.reduce((a, b) => a + b.unidades, 0);
  if (tot && Number(tot[1]) !== itens.length) avisos.push(`o PDF diz ${tot[1]} produtos e li ${itens.length}`);
  if (tot && Number(tot[2]) !== somaUn) avisos.push(`o PDF diz ${tot[2]} unidades e li ${somaUn}`);
  if (!itens.length) avisos.push('nenhum produto lido: este PDF é a lista de preparação do envio Full?');
  return { frete, produtos: tot ? Number(tot[1]) : itens.length, unidades: tot ? Number(tot[2]) : somaUn, itens, avisos };
}

function acharPdftotext() {
  for (const p of [...String(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
    const f = path.join(p, process.platform === 'win32' ? 'pdftotext.exe' : 'pdftotext');
    if (p && fs.existsSync(f)) return f;
  }
  return '';
}

// PDF -> texto em colunas; prazo pelo tamanho (10 s + 1 s por 200 KB, até 60 s)
function textoDoPdf(buf) {
  return new Promise((ok, erro) => {
    if (!Buffer.isBuffer(buf) || buf.slice(0, 5).toString('latin1') !== '%PDF-') return erro(new Error('o arquivo não é um PDF'));
    const prog = acharPdftotext();
    if (!prog) return erro(new Error('falta o pdftotext neste computador (brew install poppler)'));
    const arq = path.join(os.tmpdir(), `full-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
    fs.writeFileSync(arq, buf, { mode: 0o600 });
    const prazo = Math.min(60000, 10000 + Math.ceil(buf.length / 204800) * 1000);
    execFile(prog, ['-layout', '-enc', 'UTF-8', arq, '-'], { timeout: prazo, maxBuffer: 20 * 1024 * 1024 }, (e, saida) => {
      fs.rm(arq, { force: true }, () => {});
      if (e) return erro(new Error(e.killed ? 'a leitura do PDF passou do prazo' : `não consegui ler o PDF: ${e.message}`));
      ok(saida);
    });
  });
}

// ---------- análise antes de etiquetar ----------
const CHECKLIST = [
  { id: 'translucida', texto: 'Cada unidade numa embalagem translúcida que cobre todo o produto' },
  { id: 'codigos', texto: 'Códigos de barras que não são do produto cobertos (caixa reaproveitada, outros EAN)' },
  { id: 'limites', texto: 'Até 25 kg, nenhum lado acima de 120 cm e soma dos lados até 260 cm' },
  { id: 'frageis', texto: 'Frágeis embalados um a um e reforçados (ou não há frágeis)' },
  { id: 'consumo', texto: 'Consumo recorrente com rótulo em português e validade acima de 90 dias (ou não há)' },
];

function analisar(envio, produtosLoja = []) {
  const normal = (v) => String(v || '').trim().toUpperCase();
  const porEan = new Map(), porCodigo = new Map();
  for (const it of envio.itens) {
    if (it.ean) porEan.set(it.ean, (porEan.get(it.ean) || 0) + 1);
    porCodigo.set(it.codigoMl, (porCodigo.get(it.codigoMl) || 0) + 1);
  }
  const itens = envio.itens.map((it) => {
    const av = [];
    const add = (nivel, texto) => av.push({ nivel, texto });
    if (!it.codigoMl && !it.ean) add('erro', 'sem Código ML e sem EAN: o centro recusa (empty_identifier)');
    if (it.codigoMl && !CODIGO_ML.test(it.codigoMl)) add('alerta', `Código ML fora do formato de sempre (${it.codigoMl}); confira no envio`);
    if (porCodigo.get(it.codigoMl) > 1) add('erro', 'o mesmo Código ML aparece duas vezes neste envio');
    if (!(it.unidades > 0)) add('erro', 'sem unidades');
    if (it.ean) {
      if (!gtinValido(it.ean)) add('erro', `EAN ${it.ean} com dígito verificador errado: o centro recusa (invalid_identifier). Corrija no anúncio`);
      else if (PREFIXO_INTERNO.test(it.ean)) add('alerta', `EAN ${it.ean} é de uso interno (começa com 2): não serve como código universal; use só a etiqueta do ML`);
      if (porEan.get(it.ean) > 1) add('alerta', 'EAN repetido em mais de um produto do envio: etiquete todas as unidades (multiple_identifier)');
      const p = produtosLoja.find((x) => it.sku && normal(x.sku) === normal(it.sku));
      if (p && p.barcode && /^\d+$/.test(p.barcode) && p.barcode !== it.ean && !PREFIXO_INTERNO.test(p.barcode)) add('alerta', `no estoque o EAN deste SKU é ${p.barcode}, no anúncio é ${it.ean}`);
    } else add('alerta', 'sem código universal no anúncio: a etiqueta do ML é a única identificação');
    // só dispensa a etiqueta quando a lista do ML diz que não precisa (supermercado por unidade), com EAN único
    const dispensa = /n[ãa]o (precisa|requer|exige)|dispens|c[óo]digo universal$/i.test(it.identificacao || '');
    const precisaEtiqueta = !dispensa || !it.ean || porEan.get(it.ean) > 1;
    const nivel = av.some((a) => a.nivel === 'erro') ? 'erro' : av.some((a) => a.nivel === 'alerta') ? 'alerta' : 'ok';
    return { codigoMl: it.codigoMl, nivel, avisos: av, precisaEtiqueta, brasil: !!(it.ean && PREFIXO_BRASIL.test(it.ean)) };
  });
  const marcados = CHECKLIST.filter((c) => envio.checklist && envio.checklist[c.id]).length;
  const bloqueia = itens.some((i) => i.nivel === 'erro');
  return {
    itens, checklist: CHECKLIST.map((c) => ({ ...c, ok: !!(envio.checklist && envio.checklist[c.id]) })),
    resumo: { ok: itens.filter((i) => i.nivel === 'ok').length, alerta: itens.filter((i) => i.nivel === 'alerta').length, erro: itens.filter((i) => i.nivel === 'erro').length, marcados, total: CHECKLIST.length },
    podeEtiquetar: !bloqueia,
  };
}

// ---------- etiquetas de produto (35 x 25 mm) ----------
// Code 128 pede margem branca de 10 módulos de cada lado para o leitor achar o começo e o fim
// (07/12/2026: no rolo de 35 mm o código ML encostou na borda e uma coluna saiu cortada; por isso o
// menor tamanho que o ML oferece é 40 x 25 mm)
const ZONA_LIVRE_MODULOS = 10;
const cabeNaEtiqueta = (cod, larguraMm) => (cod.modulos + 2 * ZONA_LIVRE_MODULOS) * 2 <= Math.round(larguraMm * 8);

function etiquetas(envio, { sobraPct = 2, quantidades = {}, larguraMm = 40 } = {}) {
  const lista = [], avisos = [];
  for (const it of envio.itens) {
    if (!it.codigoMl) continue;
    const q = Number.isInteger(quantidades[it.codigoMl]) ? quantidades[it.codigoMl] : Math.ceil(it.unidades * (1 + sobraPct / 100));
    if (q <= 0) continue;
    const cod = codificar128(it.codigoMl);
    if (!provaDeLeitura(cod)) throw new Error(`a prova de leitura falhou para ${it.codigoMl}`);
    if (!cabeNaEtiqueta(cod, larguraMm)) avisos.push(`${it.codigoMl}: na etiqueta de ${String(larguraMm).replace('.', ',')} mm o código de barras fica sem a margem branca que o leitor do Mercado Livre precisa; use o rolo 40 x 25 mm`);
    // última linha como a do ML ("SKU: ..."); sem SKU, mostra o EAN para quem confere na bancada
    const linha = it.sku ? `SKU: ${it.sku}` : it.ean ? `EAN: ${it.ean}` : '';
    for (let k = 0; k < q; k++) lista.push({ modelo: 'full', nome: it.titulo, variacao: it.variacao || '', barcode: it.codigoMl, code128: { tspl: cod.tspl, modulos: cod.modulos }, sku: linha });
  }
  return { etiquetas: lista, avisos };
}

// etiqueta interna de volume: só texto (barras extras na caixa confundem a leitura no centro)
function etiquetaVolume(envio, vol) {
  const un = Object.values(vol.itens).reduce((a, b) => a + b, 0);
  return { nome: `FRETE #${envio.frete || envio.id}`, cor: `VOLUME ${vol.n}`, sku: `${un} UN · ${Object.keys(vol.itens).length} PRODUTO(S) · USO INTERNO` };
}

// ---------- envios gravados (um arquivo por envio, gravação atômica) ----------
function criar({ dados, log = () => {} }) {
  const pasta = path.join(dados, 'full', 'envios');
  fs.mkdirSync(pasta, { recursive: true });
  const arq = (id) => path.join(pasta, `${String(id).replace(/[^A-Za-z0-9_-]/g, '')}.json`);
  const gravar = (e) => {
    e.atualizado = new Date().toISOString();
    const f = arq(e.id), tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(e, null, 1));
    fs.renameSync(tmp, f);
    return e;
  };
  const ler = (id) => { try { return JSON.parse(fs.readFileSync(arq(id), 'utf8')); } catch { return null; } };
  const exigir = (id) => { const e = ler(id); if (!e) throw new Error('envio não encontrado'); return e; };

  function listar() {
    return fs.readdirSync(pasta).filter((f) => f.endsWith('.json')).map((f) => ler(f.slice(0, -5))).filter(Boolean)
      .map((e) => ({ id: e.id, nome: e.nome, frete: e.frete, data: e.data, produtos: e.itens.length, unidades: e.itens.reduce((a, b) => a + b.unidades, 0),
        conferidas: e.itens.reduce((a, b) => a + (b.conferido || 0), 0), volumes: (e.volumes || []).filter((v) => v.fechado).length, atualizado: e.atualizado }))
      .sort((a, b) => String(b.atualizado).localeCompare(String(a.atualizado)));
  }

  // importar a lista de preparação: mesmo frete de novo atualiza sem perder a conferência (idempotente)
  function importar(lido, extra = {}) {
    if (!lido.itens.length) throw new Error(lido.avisos[0] || 'nenhum produto lido');
    const id = lido.frete || `E${Date.now()}`;
    const antigo = ler(id);
    const conf = new Map((antigo ? antigo.itens : []).map((i) => [i.codigoMl, i.conferido || 0]));
    const e = {
      id, frete: lido.frete, nome: extra.nome || (antigo && antigo.nome) || (lido.frete ? `Frete #${lido.frete}` : 'Envio Full'),
      data: extra.data || (antigo && antigo.data) || '', criado: (antigo && antigo.criado) || new Date().toISOString(),
      itens: lido.itens.map((i) => ({ ...i, conferido: Math.min(conf.get(i.codigoMl) || 0, i.unidades) })),
      checklist: (antigo && antigo.checklist) || {}, volumes: (antigo && antigo.volumes) || [{ n: 1, itens: {}, fechado: false }],
      leituras: (antigo && antigo.leituras) || [], avisosImportacao: lido.avisos,
    };
    log(`Full: envio ${id} ${antigo ? 'atualizado' : 'importado'} (${e.itens.length} produtos, ${e.itens.reduce((a, b) => a + b.unidades, 0)} unidades)`);
    return gravar(e);
  }

  function salvar(id, mudanca) {
    const e = exigir(id);
    if (typeof mudanca.nome === 'string') e.nome = mudanca.nome.slice(0, 80);
    if (typeof mudanca.data === 'string') e.data = mudanca.data.slice(0, 10);
    if (mudanca.checklist && typeof mudanca.checklist === 'object') for (const c of CHECKLIST) if (c.id in mudanca.checklist) e.checklist[c.id] = !!mudanca.checklist[c.id];
    return gravar(e);
  }

  const volumeAberto = (e) => { let v = e.volumes.find((x) => !x.fechado); if (!v) { v = { n: e.volumes.length + 1, itens: {}, fechado: false }; e.volumes.push(v); } return v; };

  // leitura do leitor: etiqueta do ML conta; EAN de fábrica num produto que precisa de etiqueta avisa
  function conferir(id, codigoLido, produtosLoja = []) {
    const e = exigir(id);
    const c = String(codigoLido || '').trim().toUpperCase();
    const an = analisar(e, produtosLoja);
    const precisa = new Map(an.itens.map((i) => [i.codigoMl, i.precisaEtiqueta]));
    let it = e.itens.find((i) => i.codigoMl === c), tipo;
    if (!it) {
      const porEan = e.itens.filter((i) => i.ean && i.ean === c);
      if (porEan.length === 1 && !precisa.get(porEan[0].codigoMl)) it = porEan[0];
      else if (porEan.length) return { tipo: 'sem-etiqueta', texto: `Leu o código de fábrica. Cole a etiqueta do ML (${porEan.map((i) => i.codigoMl).join(' ou ')}) e leia ela.`, item: porEan[0].codigoMl };
      else return { tipo: 'fora', texto: `${c || 'código vazio'} não é deste envio. Separe esta unidade.` };
    }
    if ((it.conferido || 0) >= it.unidades) return { tipo: 'sobra', texto: `${it.codigoMl} já está completo (${it.unidades} de ${it.unidades}). Esta unidade sobra.`, item: it.codigoMl };
    it.conferido = (it.conferido || 0) + 1;
    const v = volumeAberto(e);
    v.itens[it.codigoMl] = (v.itens[it.codigoMl] || 0) + 1;
    e.leituras.push({ codigoMl: it.codigoMl, volume: v.n, quando: new Date().toISOString() });
    if (e.leituras.length > 2000) e.leituras = e.leituras.slice(-2000);
    tipo = it.conferido === it.unidades ? 'completo' : 'ok';
    gravar(e);
    const falta = e.itens.reduce((a, b) => a + (b.unidades - (b.conferido || 0)), 0);
    return { tipo, item: it.codigoMl, conferido: it.conferido, unidades: it.unidades, volume: v.n, falta, texto: `${it.conferido} de ${it.unidades} · volume ${v.n}` };
  }

  function desfazer(id) {
    const e = exigir(id);
    const l = e.leituras.pop();
    if (!l) throw new Error('nada para desfazer');
    const it = e.itens.find((i) => i.codigoMl === l.codigoMl), v = e.volumes.find((x) => x.n === l.volume);
    if (it && it.conferido > 0) it.conferido--;
    if (v && v.itens[l.codigoMl]) { v.itens[l.codigoMl]--; if (!v.itens[l.codigoMl]) delete v.itens[l.codigoMl]; v.fechado = false; }
    gravar(e);
    return { desfeito: l.codigoMl, volume: l.volume };
  }

  function fecharVolume(id) {
    const e = exigir(id);
    const v = volumeAberto(e);
    if (!Object.keys(v.itens).length) throw new Error(`o volume ${v.n} está vazio`);
    v.fechado = true; v.fechadoEm = new Date().toISOString();
    gravar(e);
    log(`Full: envio ${id} volume ${v.n} fechado (${Object.values(v.itens).reduce((a, b) => a + b, 0)} unidades)`);
    return { volume: v, etiqueta: etiquetaVolume(e, v) };
  }

  function zerarConferencia(id) {
    const e = exigir(id);
    e.itens.forEach((i) => { i.conferido = 0; });
    e.volumes = [{ n: 1, itens: {}, fechado: false }]; e.leituras = [];
    return gravar(e);
  }

  function remover(id) {
    const f = arq(id);
    if (!fs.existsSync(f)) throw new Error('envio não encontrado');
    const lixo = path.join(dados, 'full', 'removidos');
    fs.mkdirSync(lixo, { recursive: true });
    fs.renameSync(f, path.join(lixo, `${path.basename(f, '.json')}-${Date.now()}.json`)); // nada se apaga de vez
    return { ok: true };
  }

  return { listar, ler, importar, salvar, conferir, desfazer, fecharVolume, zerarConferencia, remover, pasta };
}

module.exports = { cabeNaEtiqueta, criar, lerPreparacao, textoDoPdf, analisar, etiquetas, etiquetaVolume, codificar128, provaDeLeitura, gtinValido, CHECKLIST, CODIGO_ML };
