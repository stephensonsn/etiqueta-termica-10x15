// Shopee (extensao-chrome/shopee.js, 16/12/2026): leitura dos cartões da aba "A Enviar" (um pacote por
// linha, cancelado fora) e o link do arquivo na resposta da Shopee. Dados inventados.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const codigo = fs.readFileSync(path.join(__dirname, '..', 'extensao-chrome', 'shopee.js'), 'utf8');
const ctx = { __TESTE__: true, location: { pathname: '/portal/sale/order' }, sessionStorage: { getItem: () => null, setItem() {} }, document: {}, chrome: { runtime: { onMessage: { addListener() {} } }, storage: { local: { get: async () => ({}), set: async () => {} } } } };
ctx.window = ctx; ctx.top = ctx;
vm.runInNewContext(codigo, ctx);
const { pacotesDe, acharLink, triagemNfe, liberado, aOrganizar } = ctx.__shopee;

const cartao = (status, pacotes, pedido = 111) => ({ order_card: { card_header: { order_sn: 'SN' + pedido }, status_info: { status }, order_ext_info: { order_id: pedido }, package_ext_info_list: pacotes } });
const pk = (n, extra = {}) => ({ package_number: n, fulfilment_channel_id: 90006, has_tracking: false, ...extra });

const lista = JSON.parse(JSON.stringify(pacotesDe([
  cartao('A enviar', [pk('OFGTESTE01', { has_tracking: true })], 1),
  cartao('A enviar', [pk('OFGTESTE02'), pk('OFGTESTE03')], 2),
  cartao('Cancelado', [pk('OFGTESTE04')], 3),
  { package_level_order_card: null },
])));
assert.deepStrictEqual([...lista.map((p) => p.pacote)], ['OFGTESTE01', 'OFGTESTE02', 'OFGTESTE03'], 'cancelado e cartão vazio ficam fora');
assert.strictEqual(lista[0].canal, 90006);
assert.strictEqual(lista[0].rastreio, true);
assert.strictEqual(lista[1].pedido, '2');
assert.strictEqual(lista[0].grupo, 0, 'sem grupo de envio vale 0, como a página');

assert.strictEqual(acharLink({ list: [{ file_link: 'https://arquivo.exemplo/x.zip' }] }), 'https://arquivo.exemplo/x.zip');
assert.strictEqual(acharLink({ status: 'gerando' }), '');

// NF-e: só emite o que a Shopee libera; cadastro fiscal incompleto e pré-venda ficam com a pessoa
const t = JSON.parse(JSON.stringify(triagemNfe([
  { order_id: 900000000000001, can_issue_nfe_invoice: true, incomplete_tax_info_item_id_list: [], pre_order_ship_by_date_alert: false },
  { order_id: 900000000000002, can_issue_nfe_invoice: true, incomplete_tax_info_item_id_list: [123], pre_order_ship_by_date_alert: false },
  { order_id: 900000000000003, can_issue_nfe_invoice: true, incomplete_tax_info_item_id_list: [], pre_order_ship_by_date_alert: true },
  { order_id: 900000000000004, can_issue_nfe_invoice: false, incomplete_tax_info_item_id_list: [] },
  { can_issue_nfe_invoice: true },
])));
assert.deepStrictEqual(t, { emitir: ['900000000000001'], cadastro: ['900000000000002'], preVenda: ['900000000000003'], recusado: ['900000000000004'] });
assert.deepStrictEqual(JSON.parse(JSON.stringify(triagemNfe(undefined))), { emitir: [], cadastro: [], preVenda: [], recusado: [] });
assert.ok(!/Nunca emite NF-e/.test(codigo), 'a Shopee agora emite a NF-e');

// etiqueta liberada: só a de envio conta; a lista de separação sai mesmo sem o envio organizado
assert.strictEqual(liberado({ can_print_normal_waybill: false, can_print_c2c_waybill: false, can_print_pick_list: true, can_print_packing_list: false }), false);
assert.strictEqual(liberado({ can_print_normal_waybill: true, can_print_pick_list: true }), true);
assert.strictEqual(liberado({ can_print_c2c_waybill: true }), true);
assert.strictEqual(liberado({ primary_package_number: 'X' }), true, 'sem flags e sem erro: libera');
assert.strictEqual(liberado({ fail_reason: 'sem rastreio' }), false);

// organizar envio: só sem rastreio, com a nota emitida e sem trava
const pacs = [
  { pedido: '1', pacote: 'OFGTESTE01', rastreio: true },
  { pedido: '2', pacote: 'OFGTESTE02', rastreio: false },
  { pedido: '3', pacote: 'OFGTESTE03', rastreio: false },
  { pedido: '4', pacote: 'OFGTESTE04', rastreio: false },
];
assert.deepStrictEqual(aOrganizar(pacs, new Set(['3']), { OFGTESTE04: 1 }).map((p) => p.pacote), ['OFGTESTE02']);
assert.strictEqual(JSON.parse(JSON.stringify(pacotesDe([cartao('A enviar', [pk('OFGTESTE05', { is_pickup_only: true })], 5)])))[0].soColeta, true);
assert.ok(!/Nunca organiza o envio/.test(codigo), 'a Shopee agora organiza o envio');

// manifesto: Shopee carrega o robô só na lista de pedidos e o ícone em toda a Central do Vendedor
const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extensao-chrome', 'manifest.json'), 'utf8'));
const scripts = (arq) => m.content_scripts.filter((c) => c.js.includes(arq)).flatMap((c) => c.matches);
assert.deepStrictEqual(scripts('shopee.js'), ['https://seller.shopee.com.br/portal/sale/order*']);
assert.deepStrictEqual(scripts('painel-shopee.js'), ['https://seller.shopee.com.br/*']);
assert.ok(scripts('aviso-automacao.js').includes('https://seller.shopee.com.br/portal/sale/order*'));
assert.ok(m.host_permissions.includes('https://seller.shopee.com.br/*'));
console.log('ok: shopee (cartões, link, NF-e e manifesto)');
