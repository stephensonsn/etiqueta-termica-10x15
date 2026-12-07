// Full pela API oficial do Mercado Livre (07/12/2026). Precisa da conta conectada no painel da ponte;
// sem ela, cada função responde "conecte a conta" e o resto do Full (lista de preparação, etiqueta,
// conferência) segue funcionando.
//  - inventory_id ("Código ML" da etiqueta) por anúncio e variação: GET /items?ids=...
//  - estoque no centro e unidades recusadas: GET /inventories/<id>/stock/fulfillment?include_attributes=conditions
//  - ficha de concorrência: quem vende o mesmo produto (catálogo pelo EAN), se está no Full, que EAN usa,
//    quais campos da ficha preenche e as palavras dos títulos. Só dado público da API; nada de raspar página.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// condições do estoque "não disponível" (doc. Envios Fulfillment), em português
const CONDICOES = {
  multiple_identifier: 'código universal (EAN) duplicado',
  empty_identifier: 'sem etiqueta do ML e sem EAN',
  multiple_sku: 'dois ou mais SKUs do Mercado Livre',
  invalid_identifier: 'código universal errado',
  damaged: 'danificado', not_supported: 'não identificável ou categoria não aceita', lost: 'extraviado',
  withdrawal: 'em retirada', internal_process: 'em processo interno', transfer: 'em transferência', noFiscalCoverage: 'sem cobertura fiscal',
};

const PARADAS = new Set('a o e de da do das dos para com sem em no na nos nas por um uma kit cor tamanho unidade unidades un pc pcs + - x e/ou'.split(' '));
const palavras = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
  .filter((p) => p.length > 1 && !PARADAS.has(p) && !/^\d+$/.test(p));

