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

// número do pedido lido na etiqueta (17/12/2026): só com 3 das 4 leituras iguais
{
  const { pedidoShopee } = require('../src/etiqueta');
  const l = (t) => [{ t: 'ID pedido:' }, { t }];
  assert.strictEqual(pedidoShopee([l('261201ABCD1234 Contrato: 1'), l('261201ABCD1234'), l('261201ABCD1234'), l('261201ABCDI234')]), '261201ABCD1234');
  assert.strictEqual(pedidoShopee([l('261201ABCD1234'), l('261201ABCD1Z34'), l('261201ABCDI234'), []]), '');
  assert.strictEqual(pedidoShopee([]), '');
  console.log('ok: shopee (pedido lido na etiqueta)');
}

// letra maior na etiqueta da Shopee (17/12/2026): leitura dos blocos, com as travas (dados inventados)
{
  const m = require('../src/endereco/shopee')({});
  const L = (a) => a.map((t) => ({ t }));
  assert.deepStrictEqual(m.lerTopo(L(['ID pedido:', '261201ABCD1234 Contrato: 1234567'])), { pedido: '261201ABCD1234', contrato: '1234567' });
  assert.strictEqual(m.lerTopo(L(['ID pedido:', 'ilegível'])), null);
  const d = m.lerDestinatario(L(['Fulana Teste', 'Rua Exemplo, 10', 'Centro', 'Cidade', 'Estado', '01000-000']), '01000000');
  assert.deepStrictEqual([d.nome, d.endereco, d.bairro, d.cep], ['Fulana Teste', ['Rua Exemplo, 10'], 'Centro', '01000-000']);
  assert.strictEqual(m.lerDestinatario(L(['Fulana Teste', 'Rua Exemplo, 10', 'Centro', 'Cidade', 'Estado', '01000-000']), '09999999'), null, 'CEP lido diferente do código de barras');
  const r = m.lerRemetente(L(['Remetente: LOJA TESTE', 'R Exemplo, 1', 'Cidade', 'Estado 01000000']));
  assert.deepStrictEqual([r.nome, r.linhas, r.cep], ['LOJA TESTE', ['R Exemplo, 1', 'Cidade', 'Estado'], '01000000']);
  const ch = '1'.repeat(44);
  assert.strictEqual(m.lerFiscal(L(['DANFE SIMPLIFICADO - ETIQUETA', '1 - Saída NF: 9 Série: 1', ch]), ch).info, '1 - Saída | NF: 9 | Série: 1');
  assert.strictEqual(m.lerFiscal(L(['DANFE SIMPLIFICADO - ETIQUETA', '1 - Saída NF: 9', ch]), '2'.repeat(44)), null, 'chave diferente');
  console.log('ok: shopee (letra maior: leitura e travas)');
}

// 17/12/2026: Shopee no tamanho original abre espaço para escrever no Recebedor e na Assinatura (imagem inventada)
{
  const { abrirAssinaturaShopee } = require('../src/etiqueta');
  const l = 800, a = 400, bits = new Uint8Array(l * a);
  const faixa = (y0, y1, x0, x1) => { for (let y = y0; y <= y1; y++) bits.fill(1, y * l + x0, y * l + x1); };
  faixa(100, 200, 100, 700); // barras do rastreio
  faixa(210, 225, 20, 120); faixa(226, 227, 130, 780); // "Recebedor:" e a linha
  faixa(236, 250, 20, 120); faixa(251, 252, 130, 380); // "Assinatura:" e a linha
  faixa(262, 265, 0, 800); // linha do DESTINATÁRIO
  const img = { l, a, bits }, cod = { y0: 100, y1: 200 };
  const r = abrirAssinaturaShopee(img, cod, 200);
  assert.strictEqual(r.a, a + 90, 'abre no máximo 90 pontos (~11 mm)');
  const linhaToda = (im, y) => im.bits.subarray(y * im.l, (y + 1) * im.l).every(Boolean);
  assert.ok(linhaToda(r, 262 + 90) && !linhaToda(r, 262), 'DESTINATÁRIO desceu tudo');
  assert.ok(r.bits.subarray(201 * l, 245 * l).every((b) => !b), 'espaço em branco acima do Recebedor');
  assert.strictEqual(abrirAssinaturaShopee(img, cod, 10), null, 'sem sobra: não mexe');
  faixa(240, 240, 400, 410); // terceira coisa no meio: fora do desenho esperado
  bits.fill(0, 236 * l, 253 * l);
  assert.strictEqual(abrirAssinaturaShopee(img, cod, 200), null, 'sem as duas linhas: não mexe');
  console.log('ok: Shopee com espaço para escrever no Recebedor e na Assinatura');
}

// 22/12/2026: recusa (403) para tudo, espera 15/30/60 min e avisa; antes insistia a cada 3 min
(async () => {
  const MIN = 60000;
  const { proximaEspera, faltaEsperar } = ctx.__shopee;
  assert.deepStrictEqual([1, 2, 3, 9].map((n) => proximaEspera(n) / MIN), [15, 30, 60, 60]);
  assert.strictEqual(faltaEsperar({ quando: 1000, ate: 5000 }, { quando: 500 }, 2000), 3000);
  assert.strictEqual(faltaEsperar({ quando: 1000, ate: 5000 }, { quando: 1500 }, 2000), 0, 'religou em Configurações: tenta já');
  // a aba inteira com relógio falso: 60 min recusada
  let t = 1e12, chamadas = 0;
  const horas = [], pend = [], local = { spAuto: { dono: 'app', quando: 1 } }, inicio = t, FIM = t + 60 * MIN;
  let acabou; const fim = new Promise((ok) => { acabou = ok; });
  class Rel extends Date { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return t; } }
  const c = { Date: Rel, setTimeout, console, location: { pathname: '/portal/sale/order', reload() { acabou(); } }, sessionStorage: { getItem: () => null, setItem() {} }, document: { documentElement: { setAttribute() {} } },
    fetch: async () => { chamadas++; horas.push((t - inicio) / MIN); return { ok: false, status: 403 }; },
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: (m, r) => {
      if (m.tipo === 'souAuto') return r({ sou: t < FIM || (acabou(), false) });
      if (m.tipo === 'dormir') { t += m.ms; return r(true); }
      if (m.tipo === 'pendencia') pend.push(m.texto);
      r({});
    } }, storage: { local: { get: async () => ({ ...local }), set: async (o) => { Object.assign(local, o); }, remove: async (k) => { delete local[k]; } } } } };
  c.window = c; c.top = c;
  vm.runInNewContext(codigo, c);
  await fim;
  assert.deepStrictEqual(horas, [0, 15, 45], 'três leituras em uma hora, uma chamada por vez');
  assert.strictEqual(local.spRecusa.n, 3, 'recusas seguidas contadas');
  assert.ok(pend.length === 3 && pend.every((x) => /403/.test(x)), 'avisa a pessoa');
  console.log('ok Shopee: recusada, recua 15/30/60 min e avisa');
})().catch((e) => { console.error(e); process.exit(1); });
