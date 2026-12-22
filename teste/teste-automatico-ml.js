// Mercado Livre pela extensão (02/12/2026): a aba da automação lê os cartões de Vendas e decide o que
// fazer com cada um, como o TikTok. Textos tirados da tela real (nomes trocados).
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const fonte = fs.readFileSync(path.join(__dirname, '..', 'extensao-chrome', 'mercadolivre.js'), 'utf8');
const ctx = { __TESTE__: true, location: { pathname: '/vendas/omni/lista', search: '?filters=TAB_NEXT_DAYS' }, document: { querySelectorAll: () => [] }, console };
ctx.globalThis = ctx;
vm.runInNewContext(fonte, ctx);
const f = ctx.__teste;

const botao = (rotulo, { href = '', desativado = false, tag = 'BUTTON' } = {}) => ({ tagName: tag, innerText: rotulo, href, className: desativado ? 'andes-button andes-button--disabled' : 'andes-button', disabled: false });
const cartao = (linhas, botoes) => ({ innerText: linhas.join('\n'), querySelectorAll: (sel) => (sel === 'a' ? botoes.filter((b) => b.tagName === 'A') : botoes) });

const pronta = cartao(['#2000019949276368', '#2000019949276368', '#48709990421', 'Identificador do envio: #48709990421', '2 dez 18:26 hs', 'Não afeta sua reputação', 'COMPRADORA1', 'Compradora Um', 'COMPRADORA1', 'Iniciar conversa',
  'Etiqueta pronta para impressão', 'Você tem até amanhã às 15:30 h para despachar o pacote em uma Agência Mercado Livre e não ter atrasos.', 'Imprimir etiqueta',
  'Mini Squishy Glitter Brilha No Escuro Macio Sensorial Variado', '1 unidade'], [botao('Imprimir etiqueta')]);
const semFiscal = cartao(['#2000000000000777', 'Identificador do envio: #40000000777', 'Anúncio sem dados fiscais', 'Adicione os dados fiscais para poder emitir a NF-e e entregar o pacote',
  'Adicionar dados fiscais', 'Kit 3 Squishies Led Urso, Manteiga E Queijo Variado'], [botao('Adicionar dados fiscais', { tag: 'A', href: 'https://myaccount.mercadolivre.com.br/fiscal-information/order/2000000000000777?callback=x' })]);
const emitir = cartao(['#2000016393441935', 'Identificador do envio: #48699724734', 'Pronta para emitir NF-e da venda', 'Logo poderá imprimir a etiqueta de envio', 'Emitir NF-e',
  'Kit 3 Mini Squishy Com Led Diamante Em.3 Cores Sortidas Variados'], [botao('Emitir NF-e', { tag: 'A', href: 'https://myaccount.mercadolivre.com.br/invoices/order/2000019926998666?source=ml' })]);
const futuro = cartao(['#2000016389335701', 'Identificador do envio: #48697528892', 'Para enviar no dia 7 de dezembro',
  'O comprador escolheu um envio padrão, e a etiqueta estará pronta no dia 7 de dezembro.', 'Imprimir etiqueta'], [botao('Imprimir etiqueta', { desativado: true })]);
const cancelada = cartao(['#2000016199849621', 'Identificador do envio: #48600255190', 'Venda cancelada. Não envie.', 'Ver detalhe'], []);

// leitura de cada cartão
const c = [pronta, semFiscal, emitir, futuro, cancelada].map(f.lerCartao);
assert.deepStrictEqual(c.map((x) => x.situacao), ['imprimir', 'fiscal', 'emitir', 'esperar', 'cancelada']);
assert.deepStrictEqual([c[0].venda, c[0].envio], ['2000019949276368', '48709990421']);
assert.deepStrictEqual([c[0].nick, c[0].comprador], ['COMPRADORA1', 'Compradora Um'], 'comprador e apelido do cartão (03/12)');
assert.deepStrictEqual([c[1].nick, c[1].comprador], ['', ''], 'cartão sem apelido repetido: não inventa comprador');
assert.ok(c[0].botaoImprimir, 'botão Imprimir etiqueta ativo');
assert.ok(!c[3].botaoImprimir, 'botão desativado (etiqueta só no dia 7) não conta');
assert.ok(c[2].ids.includes('2000019926998666'), 'pedido do link de emissão entra nos números do pacote');
assert.ok(/invoices\/order\/2000019926998666/.test(c[2].urlEmitir));

