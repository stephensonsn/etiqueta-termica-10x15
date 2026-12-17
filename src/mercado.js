// Insights do Mercado Livre pela API oficial (integração direta; documentação "Mais vendidos no Mercado
// Livre", "Tendências" e "Domínios e Categorias").
//
//  - Árvore de categorias: /sites/MLB/categories e /categories/{id} (cache de 7 dias).
//  - Mais vendidos: /highlights/MLB/category/{id} devolve os 20 primeiros, só em categoria folha (sem filhas).
//    Cada posição é ITEM, PRODUCT (catálogo) ou USER_PRODUCT; o detalhe vem de /items, /products ou
//    /user-products. A foto do dia fica em logs/mercado/top/<categoria>-<dia>.json e a de um dia anterior
//    dá o De -> Para da posição.
//  - Buscas em alta: /trends/MLB e /trends/MLB/{categoria} (o ML atualiza toda semana; cache de 1 dia).
//  - Coleta diária das categorias acompanhadas (padrão: Brinquedos e Hobbies) a partir das 6h: log com hora
//    em logs/mercado/coleta.log, no máximo 4 chamadas por segundo, nova tentativa com espera crescente
//    (em ml.chamar), tempo máximo por categoria e pela coleta inteira, e reprocesso que só pega o que
//    falhou (categoria já lida no dia não é lida de novo).
'use strict';
const fs = require('fs');
const path = require('path');

let cfg, log, RAIZ, ml;
const DIR = () => path.join(RAIZ, 'logs', 'mercado');
const ID_OK = /^MLB\d{1,12}$/;
const hoje = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const horaSP = () => Number(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hour12: false })) % 24;

function iniciar(contexto) {
  ({ cfg, log, RAIZ, ml } = contexto);
  if (!cfg.mercado) cfg.mercado = { acompanhar: ['MLB1132'], hora: 6 };
  fs.mkdirSync(path.join(DIR(), 'top'), { recursive: true });
  setTimeout(vigiar, 60000);
  setInterval(vigiar, 10 * 60000);
}
function registrar(txt) {
  try { fs.appendFileSync(path.join(DIR(), 'coleta.log'), `${new Date().toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' })} ${txt}\n`); } catch (_) { /* pasta sumiu */ }
  log(`mercado: ${txt}`);
}
const lerJson = (arq) => { try { return JSON.parse(fs.readFileSync(arq, 'utf8')); } catch (_) { return null; } };
function gravarJson(arq, obj) { const tmp = `${arq}.tmp`; fs.writeFileSync(tmp, JSON.stringify(obj)); fs.renameSync(tmp, arq); }
function comTempo(promessa, ms, txt) {
  let t;
  return Promise.race([promessa, new Promise((_, erro) => { t = setTimeout(() => erro(new Error(txt)), ms); })]).finally(() => clearTimeout(t));
}

// todas as chamadas passam por uma fila: no máximo 4 por segundo (o ML devolve 429 se passar do ritmo)
let fila = Promise.resolve();
function api(caminho) {
  const p = fila.then(() => new Promise((ok) => setTimeout(ok, 250))).then(() => ml.chamar('GET', caminho));
  fila = p.catch(() => {});
  return p;
}

// ---------- categorias ----------
async function categoria(id) {
  if (id !== 'MLB' && !ID_OK.test(id)) throw new Error('categoria inválida');
  const arq = path.join(DIR(), `cat-${id}.json`);
  const c = lerJson(arq);
  if (c && Date.now() - c.lido < 7 * 864e5) return c;
  let o;
  if (id === 'MLB') {
    const r = await api('/sites/MLB/categories');
    o = { id, nome: 'Todas as categorias', caminho: [], filhos: r.map((x) => ({ id: x.id, nome: x.name })) };
  } else {
    const r = await api(`/categories/${id}`);
    o = {
      id: r.id, nome: r.name, itens: r.total_items_in_this_category || 0,
      caminho: (r.path_from_root || []).map((x) => ({ id: x.id, nome: x.name })),
      filhos: (r.children_categories || []).map((x) => ({ id: x.id, nome: x.name, itens: x.total_items_in_this_category || 0 })),
    };
  }
  o.lido = Date.now();
  gravarJson(arq, o);
  return o;
}
async function folhas(id, limite, acc = []) {
  const c = await categoria(id);
  if (!c.filhos.length) { acc.push({ id: c.id, nome: c.nome }); return acc; }
  for (const f of c.filhos) { if (acc.length >= limite) break; await folhas(f.id, limite, acc); }
  return acc;
}

