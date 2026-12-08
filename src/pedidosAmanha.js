// Pedidos de um dia futuro (normalmente amanhã) lidos das planilhas, para separar hoje (08/12/2026).
//
// O Mercado Livre segura a etiqueta do pedido "Para enviar amanhã" até a data de liberação (substatus
// "buffered", lead_time.buffering.date). Isso não se contorna: o que dá para adiantar é a separação.
// Este módulo é puro (sem rede, sem impressora): lê o .xlsx, escolhe os pedidos do dia e monta a lista.
// Quem usa é scripts/pedidos-amanha.js; os testes ficam em teste/teste-pedidos-amanha.js.
'use strict';
const crypto = require('crypto');
const zip = require('./zip');

// ---------- leitor mínimo de XLSX ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const desescapar = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => (
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()]));
const textos = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => desescapar(m[1] || '')).join('');
const coluna = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

// Devolve as linhas da primeira planilha como matriz de textos (células vazias = '').
function lerXlsx(buf) {
  const nomes = zip.nomes(buf);
  const comp = (n) => Number((n.match(/(\d+)\.xml$/) || [])[1] || 0);
  const folha = nomes.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => comp(a) - comp(b))[0];
  if (!folha) throw new Error('arquivo não é uma planilha XLSX');
  const compartilhados = nomes.includes('xl/sharedStrings.xml')
    ? [...zip.extrair(buf, 'xl/sharedStrings.xml').toString('utf8').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textos(m[1])) : [];
  const xml = zip.extrair(buf, folha).toString('utf8');
  const linhas = [];
  for (const m of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const r = Number(((m[1] || m[3] || '').match(/\br="(\d+)"/) || [])[1] || linhas.length + 1) - 1;
    // o TikTok grava uma <row r="1"> por célula: junta as que têm o mesmo número
    const linha = linhas[r] || [];
    for (const c of (m[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const ref = (attrs.match(/\br="([A-Z]+)\d+"/) || [])[1];
      const tipo = (attrs.match(/\bt="(\w+)"/) || [])[1] || '';
      const corpo = c[2] || '';
      const v = (corpo.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let valor = '';
      if (tipo === 's') valor = compartilhados[Number(v)] || '';
      else if (tipo === 'inlineStr') valor = textos(corpo);
      else if (v !== undefined) valor = desescapar(v);
      linha[ref ? coluna(ref) : linha.length] = valor.trim();
    }
    linhas[r] = linha;
  }
  for (let i = 0; i < linhas.length; i++) linhas[i] = Array.from(linhas[i] || [], (x) => x || '');
  return Array.from(linhas, (l) => l || []);
}

// ---------- datas ----------
const MESES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const normalizar = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const iso = (d) => d.toISOString().slice(0, 10);
const somarDias = (dia, n) => { const d = new Date(`${dia}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const hojeSP = (agora = new Date()) => agora.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const amanhaSP = (agora = new Date()) => somarDias(hojeSP(agora), 1);

// Mesmo critério de separacao/pedidos.py (prazo_despacho): devolve { data, atrasado }.
function prazoDespacho(texto, base) {
  const t = normalizar(texto);
  if (!t || !base) return { data: '', atrasado: false };
  if (/atras|venceu|expirou/.test(t) && !/para nao ter atras|evitar atras/.test(t)) return { data: base, atrasado: true };
  if (/\bhoje\b/.test(t)) return { data: base, atrasado: false };
  if (/\bamanha\b/.test(t)) return { data: somarDias(base, 1), atrasado: false };
  const m = t.match(new RegExp(`\\b(\\d{1,2}) de (${MESES.join('|')})\\b`));
  if (m) {
    const ano = Number(base.slice(0, 4));
    let alvo = `${ano}-${String(MESES.indexOf(m[2]) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    if (alvo < somarDias(base, -60)) alvo = `${ano + 1}${alvo.slice(4)}`;
    return { data: alvo, atrasado: false };
  }
  return { data: '', atrasado: false };
}

// Data do relatório do ML ("Status das suas vendas em 8 de dezembro de 2026") ou do nome do arquivo.
function dataDoRelatorio(linhas, nomeArquivo = '') {
  for (const l of linhas.slice(0, 10)) {
    const m = normalizar(l.join(' ')).match(new RegExp(`(\\d{1,2}) de (${MESES.join('|')}) de (\\d{4})`));
    if (m) return `${m[3]}-${String(MESES.indexOf(m[2]) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  const f = String(nomeArquivo).match(/(20\d{2})(\d{2})(\d{2})_Vendas/);
  return f ? `${f[1]}-${f[2]}-${f[3]}` : '';
}

// ---------- Mercado Livre ----------
const ESTADOS_ABERTOS = /^(para enviar|pronto para|etiqueta (impressa|pronta)|esta atrasad)/;
const CANCELADO = /cancel|devolu|reclama|entregue|a caminho|mediac/;

function lerMl(linhas, nomeArquivo = '', hoje = hojeSP()) {
  const h = linhas.findIndex((l) => l.includes('N.º de venda') && l.includes('Estado'));
  if (h < 0) throw new Error('não é o relatório de vendas do Mercado Livre (falta a coluna "N.º de venda")');
  const cab = linhas[h];
  const col = (nome) => cab.indexOf(nome);
  const base = dataDoRelatorio(linhas, nomeArquivo) || hoje;
  const C = Object.fromEntries(Object.entries({
    pedido: 'N.º de venda', estado: 'Estado', descricao: 'Descrição do status', pacoteSim: 'Pacote de diversos produtos', unidades: 'Unidades',
    sku: 'SKU', anuncio: '# de anúncio', titulo: 'Título do anúncio', variacao: 'Variação', comprador: 'Comprador', envio: 'Identificador do envio', rastreio: 'Número de rastreamento',
  }).map(([k, n]) => [k, col(n)]));
  const v = (l, k) => (C[k] >= 0 ? String(l[C[k]] || '').trim() : '');
  const itens = []; const fora = [];
  let pacote = null;
  for (const l of linhas.slice(h + 1)) {
    const pedido = v(l, 'pedido');
    if (!/^\d+$/.test(pedido)) continue;
    const estado = v(l, 'estado');
    if (!v(l, 'titulo') && /^pacote de \d+ produtos?$/i.test(estado)) {
      pacote = { pedido, envio: v(l, 'envio'), rastreio: v(l, 'rastreio'), comprador: v(l, 'comprador'), descricao: v(l, 'descricao') };
      continue;
    }
    if (!v(l, 'titulo')) continue;
    const herdar = pacote && !v(l, 'envio') && v(l, 'pacoteSim') === 'Sim';
    if (!herdar) pacote = null;
    const descricao = v(l, 'descricao') || (herdar ? pacote.descricao : '');
    const { data, atrasado } = prazoDespacho(`${estado} ${descricao}`, base);
    const item = {
      channel: 'Mercado Livre', order: pedido, package: herdar ? pacote.pedido : '', buyer: herdar ? pacote.comprador : v(l, 'comprador'),
      code: herdar ? pacote.envio : v(l, 'envio'), tracking: herdar ? pacote.rastreio : v(l, 'rastreio'), title: v(l, 'titulo'), sku: v(l, 'sku'),
      product_id: v(l, 'anuncio'), variation: v(l, 'variacao'), quantity: Math.max(1, parseInt(v(l, 'unidades'), 10) || 1),
      status: estado, ship_text: descricao, ship_date: data, ship_late: atrasado,
      // "etiqueta estará pronta amanhã" / "poderá imprimir a etiqueta amanhã": bloqueio do ML até a data
      etiquetaBloqueada: /etiqueta estara pronta|podera imprimir a etiqueta/.test(normalizar(descricao)),
    };
    const est = normalizar(estado);
    if (CANCELADO.test(est) || !ESTADOS_ABERTOS.test(est)) { fora.push({ ...item, motivo: estado }); continue; }
    itens.push(item);
  }
  return { base, itens, fora };
}

// ---------- TikTok ----------
// Aceita a lista "Para enviar" (OrderSKUList, só o número) ou o relatório completo de pedidos (com produto).
function lerTiktok(linhas) {
  const h = linhas.findIndex((l) => l.includes('Order ID'));
  if (h < 0) throw new Error('não é uma planilha de pedidos do TikTok (falta a coluna "Order ID")');
  const cab = linhas[h];
  const col = (...nomes) => nomes.map((n) => cab.indexOf(n)).find((i) => i >= 0) ?? -1;
  const C = { cancelPor: col('Cancel By'), cancelado: col('Cancelled Time'), pedido: col('Order ID'), produto: col('Product Name'), sku: col('Seller SKU'), skuId: col('SKU ID'), variacao: col('Variation'), qtd: col('Quantity'), rastreio: col('Tracking ID'), quem: col('Recipient', 'Buyer Username'), estado: col('Order Status'), pacote: col('Package ID') };
  const v = (l, k) => (C[k] >= 0 ? String(l[C[k]] || '').trim() : '');
  const vistos = new Set(); const itens = []; const fora = [];
  for (const l of linhas.slice(h + 1)) {
    const pedido = v(l, 'pedido');
    if (!/^\d{10,}$/.test(pedido)) continue; // pula a linha de explicação ("Platform unique order ID.")
    if (v(l, 'cancelPor') || v(l, 'cancelado') || /cancel/i.test(v(l, 'estado'))) { fora.push({ channel: 'TikTok Shop', order: pedido, motivo: 'cancelado' }); continue; }
    const semProduto = !v(l, 'produto');
    const chave = semProduto ? pedido : `${pedido}|${v(l, 'skuId') || v(l, 'produto')}|${v(l, 'variacao')}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    itens.push({
      channel: 'TikTok Shop', order: pedido, package: v(l, 'pacote'), buyer: v(l, 'quem'), code: v(l, 'rastreio'), tracking: v(l, 'rastreio'),
      title: semProduto ? 'Produto não informado na planilha "Para enviar" do TikTok' : v(l, 'produto'), sku: v(l, 'sku'), product_id: v(l, 'skuId'),
      variation: v(l, 'variacao'), quantity: Math.max(1, parseInt(v(l, 'qtd'), 10) || 1), status: v(l, 'estado') || 'Para enviar',
      ship_text: 'TikTok: a planilha não traz prazo', ship_date: '', ship_late: false, semProduto,
    });
  }
  return { itens, fora };
}

// ---------- lista ----------
const doDia = (itens, dia) => itens.filter((i) => i.ship_date === dia);

// Separação por produto: SKU (ou título) + variação, com a quantidade somada e os pedidos.
function listaSeparacao(itens) {
  const grupos = new Map();
  for (const i of itens) {
    const k = `${i.channel}|${(i.sku || i.title).toUpperCase()}|${i.variation}`;
    const g = grupos.get(k) || { canal: i.channel, sku: i.sku, titulo: i.title, variacao: i.variation, quantidade: 0, pedidos: [], semProduto: !!i.semProduto };
    g.quantidade += i.quantity; g.pedidos.push(i.order);
    grupos.set(k, g);
  }
  return [...grupos.values()].sort((a, b) => a.canal.localeCompare(b.canal) || b.quantidade - a.quantidade || a.titulo.localeCompare(b.titulo));
}

// Situação da etiqueta de cada pedido, em palavras (sem API: pelo texto do relatório).
function situacaoEtiqueta(i, dia) {
  if (i.channel === 'TikTok Shop') return i.semProduto ? 'TikTok: etiqueta pelo robô do TikTok; produto não veio na planilha (exporte o relatório completo de pedidos)' : 'TikTok: etiqueta pelo robô do TikTok';
  if (i.etiquetaBloqueada) return `bloqueada pelo Mercado Livre até ${dia.slice(8)}/${dia.slice(5, 7)}; sai sozinha na térmica quando liberar`;
  return 'liberada no Mercado Livre';
}

// Prazo pelo volume: 30 s + 2 s por pedido, com teto de 10 min.
const prazoPorVolume = (n) => Math.min(10 * 60000, 30000 + 2000 * Math.max(0, n));

// Idempotência da impressão do checklist: mesma seleção do mesmo dia não sai duas vezes.
const assinatura = (itens) => crypto.createHash('sha256').update(itens.map((i) => `${i.channel}|${i.order}|${i.sku || i.title}|${i.variation}|${i.quantity}`).sort().join('\n')).digest('hex').slice(0, 16);
function jaImpresso(estado, dia, hash) { return ((estado.impressos || {})[dia] || []).some((x) => x.hash === hash); }
function marcarImpresso(estado, dia, hash, extra = {}) {
  estado.impressos = estado.impressos || {};
  estado.impressos[dia] = (estado.impressos[dia] || []).concat({ hash, quando: new Date().toISOString(), ...extra });
  // guarda só os últimos 15 dias
  for (const d of Object.keys(estado.impressos)) if (d < somarDias(hojeSP(), -15)) delete estado.impressos[d];
  return estado;
}

const cel = (s) => String(s || '-').replace(/\|/g, '/').replace(/\s+/g, ' ');
// Relatório em Markdown (fica em logs/ e no terminal).
function relatorio({ dia, itens, fora = [], conferencia = null }) {
  const dm = `${dia.slice(8)}/${dia.slice(5, 7)}`;
  const l = [`# Pedidos para despachar em ${dm}`, '', `${itens.length} pedido(s) · ${itens.reduce((s, i) => s + i.quantity, 0)} unidade(s)`, '', '## Separação por produto', '', '| Canal | SKU | Produto | Variação | Qtd | Pedidos |', '|---|---|---|---|---:|---|'];
  for (const g of listaSeparacao(itens)) l.push(`| ${g.canal} | ${cel(g.sku)} | ${cel(g.titulo)} | ${cel(g.variacao)} | ${g.quantidade} | ${g.pedidos.join(', ')} |`);
  l.push('', '## Pedidos e etiquetas', '', '| Canal | Pedido | Envio | Comprador | Etiqueta |', '|---|---|---|---|---|');
  for (const i of itens) {
    const c = conferencia && i.code ? (conferencia.has(String(i.code)) ? ' (já impressa)' : ' (ainda não impressa)') : '';
    l.push(`| ${i.channel} | ${i.order} | ${cel(i.code)} | ${cel(i.buyer)} | ${situacaoEtiqueta(i, dia)}${c} |`);
  }
  if (fora.length) l.push('', '## Fora desta lista', '', ...fora.map((f) => `- ${f.channel} ${f.order}: ${cel(f.motivo)}`));
  return `${l.join('\n')}\n`;
}

module.exports = { lerXlsx, lerMl, lerTiktok, prazoDespacho, dataDoRelatorio, doDia, listaSeparacao, situacaoEtiqueta, prazoPorVolume, assinatura, jaImpresso, marcarImpresso, relatorio, hojeSP, amanhaSP, somarDias };
