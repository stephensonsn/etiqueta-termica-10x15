// Vigia leve (05/12/2026): entre as rodadas a automação não recarrega Pedidos a cada minuto (~250
// arquivos por recarga; com Wi-Fi instável o TikTok dava "falha ao carregar"). Consulta só a lista
// "Para enviar" pela API e volta a recarregar quando algo muda, uma etiqueta não saiu, a cada 15 min
// ou depois de 3 falhas seguidas da API.
'use strict';
const assert = require('assert');
const { criar } = require('./ambiente-extensao');

const pedido = (id, status = 101, acoes = [100, 110, 120]) => ({
  main_order_id: id,
  order_status_module: [{ order_line_id: id + '1', main_order_status: status }],
  action_module: { main_order_id: id, action_list: acoes },
  print_label_module: [{ label_status: 50 }],
});
const lista = (pedidos) => ({ code: 0, data: { total_count: pedidos.length, main_orders: pedidos } });

(async () => {
  // 0) a impressão digital usa a lista "Para enviar" e ignora a ordem das ações (o TikTok embaralha)
  let a = criar();
  a.respostaFetch = async () => lista([pedido('1', 101, [100, 120, 110])]);
  const d1 = await a.f.digitalDaLista();
  assert.equal(a.chamadas.fetch[0].url.split('?')[0], '/api/fulfillment/order/list');
  assert.deepEqual(a.chamadas.fetch[0].corpo.search_condition.condition_list.search_tab.value, ['101']);
  a.respostaFetch = async () => lista([pedido('1', 101, [120, 110, 100])]);
  assert.equal(await a.f.digitalDaLista(), d1, 'ordem das ações não pode contar como mudança');
  a.respostaFetch = async () => ({ code: 1 });
  assert.equal(await a.f.digitalDaLista(), null);

  // 1) lista igual por 10 min: não recarrega; só sai no teto de 15 min
  a = criar();
  a.respostaFetch = async () => lista([pedido('1')]);
  let base = await a.f.digitalDaLista();
  assert.equal(await a.f.vigiar(base, a.agora(), () => true), 'teto');
  assert(a.decorrido() >= a.f.VIGIA_TETO, 'tem que ficar parado até o teto');
  const consultas = a.chamadas.fetch.filter((c) => c.url.includes('order/list')).length;
  const minutos = a.f.VIGIA_TETO / 60000;
  assert(consultas >= minutos - 1 && consultas <= minutos + 1, `1 consulta por minuto (foram ${consultas})`);

  // 2) pedido novo no 3º minuto: recarrega
  a = criar();
  a.respostaFetch = async () => lista(a.decorrido() < 3 * 60e3 ? [pedido('1')] : [pedido('1'), pedido('2')]);
  base = await a.f.digitalDaLista();
  assert.equal(await a.f.vigiar(base, a.agora(), () => true), 'mudou');
  assert(a.decorrido() < 5 * 60e3);

  // 3) status mudou (NF-e emitida à mão libera "criar etiqueta"): recarrega
  a = criar();
  a.respostaFetch = async () => lista([pedido('1', 101, a.decorrido() < 2 * 60e3 ? [100] : [100, 900])]);
  base = await a.f.digitalDaLista();
  assert.equal(await a.f.vigiar(base, a.agora(), () => true), 'mudou');

  // 4) API falha 3 vezes seguidas: volta a recarregar; uma falha isolada não
  a = criar();
  let n = 0;
  a.respostaFetch = async () => { n++; return n === 2 ? { code: 1 } : n >= 4 ? { code: 1 } : lista([pedido('1')]); };
  base = await a.f.digitalDaLista();
  assert.equal(await a.f.vigiar(base, a.agora(), () => true), 'falhou');
  assert(n >= 6, 'falha isolada zera a conta');

  // 5) desligada: para sem consultar
  a = criar();
  a.respostaFetch = async () => lista([pedido('1')]);
  assert.equal(await a.f.vigiar('x', a.agora(), () => false), 'desligada');
  assert.equal(a.chamadas.fetch.length, 0);

  // 6) etiqueta que não saiu na térmica: volta a recarregar para reimprimir
  a = criar();
  a.f.aConferir(['999']);
  a.respostaMensagem = (m) => (m.tipo === 'impressos' ? { ok: true, rastreios: [] } : null);
  a.respostaFetch = async (url) => (url.includes('order/get') ? { code: 0, data: { main_order: [{ main_order_id: '999', delivery_module: [{ tracking_no: 'BR1' }] }] } } : lista([pedido('1')]));
  base = await a.f.digitalDaLista();
  assert.equal(await a.f.vigiar(base, a.agora(), () => true), 'reimprimir');

  console.log('OK vigia leve: 7 casos (digital estável, parado até o teto, pedido novo, status, falhas, desligada, reimpressão)');
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