function criar({ chamar, conectado, dados, log = () => {}, agora = () => Date.now() }) {
  const pastaCache = path.join(dados, 'full', 'concorrencia');
  const exigir = () => { if (!conectado()) throw Object.assign(new Error('conecte a conta do Mercado Livre no painel da ponte (Mercado Livre > Conectar)'), { semConta: true }); };

  async function inventarios(itemIds) {
    exigir();
    const saida = [];
    for (let i = 0; i < itemIds.length; i += 20) {
      const r = await chamar('GET', `/items?ids=${itemIds.slice(i, i + 20).join(',')}&attributes=id,title,inventory_id,variations,shipping`);
      for (const { body: it } of r || []) {
        if (!it || !it.id) continue;
        const full = it.shipping && it.shipping.logistic_type === 'fulfillment';
        if (Array.isArray(it.variations) && it.variations.length) {
          for (const v of it.variations) saida.push({ item: it.id, varId: v.id, titulo: it.title, codigoMl: v.inventory_id || '', full });
        } else saida.push({ item: it.id, varId: 0, titulo: it.title, codigoMl: it.inventory_id || '', full });
      }
    }
    return saida;
  }

  async function estoqueFull(codigoMl) {
    exigir();
    const r = await chamar('GET', `/inventories/${encodeURIComponent(codigoMl)}/stock/fulfillment?include_attributes=conditions`);
    const detalhe = (r.not_available_detail || []).map((d) => ({
      motivo: d.status, quantidade: d.quantity || 0, texto: CONDICOES[d.status] || d.status,
      condicoes: (d.conditions || []).map((c) => ({ motivo: c.condition || c.status, quantidade: c.quantity || 0, texto: CONDICOES[c.condition || c.status] || c.condition || c.status })),
    }));
    return { codigoMl, total: r.total || 0, disponivel: r.available_quantity || 0, indisponivel: r.not_available_quantity || 0, detalhe };
  }

  // ---------- ficha de concorrência ----------
  const lerCache = (chave) => {
    try { const j = JSON.parse(fs.readFileSync(path.join(pastaCache, `${chave}.json`), 'utf8')); return agora() - j.geradaEm < 24 * 3600e3 ? j : null; } catch { return null; }
  };
  const gravarCache = (chave, j) => {
    fs.mkdirSync(pastaCache, { recursive: true });
    const f = path.join(pastaCache, `${chave}.json`);
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(j, null, 1)); fs.renameSync(`${f}.tmp`, f);
  };
  const valorAtributo = (attrs, id) => { const a = (attrs || []).find((x) => x.id === id); return a ? (a.value_name || '') : ''; };

  // { ean?, item? (meu anúncio), titulo? } -> ficha; usa cache de 24 h (rodar de novo não refaz chamadas)
  async function ficha({ ean = '', item = '', titulo = '' } = {}, { forcar = false } = {}) {
    exigir();
    const chave = crypto.createHash('sha1').update(`${ean}|${item}|${titulo}`).digest('hex').slice(0, 16);
    if (!forcar) { const c = lerCache(chave); if (c) return { ...c, doCache: true }; }
    let meu = null;
    if (item) {
      const r = await chamar('GET', `/items?ids=${item}&attributes=id,title,price,attributes,shipping,category_id,catalog_product_id`);
      meu = r && r[0] && r[0].body;
      if (meu && !ean) ean = valorAtributo(meu.attributes, 'GTIN');
      if (meu && !titulo) titulo = meu.title;
    }
    // 1) produto de catálogo pelo EAN e os vendedores dele
    let produto = meu && meu.catalog_product_id ? meu.catalog_product_id : '';
    if (!produto && ean) {
      const r = await chamar('GET', `/products/search?status=active&site_id=MLB&product_identifier=${encodeURIComponent(ean)}`);
      produto = r && r.results && r.results[0] ? r.results[0].id : '';
    }
    let ids = [];
    if (produto) {
      const r = await chamar('GET', `/products/${produto}/items`);
      ids = (r.results || []).map((x) => x.item_id).filter(Boolean);
    }
    // 2) sem catálogo: busca pelo título, só anúncios Full
    if (!ids.length && titulo) {
      const q = palavras(titulo).slice(0, 6).join(' ');
      const r = await chamar('GET', `/sites/MLB/search?q=${encodeURIComponent(q)}&shipping=fulfillment&limit=15`);
      ids = (r.results || []).map((x) => x.id);
    }
    ids = ids.filter((x) => x !== item).slice(0, 15);
    const anuncios = [];
    for (let i = 0; i < ids.length; i += 20) {
      const r = await chamar('GET', `/items?ids=${ids.slice(i, i + 20).join(',')}&attributes=id,title,price,attributes,shipping,category_id,seller_id,sold_quantity,permalink`);
      for (const { body: a } of r || []) if (a && a.id) anuncios.push(a);
    }
    // 3) ficha da categoria: obrigatórios e recomendados
    const categoria = (meu && meu.category_id) || (anuncios[0] && anuncios[0].category_id) || '';
    let campos = [];
    if (categoria) {
      const r = await chamar('GET', `/categories/${categoria}/attributes`);
      campos = (Array.isArray(r) ? r : []).filter((c) => !(c.tags && (c.tags.hidden || c.tags.read_only)))
        .map((c) => ({ id: c.id, nome: c.name, obrigatorio: !!(c.tags && (c.tags.required || c.tags.catalog_required)) }));
    }
    let tendencias = [];
    if (categoria) { try { tendencias = ((await chamar('GET', `/trends/MLB/${categoria}`)) || []).slice(0, 20).map((t) => t.keyword); } catch { tendencias = []; } }

    const resumoAnuncio = (a) => {
      const preenchidos = new Set((a.attributes || []).filter((x) => x.value_name || x.value_id).map((x) => x.id));
      return {
        id: a.id, titulo: a.title, preco: a.price, full: !!(a.shipping && a.shipping.logistic_type === 'fulfillment'), vendidos: a.sold_quantity ?? null,
        ean: valorAtributo(a.attributes, 'GTIN'), link: a.permalink || '',
        preenchidos: campos.filter((c) => preenchidos.has(c.id)).length, totalCampos: campos.length,
        faltaObrigatorio: campos.filter((c) => c.obrigatorio && !preenchidos.has(c.id)).map((c) => c.nome),
        _ids: preenchidos,
      };
    };
    const concorrentes = anuncios.map(resumoAnuncio).sort((a, b) => (b.full - a.full) || ((b.vendidos || 0) - (a.vendidos || 0)) || (a.preco - b.preco)).slice(0, 5);
    const mim = meu ? resumoAnuncio(meu) : null;
    // De -> Para: campos que a maioria dos concorrentes preenche e o meu não
    const usoCampo = new Map();
    for (const c of concorrentes) for (const id of c._ids) usoCampo.set(id, (usoCampo.get(id) || 0) + 1);
    const faltaNoMeu = mim ? campos.filter((c) => !mim._ids.has(c.id) && (usoCampo.get(c.id) || 0) >= Math.ceil(concorrentes.length / 2)).map((c) => ({ campo: c.nome, concorrentes: usoCampo.get(c.id) })) : [];
    // palavras dos títulos Full, por frequência, marcando as que faltam no meu título
    const freq = new Map();
    for (const c of concorrentes.filter((x) => x.full).length ? concorrentes.filter((x) => x.full) : concorrentes) for (const p of new Set(palavras(c.titulo))) freq.set(p, (freq.get(p) || 0) + 1);
    const minhas = new Set(palavras(mim ? mim.titulo : titulo));
    const palavrasChave = [...freq].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([p, n]) => ({ palavra: p, anuncios: n, noMeu: minhas.has(p) }));
    const limpar = (x) => { if (!x) return x; const { _ids, ...r } = x; return r; };
    const j = { chave, ean, produto, categoria, geradaEm: agora(), meu: limpar(mim), concorrentes: concorrentes.map(limpar), faltaNoMeu, palavrasChave, tendencias };
    gravarCache(chave, j);
    log(`Full: ficha de concorrência ${ean || item || titulo} (${concorrentes.length} concorrentes)`);
    return j;
  }

  return { inventarios, estoqueFull, ficha, CONDICOES };
}

module.exports = { criar, CONDICOES, palavras };