// decisão
const agora = 1_800_000_000_000;
let d = f.decidir(c, [], {}, agora);
assert.deepStrictEqual(d.imprimir.map((x) => x.envio), ['48709990421'], 'imprime só a etiqueta pronta');
assert.deepStrictEqual(d.emitir.map((x) => x.venda), ['2000016393441935'], 'emite a nota da venda pronta para emitir');
assert.strictEqual(d.fiscais.length, 1);
assert.ok(/fiscal-information/.test(d.fiscais[0].produtos[0].url), 'Resolver abre o cadastro fiscal da venda');
assert.ok(d.abertos.includes('48697528892') && d.abertos.includes('2000019949276368'), 'futuro e pronto continuam em aberto');
assert.ok(!d.abertos.includes('48600255190'), 'cancelada não conta como em aberto (sai da separação)');

// já impressa na ponte: não clica de novo
d = f.decidir(c, ['48709990421'], {}, agora);
assert.strictEqual(d.imprimir.length, 0, 'etiqueta já impressa não sai de novo');

// nota pedida há pouco: espera 15 min; depois de 3 tentativas vira pendência e não tenta mais
d = f.decidir(c, [], { 2000016393441935: { n: 1, quando: agora - 60_000 } }, agora);
assert.strictEqual(d.emitir.length, 0, 'não clica Emitir de novo antes de 15 min');
d = f.decidir(c, [], { 2000016393441935: { n: 1, quando: agora - f.TRAVA_NFE - 1 } }, agora);
assert.strictEqual(d.emitir.length, 1, 'tenta de novo depois de 15 min');
d = f.decidir(c, [], { 2000016393441935: { n: f.MAX_TENTATIVAS_NFE, quando: 0 } }, agora);
assert.deepStrictEqual([d.emitir.length, d.parados.length], [0, 1], 'depois de 3 tentativas para e avisa');

// emissão só pelo próprio Mercado Livre
const falso = f.lerCartao(cartao(['#2000016393441935', 'Pronta para emitir NF-e da venda'], [botao('Emitir NF-e', { tag: 'A', href: 'https://exemplo.com/invoices/order/1' })]));
assert.strictEqual(f.decidir([falso], [], {}, agora).emitir.length, 0, 'link de fora do ML nunca é aberto');

