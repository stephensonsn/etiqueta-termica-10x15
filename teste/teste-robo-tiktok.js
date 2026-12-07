// Robô do TikTok sem aba (06/12/2026, extensao-chrome/robo-tiktok.js): NF-e e impressão pela API,
// sem aba aberta. Ambiente falso: fetch do TikTok e da ponte, relógio virtual e chrome.storage em memória.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ctx = { console, setTimeout, Promise, Date, JSON };
ctx.self = ctx;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extensao-chrome/robo-tiktok.js'), 'utf8'), ctx);
const { criarRobo, roboAtivo } = ctx.RoboTikTok;

const H = 60 * 1000;
// pedido como o order/get devolve
const pedido = ({ id, nfe = 10, rastreio = '', etiquetaHa = null, agora }) => ({
  main_order_id: id,
  fulfill_unit_id_mapper: [{ fulfill_unit_id: 'U' + id }],
  delivery_module: [{ fulfill_unit_id: 'U' + id, tracking_no: rastreio, invoices: nfe === 10 ? [] : [{ invoice_status_v2: nfe }] }],
  fulfillment_module: [{ rts_time: etiquetaHa === null ? '' : String(agora - etiquetaHa) }],
  order_status_module: [{ main_order_status: 101 }],
  buyer_info_module: { cpf_name: 'Fulana', shipping_address: { items: [{ key: 'street_name', value: 'Rua A' }] } },
});

function ambiente(cenario) {
  let agora = 1_800_000_000_000;
  const armazem = {};
  const chamadas = [];
  const ponte = { impressos: new Set(cenario.impressos || []), naFila: new Set(cenario.naFila || []), arquivos: [], log: [] };
  const amb = {
    agora: () => agora,
    esperar: async (ms) => { agora += ms; },
    ler: async (k) => (armazem[k] ? JSON.parse(JSON.stringify(armazem[k])) : undefined),
    gravar: async (o) => { Object.assign(armazem, JSON.parse(JSON.stringify(o))); },
    fetch: async (url, op = {}) => {
      const corpo = op.body ? JSON.parse(op.body) : null;
      chamadas.push({ url, corpo });
      const resp = (j, status = 200) => ({ ok: status < 400, status, json: async () => j, text: async () => (typeof j === 'string' ? j : JSON.stringify(j)) });
      if (url.startsWith('http://127.0.0.1:9100/api/tiktok/impressos')) return resp({ rastreios: [...ponte.impressos], naFila: [...ponte.naFila] });
      if (url.startsWith('http://127.0.0.1:9100/api/tiktok/arquivos')) { ponte.arquivos.push(corpo.arquivos); return resp({ etiquetas: 1 }); }
      if (url.startsWith('http://127.0.0.1:9100/api/tiktok/robo-log')) { ponte.log.push(...corpo.linhas); return resp({ ok: true }); }
      if (url.startsWith('http://127.0.0.1:9100/')) return resp({});
      if (url.includes('/easesafe/')) return resp('^XA^FO0,0^GFA,1,1,1,00^XZ');
      return cenario.tiktok(url, corpo, agora, resp);
    },
  };
  return { amb, armazem, chamadas, ponte, robo: criarRobo(amb), get agora() { return agora; }, passar: (ms) => { agora += ms; } };
}
// TikTok falso: lista + detalhes a partir de uma função dos pedidos; NF-e e documentos respondem ok
function tiktok(pedidosEm, extra = {}) {
  return (url, corpo, agora, resp) => {
    const lista = pedidosEm(agora);
    if (url.includes('/order/list')) return resp({ code: 0, data: { total_count: lista.length, main_orders: lista } });
    if (url.includes('/order/get')) return resp({ code: 0, data: { main_order: lista.filter((o) => corpo.main_order_id.includes(o.main_order_id)) } });
    if (url.includes('/invoice/create_by_platform')) return resp(extra.nfe ? extra.nfe(corpo) : { code: 0, data: { platform_invoice_list: [] } });
    if (url.includes('/shipping_doc/generate')) return resp({ code: 0, data: { doc_url: 'https://seller-br.tiktok.com/easesafe/x', file_prefix: `12-06_10-00-00_${corpo.file_prefix}.txt` } });
    return resp({ code: 0, data: {} });
  };
}