// ---------- mais vendidos ----------
const arqTop = (id, dia) => path.join(DIR(), 'top', `${id}-${dia}.json`);
function fotoAnterior(id, dia) {
  let nomes = [];
  try { nomes = fs.readdirSync(path.join(DIR(), 'top')).filter((n) => n.startsWith(`${id}-`) && n.endsWith('.json')); } catch (_) { /* vazio */ }
  const dias = nomes.map((n) => n.slice(id.length + 1, -5)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < dia).sort();
  return dias.length ? lerJson(arqTop(id, dias[dias.length - 1])) : null;
}
const vendedores = new Map();
async function apelido(sellerId) {
  if (!sellerId) return null;
  if (!vendedores.has(sellerId)) {
    try { const u = await api(`/users/${sellerId}`); vendedores.set(sellerId, u.nickname || String(sellerId)); } catch (_) { vendedores.set(sellerId, String(sellerId)); }
  }
  return vendedores.get(sellerId);
}
async function detalhe(c) {
  try {
    if (c.type === 'ITEM') {
      const r = await api(`/items?ids=${c.id}&attributes=id,title,price,permalink,thumbnail,seller_id,catalog_product_id`);
      const it = (r[0] && r[0].body) || {};
      return { nome: it.title, preco: it.price, link: it.permalink, foto: it.thumbnail, vendedorId: it.seller_id, itemId: it.id };
    }
    if (c.type === 'PRODUCT') {
      const p = await api(`/products/${c.id}`);
      const w = p.buy_box_winner || {};
      return { nome: p.name, preco: w.price, link: p.permalink || `https://www.mercadolivre.com.br/p/${c.id}`, foto: p.pictures && p.pictures[0] && p.pictures[0].url, vendedorId: w.seller_id, itemId: w.item_id };
    }
    if (c.type === 'USER_PRODUCT') {
      const u = await api(`/user-products/${c.id}`);
      return { nome: u.name, foto: (u.pictures && u.pictures[0] && (u.pictures[0].secure_url || u.pictures[0].url)) || u.thumbnail, vendedorId: u.user_id };
    }
  } catch (e) { return { erroDetalhe: e.message }; }
  return {};
}
// ids dos meus anúncios (item, produto de catálogo e user product) para marcar "você vende"
function meus() {
  const s = new Set();
  for (const a of ml.meusAnuncios()) for (const k of [a.item, a.produto, a.userProduct]) if (k) s.add(k);
  return s;
}
async function lerTop(id) {
  let h;
  try { h = await api(`/highlights/MLB/category/${id}`); } catch (e) {
    if (/not found/i.test(e.message)) h = { content: [] }; else throw e; // categoria sem ranking publicado
  }
  const itens = [];
  for (const c of (h.content || []).slice(0, 20)) {
    const d = await detalhe(c);
    itens.push({ id: c.id, posicao: c.position, tipo: c.type, ...d, vendedor: await apelido(d.vendedorId) });
  }
  const top = { id, dia: hoje(), itens, lido: new Date().toISOString() };
  gravarJson(arqTop(id, top.dia), top);
  return top;
}
function comparar(top) {
  const ant = fotoAnterior(top.id, top.dia);
  const antes = new Map(((ant && ant.itens) || []).map((x) => [x.id, x.posicao]));
  const m = meus();
  return {
    dia: top.dia, anterior: ant ? ant.dia : null, lido: top.lido,
    itens: top.itens.map((x) => ({ ...x, antes: ant ? (antes.get(x.id) ?? null) : undefined, meu: m.has(x.id) || (x.itemId && m.has(x.itemId)) })),
  };
}
async function verCategoria(id, forcar) {
  const cat = await categoria(id);
  if (cat.filhos.length) return { categoria: cat, folha: false };
  const top = (!forcar && lerJson(arqTop(id, hoje()))) || (await lerTop(id));
  return { categoria: cat, folha: true, ...comparar(top) };
}

// ---------- buscas em alta ----------
async function tendencias(id) {
  const alvo = id && id !== 'MLB' ? id : 'MLB';
  if (alvo !== 'MLB' && !ID_OK.test(alvo)) throw new Error('categoria inválida');
  const arq = path.join(DIR(), `alta-${alvo}-${hoje()}.json`);
  const c = lerJson(arq);
  if (c) return c;
  let r = [];
  try { r = await api(alvo === 'MLB' ? '/trends/MLB' : `/trends/MLB/${alvo}`); } catch (e) { if (!/not found/i.test(e.message)) throw e; }
  const o = { id: alvo, termos: (Array.isArray(r) ? r : []).slice(0, 50).map((t) => ({ termo: t.keyword, link: t.url })) };
  gravarJson(arq, o);
  return o;
}