assert.ok(/filters=TAB_NEXT_DAYS/.test(f.urlAba('TAB_NEXT_DAYS')) && /limit=50/.test(f.urlAba('TAB_TODAY')));
// 03/12: o aviso não pode ficar na frente do painel do ML (Excel de vendas, Exportar): deixa o clique passar e some
// 04/12/2026: as mensagens vão para o monitor de status (painel-ml.js), igual ao do TikTok
assert.ok(/mlLog/.test(fonte) && !/quadro\.style/.test(fonte), 'mensagens da automação vão para o monitor (mlLog), sem aviso solto na página');
{
  const painel = fs.readFileSync(path.join(__dirname, '..', 'extensao-chrome', 'painel-ml.js'), 'utf8');
  const manif = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extensao-chrome', 'manifest.json'), 'utf8'));
  const cs = manif.content_scripts.find((c) => c.js.includes('painel-ml.js'));
  assert.ok(cs && cs.matches.includes('https://vendedores.mercadolivre.com.br/*'), 'monitor do ML em todas as páginas de vendedor');
  for (const t of ["modo: 'icone'", "modo: 'aberto'", "modo: 'fechado'", 'data-ponto', 'mlEtapa', 'pendencias', '#16A34A', '#DC2626', '#94A3B8'])
    assert.ok(painel.includes(t), `monitor do ML tem ${t}`);
  assert.ok(!/\.click\(\)/.test(painel), 'o monitor só mostra: não clica em nada da página');
}
// 15/12/2026: conferência leve (sem recarregar) só pede a leitura completa quando há o que fazer
{
  const c = (venda, situacao, extra = {}) => ({ venda, envio: '', situacao, titulo: 'Kit teste', nick: '', comprador: '', ids: [venda], urlEmitir: '', urlFiscal: '', botaoImprimir: null, ...extra });
  const agora = 1_800_000_000_000;
  const emitir = { urlEmitir: 'https://www.mercadolivre.com.br/invoices/order/1/review' };
  assert.strictEqual(f.precisaRecarregar([c('2001', 'esperar'), c('2002', 'cancelada')], [], {}, agora).recarregar, false, 'nada a fazer: não recarrega');
  assert.strictEqual(f.precisaRecarregar([c('2001', 'imprimir')], ['2001'], {}, agora).recarregar, false, 'etiqueta já tratada: não recarrega');
  assert.strictEqual(f.precisaRecarregar([c('2001', 'imprimir'), c('2003', 'imprimir')], ['2001'], {}, agora).novas, 1, 'etiqueta nova: recarrega');
  assert.strictEqual(f.precisaRecarregar([c('2004', 'emitir', emitir)], [], {}, agora).recarregar, true, 'nota para emitir: recarrega');
  assert.strictEqual(f.precisaRecarregar([c('2004', 'emitir', emitir)], [], { 2004: { n: 1, quando: agora - 60000 } }, agora).recarregar, false, 'nota pedida há pouco: espera a trava');
  assert.strictEqual(f.precisaRecarregar([c('2005', 'fiscal')], [], {}, agora).fiscais.length, 1, 'pendência fiscal sai da leitura leve');
}
// 15/12/2026: lista pela API interna da tela (JSON), sem recarregar; dados inventados
{
  const linha = (venda, envio, status, primaria, extra = {}) => ({ id: `row-${venda}_${venda}`, uiType: 'row', data: {
    identificationData: { id: `#${venda}`, shipmentId: envio, buyer: { name: 'Maria Teste', nickName: 'MARIATESTE01' } },
    productData: { label: 'Kit teste com dez pecas' },
    statusActionsData: { status, description: 'texto', primaryAction: primaria, secondaryActions: { actions: extra.sec || [] } },
  } });
  const j = { response: [{ type: 'update_storage', data: {} }, { type: 'update_complete_bricks', data: { bricks: [{ id: 'list_marketshops', bricks: [
    linha('2000000000000001', 40000000001, 'Etiqueta pronta para impressão', { text: 'Imprimir etiqueta', actionId: 'print_ship_label' }),
    linha('2000000000000002', 40000000002, 'Pronta para emitir NF-e', { text: 'Emitir NF-e', url: 'https://www.mercadolivre.com.br/invoices/order/2/review' }),
    linha('2000000000000003', 40000000003, 'Para enviar amanhã', { text: 'Imprimir etiqueta' }),
    linha('2000000000000004', 0, 'Reclamação com devolução habilitada', { text: 'Ver detalhe', url: 'https://www.mercadolivre.com.br/vendas/4/detalhe' }),
    linha('2000000000000005', 40000000005, 'Anúncio sem dados fiscais', { text: 'Adicionar dados fiscais', url: 'https://www.mercadolivre.com.br/anuncios/5' }),
  ] }] } }] };
  const cs = f.linhasDoJson(j).map(f.cartaoDoJson);
  assert.strictEqual(cs.length, 5, 'acha as linhas dentro da lista');
  assert.deepStrictEqual(cs.map((c) => c.situacao).join(','), 'imprimir,emitir,esperar,devolucao,fiscal');
  assert.strictEqual(cs[0].envio, '40000000001'); assert.strictEqual(cs[0].venda, '2000000000000001');
  assert.strictEqual(cs[0].comprador, 'Maria Teste'); assert.strictEqual(cs[0].nick, 'MARIATESTE01');
  assert.strictEqual(cs[1].urlEmitir, 'https://www.mercadolivre.com.br/invoices/order/2/review', 'link da NF-e');
  assert.strictEqual(cs[4].urlFiscal, 'https://www.mercadolivre.com.br/anuncios/5');
  const d = f.decidir(cs, [], {}, Date.now());
  assert.strictEqual(d.emitir.length, 1); assert.strictEqual(d.fiscais.length, 1);
  assert.ok(!d.abertos.includes('2000000000000004'), 'devolução não conta como aberto');
  const pd = f.pedidoDaLista('TAB_TODAY');
  assert.strictEqual(pd.path, '/packs/marketplace/list');
  assert.ok(pd.queryParams.some((q) => q.key === 'filters' && q.value === 'TAB_TODAY'));
  assert.strictEqual(f.linhasDoJson({}).length, 0, 'resposta estranha: lista vazia, sem erro');
  assert.ok(pd.queryParams.some((q) => q.key === 'offset' && q.value === '0'), 'sem página: offset 0');
  assert.ok(f.pedidoDaLista('TAB_FINISHED', 100).queryParams.some((q) => q.key === 'offset' && q.value === '100'), 'página seguinte pelo offset');
  // 16/12/2026: produtos de cada venda (título, variação, SKU, quantidade, anúncio); dados inventados
  assert.deepStrictEqual(JSON.parse(JSON.stringify(cs[0].produtos)), [{ titulo: 'Kit teste com dez pecas', variacao: '', sku: '', qtd: 1, anuncio: '' }], 'sem lista de produtos: usa o rótulo da venda');
  const pr = f.produtosDoJson({ label: 'Pacote', products: [
    { label: 'Squishy Teste Azul', descriptions: ['Cor: Azul', 'Tamanho: P'], quantity: '3 unidades', sku: 'SKU: SKU-TES…', skuData: { value: 'SKU-TESTE-1' }, url: 'https://produto.mercadolivre.com.br/MLB-1234567890-squishy-teste-_JM' },
    { label: 'Chaveiro Teste', descriptions: [], quantity: '1 unidade', sku: 'SKU: CURTO-1', url: '' },
    { label: 'Sem SKU inteiro', quantity: '2 unidades', sku: 'SKU: ABC…' },
    { label: '', quantity: '1 unidade' },
  ] });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(pr.map((p) => [p.titulo, p.variacao, p.sku, p.qtd, p.anuncio]))), [
    ['Squishy Teste Azul', 'Cor: Azul · Tamanho: P', 'SKU-TESTE-1', 3, 'MLB1234567890'],
    ['Chaveiro Teste', '', 'CURTO-1', 1, ''],
    ['Sem SKU inteiro', '', '', 2, ''],
  ], 'SKU completo, quantidade, variação e anúncio; SKU cortado não vale');
}
// 22/12/2026: o ML passou a chamar o botão de "Emitir nota fiscal"
{
  const novo = f.lerCartao(cartao(['#2000000000000099', 'Identificador do envio: #40000000099', 'Pronta para emitir NF-e da venda', 'Emitir nota fiscal'],
    [botao('Emitir nota fiscal', { tag: 'A', href: 'https://myaccount.mercadolivre.com.br/invoices/order/2000000000000099?source=ml' })]));
  assert.strictEqual(novo.situacao, 'emitir');
  assert.ok(novo.urlEmitir, 'acha o link do botão Emitir nota fiscal');
  const dn = f.decidir([novo], [], {}, Date.now());
  assert.deepStrictEqual([dn.emitir.length, dn.parados.length], [1, 0]);
  const semLink = { ...novo, urlEmitir: '' };
  const ds = f.decidir([semLink], [], {}, Date.now());
  assert.deepStrictEqual([ds.emitir.length, ds.parados.length], [0, 1], 'sem link vira aviso');
}

console.log('ok Mercado Livre pela extensão: imprime a pronta, emite a NF-e, pendência fiscal, abertos sem cancelada');
