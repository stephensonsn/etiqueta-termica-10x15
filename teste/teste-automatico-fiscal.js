// Pedido parado por falta de dado fiscal (02/12/2026): a lista "Resolver" precisa abrir a página do
// produto, sair sozinha quando a nota passa a emitir, e o quadrinho nunca pode dizer "Tudo em dia"
// sem ter conferido com a ponte.
'use strict';
const assert = require('assert');
const { criar } = require('./ambiente-extensao');

(async () => {
  // produtos de cada pedido: nome, variação, imagem e a página de edição com a marca #etiqueta-fiscal
  const a = criar();
  a.respostaFetch = async () => ({ code: 0, data: { main_order: [{ main_order_id: '587528249564496919', sku_module: [
    { product_id: '1738525246272276213', product_name: 'Squishy Bolinho', sku_name: 'Rosa', product_image: { thumb_url_list: ['https://p16.exemplo/a.jpg'] } },
    { product_id: '1738525246272276213', product_name: 'Squishy Bolinho', sku_name: 'Azul' },
  ] }] } });
  const pr = await a.f.produtosDe(['587528249564496919']);
  const lista = pr['587528249564496919'];
  assert.equal(lista.length, 1, 'o mesmo produto aparece uma vez');
  assert.equal(lista[0].url, 'https://seller-br.tiktok.com/product/edit/1738525246272276213?shop_region=BR#etiqueta-fiscal', 'Resolver abre a página do produto');
  assert.equal(lista[0].nome, 'Squishy Bolinho');
  assert.equal(lista[0].imagem, 'https://p16.exemplo/a.jpg');
  a.respostaFetch = async () => { throw new Error('rede caiu'); };
  assert.deepEqual(await a.f.produtosDe(['1']), {}, 'sem rede: não quebra a rodada');

  // travado que passa a emitir sai da lista; o que segue sem cadastro fica com nova tentativa
  const trav = { 111: { quando: 1, tentativa: 1, motivo: 'x', produtos: lista }, 222: { quando: 1, tentativa: 1, motivo: 'x', produtos: [] } };
  const linhas = a.f.atualizarTravados(trav, { ok: ['111'], cadastro: { 222: 'ainda falta (33009007)', 333: 'falta (33009007)' }, outro: {} }, { 333: lista }, 500);
  assert(!trav['111'], 'corrigido sai da lista');
  assert.equal(trav['222'].tentativa, 500, 'ainda sem cadastro: marca a nova tentativa');
  assert.equal(trav['333'].produtos[0].id, '1738525246272276213', 'novo travado já vem com o produto');
  assert(linhas.some((l) => /corrigido/.test(l)) && linhas.some((l) => /Resolver/.test(l)));

  // lista publicada para o background (pulso -> painel)
  a.ctx.localStorage.setItem('etiqueta-termica-auto-travados', JSON.stringify({ 333: trav['333'] }));
  a.f.publicar({ ttConferencia: { res: 'sem-ponte', quando: 1 } });
  assert.equal(a.armazem.ttFiscais[0].pedido, '333');
  assert.equal(a.armazem.ttFiscais[0].produtos[0].url, lista[0].url);
  assert.equal(a.armazem.ttConferencia.res, 'sem-ponte');

  // conferência honesta
  assert.match(a.f.fraseRodada(false, 'sem-ponte', '10:00'), /Não consegui conferir com a ponte/);
  assert.doesNotMatch(a.f.fraseRodada(false, 'sem-ponte', '10:00'), /Tudo em dia/);
  assert.match(a.f.fraseRodada(false, 'ok', '10:00'), /Tudo em dia/);

  console.log('ok pendência fiscal: Resolver abre o produto, corrigido sai da lista, conferência não mente');
})().catch((e) => { console.error(e); process.exit(1); });