(async () => {
  // 1) pedido sem NF-e: emite pela API, com a unidade de envio certa
  let a = ambiente({ tiktok: tiktok((ag) => [pedido({ id: '1', agora: ag })]) });
  await a.robo.rodada();
  const nfe = a.chamadas.find((c) => c.url.includes('create_by_platform'));
  assert(nfe, 'tem que pedir a NF-e');
  assert.deepEqual(nfe.corpo.platform_invoice_list, [{ fulfill_unit_id: 'U1', order_ids: ['1'] }]);
  assert.equal(a.armazem.ttRobo.saude, 'ok');
  assert(a.ponte.log.some((l) => /NF-e pedida: pedido …1/.test(l)), 'log com data e hora na ponte');
  assert(/^\d{4}-\d{2}-\d{2}T/.test(a.ponte.log[0]), 'linha do log começa com data e hora');

  // 2) erro de cadastro trava; só tenta de novo depois de 5 min
  a = ambiente({ tiktok: tiktok((ag) => [pedido({ id: '2', agora: ag })], { nfe: () => ({ code: 0, data: { platform_invoice_list: [{ order_ids: ['2'], fail_reason: { reason_code: 33009007, reason_message: 'faltam informações fiscais' } }] } }) }) });
  await a.robo.rodada();
  assert(a.armazem.ttRobo.travados['2'], 'pedido travado por cadastro');
  a.passar(H); a.chamadas.length = 0;
  await a.robo.rodada();
  assert(!a.chamadas.some((c) => c.url.includes('create_by_platform')), 'não repete antes de 5 min');
  a.passar(5 * H); a.chamadas.length = 0;
  await a.robo.rodada();
  assert(a.chamadas.some((c) => c.url.includes('create_by_platform')), 'repete depois de 5 min');

  // 3) etiqueta criada há 4 min que não saiu na térmica: gera NF-e + etiqueta em ZPL e manda à ponte
  a = ambiente({ tiktok: tiktok((ag) => [pedido({ id: '3', nfe: 11, rastreio: 'BR3', etiquetaHa: 4 * H, agora: ag })]) });
  await a.robo.rodada();
  assert.equal(a.ponte.arquivos.length, 1, 'uma impressão');
  assert.deepEqual(a.ponte.arquivos[0].map((x) => x.nome), ['12-06_10-00-00_NF-e.txt', '12-06_10-00-00_Shipping label.txt']);
  const docs = a.chamadas.filter((c) => c.url.includes('shipping_doc/generate')).map((c) => c.corpo);
  assert.deepEqual(docs.map((d) => d.content_type_list[0]), [5, 1]);
  assert(docs.every((d) => d.print_option.tmpl === 3 && d.fulfill_unit_id_list[0] === 'U3'), 'ZPL da unidade certa');
  assert(!a.chamadas.some((c) => c.url.includes('create_by_platform')), 'NF-e emitida não emite de novo');

  // 4) já saiu na térmica, ou acabou de ser criada (a aba imprime), ou é antiga (fora dos 2 dias): não imprime
  for (const [impressos, ha] of [[['BR4'], 10 * H], [[], 1 * H], [[], 3 * 864e5]]) {
    a = ambiente({ impressos, tiktok: tiktok((ag) => [pedido({ id: '4', nfe: 11, rastreio: 'BR4', etiquetaHa: ha, agora: ag })]) });
    await a.robo.rodada({ forcar: true });
    assert.equal(a.ponte.arquivos.length, 0, `não imprime (impressos=${impressos}, idade=${ha})`);
  }

  // 5) a ponte nunca confirma: no máximo 3 tentativas, depois avisa para imprimir à mão
  a = ambiente({ tiktok: tiktok((ag) => [pedido({ id: '5', nfe: 11, rastreio: 'BR5', etiquetaHa: 5 * H, agora: ag })]) });
  for (let i = 0; i < 6; i++) { await a.robo.rodada(); a.passar(H); }
  assert.equal(a.ponte.arquivos.length, 3, 'três tentativas');
  assert(a.ponte.log.some((l) => /não saiu depois de 3 tentativas\. Imprima à mão/.test(l)));

  // 6) impressão à mão pedida pelo painel: imprime mesmo antiga, uma vez
  a = ambiente({ impressos: [], tiktok: tiktok((ag) => [pedido({ id: '6', nfe: 11, rastreio: 'BR6', etiquetaHa: 4 * 864e5, agora: ag })]) });
  await a.robo.rodada({ imprimir: ['BR6'], forcar: true });
  assert.equal(a.ponte.arquivos.length, 1);
  await a.robo.rodada({ forcar: true });
  assert.equal(a.ponte.arquivos.length, 1, 'antiga sem pedido à mão não imprime de novo');
  // o mesmo pedido à mão chegando de novo (ponte que não apagou) não imprime outra vez dentro de 1 h
  for (let i = 0; i < 5; i++) { a.passar(H); await a.robo.rodada({ imprimir: ['BR6'], forcar: true }); }
  assert.equal(a.ponte.arquivos.length, 1, 'pedido à mão repetido imprime uma vez só');

  // 7) lista igual e nada pendente: só 1 chamada (a lista), sem detalhes
  a = ambiente({ impressos: ['BR7'], tiktok: tiktok((ag) => [pedido({ id: '7', nfe: 11, rastreio: 'BR7', etiquetaHa: 10 * H, agora: ag })]) });
  await a.robo.rodada(); a.passar(H); a.chamadas.length = 0;
  assert.equal(await a.robo.rodada(), 'igual');
  assert.deepEqual(a.chamadas.filter((c) => c.url.includes('tiktok.com')).map((c) => c.url.split('?')[0].split('/api/')[1]), ['fulfillment/order/list']);

  // 8) rede falha: tenta 3 vezes com espera crescente; 3 rodadas falhando passam o serviço para a aba
  a = ambiente({ tiktok: () => { throw new Error('rede caiu'); } });
  const antes = a.agora;
  await a.robo.rodada().catch(() => {});
  assert.equal(a.agora - antes, 6000, 'espera 2 s + 4 s entre as 3 tentativas');
  assert.notEqual(a.armazem.ttRobo.saude, 'falhou', 'uma falha ainda não passa para a aba');
  await a.robo.rodada().catch(() => {}); await a.robo.rodada().catch(() => {});
  assert.equal(a.armazem.ttRobo.saude, 'falhou');
  assert(!roboAtivo(a.armazem.ttRobo, a.agora), 'aba assume');

  // 9) login caiu (resposta que não é JSON): passa para a aba na hora
  a = ambiente({ tiktok: () => ({ ok: true, status: 200, json: async () => { throw new Error('html'); } }) });
  await a.robo.rodada().catch(() => {});
  assert.equal(a.armazem.ttRobo.saude, 'falhou');
  assert(/login/i.test(a.armazem.ttRobo.motivo));

  // 10) em dia: a aba cede; parado há mais de 3 min: a aba volta
  assert(roboAtivo({ saude: 'ok', em: 1000 }, 1000 + 2 * H));
  assert(!roboAtivo({ saude: 'ok', em: 1000 }, 1000 + 4 * H));

  // 11) térmica fora e a etiqueta já está na fila da ponte: o robô não manda de novo (06/12: NF 73 em dobro)
  a = ambiente({ naFila: ['BR11'], tiktok: tiktok((ag) => [pedido({ id: '11', nfe: 11, rastreio: 'BR11', etiquetaHa: 5 * H, agora: ag })]) });
  for (let i = 0; i < 5; i++) { await a.robo.rodada({ forcar: true }); a.passar(H); }
  assert.equal(a.ponte.arquivos.length, 0, 'na fila da ponte: não reenvia');
  assert(!a.ponte.log.some((l) => /Imprima à mão/.test(l)), 'esperar a térmica não vira "imprima à mão"');

  // 12) cancelado ou com cancelamento pedido (07/12: pedido 587537506388116693): não imprime, nem à mão
  const cancelado = (o, tempo) => ({ ...o, reverse_module: [{ reverse_order_id: 'R1', reverse_status: 100, reverse_reason: 'O item não foi enviado a tempo', cancelled_time: tempo }] });
  for (const [tempo, texto] of [[1796576361, /cancelado \(O item não foi enviado a tempo\)/], [0, /cancelamento pedido pelo cliente/]]) {
    a = ambiente({ tiktok: tiktok((ag) => [cancelado(pedido({ id: '12', nfe: 11, rastreio: 'BR12', etiquetaHa: 5 * H, agora: ag }), tempo)]) });
    await a.robo.rodada({ imprimir: ['BR12'], forcar: true });
    a.passar(H); await a.robo.rodada({ forcar: true });
    assert.equal(a.ponte.arquivos.length, 0, 'cancelado não sai na térmica');
    assert.equal(a.ponte.log.filter((l) => texto.test(l)).length, 1, 'avisa uma vez só');
  }
  // 13) prazo de despacho vencido: imprime, mas avisa que o cliente pode cancelar
  a = ambiente({ tiktok: tiktok((ag) => [{ ...pedido({ id: '13', nfe: 11, rastreio: 'BR13', etiquetaHa: 5 * H, agora: ag }), trade_order_module: { latest_tts_time: Math.floor((ag - 864e5) / 1000) } }]) });
  await a.robo.rodada();
  assert.equal(a.ponte.arquivos.length, 1);
  assert(a.ponte.log.some((l) => /passou do prazo de despacho/.test(l)));
  // 14) impresso e cancelado depois: some da lista, o robô confere o pedido e avisa a ponte (uma vez)
  let fase = 1;
  const base14 = (ag) => pedido({ id: '14', nfe: 11, rastreio: 'BR14', etiquetaHa: 10 * H, agora: ag });
  a = ambiente({ impressos: ['BR14'], tiktok: (url, corpo, ag, resp) => {
    if (url.includes('/order/list')) return resp({ code: 0, data: { total_count: fase, main_orders: fase === 1 ? [base14(ag)] : [] } });
    if (url.includes('/order/get')) return resp({ code: 0, data: { main_order: corpo.main_order_id.includes('14') ? [cancelado(base14(ag), 1796576361)] : [] } });
    return resp({ code: 0, data: {} });
  } });
  await a.robo.rodada();
  fase = 0; a.passar(H); await a.robo.rodada();
  a.passar(H); await a.robo.rodada({ forcar: true });
  const avisos = a.chamadas.filter((c) => c.url.startsWith('http://127.0.0.1:9100/api/cancelados'));
  assert.equal(avisos.length, 1, 'avisa a ponte uma vez');
  assert.deepEqual(avisos[0].corpo.cancelados.map((c) => [c.rastreio, c.pedido, c.canal]), [['BR14', '14', 'TikTok']]);
  assert(a.ponte.log.some((l) => /CANCELADO depois de impresso: pedido …14 \(BR14\)/.test(l)));

  console.log('OK robô TikTok sem aba: 14 casos (NF-e, cadastro, imprime, não duplica, 3 tentativas, à mão, leve, rede, login, reserva, fila da ponte, cancelado, prazo, cancelado depois de impresso)');
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