// ---------- coleta diária ----------
let coletando = null;
function coletar(motivo) {
  if (coletando) return coletando;
  coletando = (async () => {
    const dia = hoje();
    const ant = lerJson(path.join(DIR(), 'coleta.json'));
    const estado = { dia, motivo, inicio: new Date().toISOString(), fim: null, total: 0, lidas: 0, jaTinha: 0, falhas: [], rodadas: ant && ant.dia === dia ? (ant.rodadas || 1) + 1 : 1 };
    registrar(`coleta ${dia} começou (${motivo}, rodada ${estado.rodadas})`);
    const lista = [];
    for (const raiz of cfg.mercado.acompanhar) {
      try { lista.push(...(await comTempo(folhas(raiz, 400), 10 * 60000, 'árvore de categorias demorou mais de 10 min'))); } catch (e) { estado.falhas.push(raiz); registrar(`árvore ${raiz} falhou: ${e.message}`); }
    }
    estado.total = lista.length;
    const limite = Date.now() + Math.min(3 * 3600e3, 60e3 + lista.length * 30e3); // tempo pelo volume, com teto de 3 h
    for (const f of lista) {
      if (fs.existsSync(arqTop(f.id, dia))) { estado.jaTinha++; continue; }
      if (Date.now() > limite) { estado.falhas.push(f.id); continue; }
      try { await comTempo(lerTop(f.id), 120e3, 'categoria demorou mais de 2 min'); estado.lidas++; } catch (e) { estado.falhas.push(f.id); registrar(`${f.id} ${f.nome}: ${e.message}`); }
    }
    estado.fim = new Date().toISOString();
    gravarJson(path.join(DIR(), 'coleta.json'), estado);
    registrar(`coleta ${dia}: ${estado.lidas} lidas, ${estado.jaTinha} já estavam, ${estado.falhas.length} falharam de ${estado.total}`);
    return estado;
  })().finally(() => { coletando = null; });
  return coletando;
}
function vigiar() {
  if (!ml.conectado() || coletando || horaSP() < (cfg.mercado.hora ?? 6)) return;
  const e = lerJson(path.join(DIR(), 'coleta.json'));
  const repetir = e && e.dia === hoje() && e.falhas.length && e.rodadas < 3 && Date.now() - Date.parse(e.fim) > 3600e3;
  if (!e || e.dia !== hoje() || repetir) coletar(repetir ? 'refazer falhas' : 'agendada').catch((err) => registrar(`coleta parou: ${err.message}`));
}

// ---------- resumo para a tela ----------
async function resumo() {
  const dia = hoje();
  let nomes = [];
  try { nomes = fs.readdirSync(path.join(DIR(), 'top')).filter((n) => n.endsWith(`-${dia}.json`)); } catch (_) { /* vazio */ }
  let itens = 0;
  const meusNoTop = [], subiram = [], entraram = [];
  for (const n of nomes) {
    const top = lerJson(path.join(DIR(), 'top', n));
    if (!top) continue;
    const c = comparar(top);
    const cat = lerJson(path.join(DIR(), `cat-${top.id}.json`));
    const nomeCat = cat ? cat.nome : top.id;
    itens += c.itens.length;
    for (const x of c.itens) {
      const linha = { categoria: top.id, nomeCategoria: nomeCat, posicao: x.posicao, antes: x.antes, nome: x.nome, preco: x.preco, link: x.link };
      if (x.meu) meusNoTop.push(linha);
      if (c.anterior && x.antes === null) entraram.push(linha);
      else if (c.anterior && x.antes > x.posicao) subiram.push({ ...linha, ganho: x.antes - x.posicao });
    }
  }
  const acompanhadas = [];
  for (const id of cfg.mercado.acompanhar) { const c = lerJson(path.join(DIR(), `cat-${id}.json`)); acompanhadas.push({ id, nome: c ? c.nome : id }); }
  return {
    conectado: ml.conectado(), dia, categoriasHoje: nomes.length, itens, meusNoTop: meusNoTop.sort((a, b) => a.posicao - b.posicao),
    subiram: subiram.sort((a, b) => b.ganho - a.ganho).slice(0, 15), entraram: entraram.slice(0, 15),
    acompanhadas, hora: cfg.mercado.hora ?? 6, coletando: !!coletando, ultimaColeta: lerJson(path.join(DIR(), 'coleta.json')),
  };
}
function acompanhar({ id, ligado }) {
  if (!ID_OK.test(String(id))) throw new Error('categoria inválida');
  const s = new Set(cfg.mercado.acompanhar);
  if (ligado) s.add(id); else s.delete(id);
  cfg.mercado.acompanhar = [...s];
}

module.exports = { iniciar, categoria, verCategoria, tendencias, coletar, resumo, acompanhar };
