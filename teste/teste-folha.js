// Checklist direto na impressora de folha: nunca na térmica, um PDF de verdade, e o lote continua lá depois
// de imprimir, baixar e reiniciar a ponte. Tudo numa ponte isolada: nada sai em impressora nenhuma.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { subir } = require('./ponte-teste');
const { ordenar, argsLp } = require('../src/folha');

assert.deepEqual(ordenar(['HP_Laser', 'Etiqueta_Termica', '_LABEL_9X20', 'OIA_8370', 'Brother_DCP', ''], 'HP_Laser'), ['Brother_DCP', 'HP_Laser'], 'térmica fora, Brother na frente');
assert(argsLp('B', 'a.pdf').includes('sides=two-sided-long-edge'), 'sempre frente e verso, pelo lado maior');
assert.deepEqual(ordenar(['Etiqueta_Termica'], 'Etiqueta_Termica'), []);

let p; let q;
// falha: mostra o fim dos logs da ponte de teste (03/12: no Mac do GitHub ficou 30 s sem resposta)
const mostrarLogs = () => {
  for (const x of [p, q]) if (x) console.error('---- saída da ponte\n' + x.saidaProcesso().slice(-4000));
  try {
    const d = path.join(p.dados, 'logs');
    for (const f of fs.readdirSync(d).filter((x) => /\.log$/.test(x))) console.error(`---- ${f}\n` + fs.readFileSync(path.join(d, f), 'utf8').split('\n').slice(-30).join('\n'));
  } catch (_) { /* sem logs */ }
};
(async () => {
  p = await subir();
  try {
    const imp = (await p.pedir('GET', '/api/folha/impressoras')).json;
    assert.equal(imp.escolhida, 'Brother_Teste');
    let r = await p.pedir('GET', '/api/separacao/state');
    if (r.status !== 200) { console.log('ok: impressora de folha (sem Python com ReportLab; só as regras)'); process.exit(0); }
    // lote salvo em disco, como a ponte guarda
    const item = { channel: 'Mercado Livre', order: '2000000000000001', package: '', buyer: 'Cliente Teste', code: '48000000001', tracking: '', title: 'Produto', sku: 'S', product_id: 'M', variation: '', quantity: 1, status: 'Etiqueta impressa', ship_text: '', ship_date: '', ship_late: false, source: 'x', id: 'a1', group: 'Mercado Livre:48000000001', final: '00001' };
    await p.parar(true);
    fs.writeFileSync(path.join(p.dados, 'logs', 'separacao-lote.json'), JSON.stringify({ state: { items: [item], files: ['x.xlsx'], warnings: [] }, pendentes: [], canceladas: [] }));
    q = await subir({}, { base: p.base });
    const itens = async () => (await q.pedir('GET', '/api/separacao/state')).json.items.length;
    assert.equal(await itens(), 1, 'o lote volta depois de reiniciar a ponte');
    r = await q.pedir('POST', '/api/folha/separacao', { ids: ['a1'] });
    assert.equal(r.status, 200, r.txt); assert.equal(r.json.situacao, 'impresso');
    assert(r.json.args.includes('sides=two-sided-long-edge'), 'sem escolher, sai frente e verso pelo lado maior');
    const pdfs = q.impressos().filter((f) => f.startsWith('folha-Brother_Teste'));
    assert.equal(pdfs.length, 1);
    assert.equal(fs.readFileSync(path.join(q.saida, pdfs[0])).subarray(0, 5).toString(), '%PDF-');
    assert.equal(await itens(), 1, 'imprimir não tira o lote');
    assert.equal((await q.pedir('POST', '/api/separacao/pdf', { ids: ['a1'] })).status, 200);
    assert.equal(await itens(), 1, 'baixar não tira o lote');
    r = await q.pedir('POST', '/api/folha/separacao', { ids: ['a1'], fila: 'Etiqueta_Termica' });
    assert.equal(r.status, 400, 'nunca manda o checklist para a térmica');
    r = await q.pedir('POST', '/api/folha/separacao', { ids: [] });
    assert(r.status >= 400 && r.json.erro, 'sem seleção: erro claro');
    assert.equal((await q.pedir('POST', '/api/folha/separacao', { ids: ['a1'] }, { origin: 'https://site-qualquer.com' })).status, 403);
    for (const [lados, esperado] of [['curto', 'two-sided-short-edge'], ['frente', 'one-sided'], ['longo', 'two-sided-long-edge'], ['constructor', 'two-sided-long-edge'], [undefined, 'two-sided-long-edge']]) {
      const x = await q.pedir('POST', '/api/folha/separacao', { ids: ['a1'], lados });
      assert(x.json.args.includes(`sides=${esperado}`), `${lados} -> ${esperado}; a escolha de uma impressão não fica para a próxima`);
    }
    await q.pedir('POST', '/api/folha/separacao', { ids: ['a1'], fila: 'HP_Teste' });
    assert.equal((await q.pedir('GET', '/api/folha/impressoras')).json.escolhida, 'HP_Teste', 'lembra a última impressora');
    console.log('ok: checklist direto na impressora de folha; lote sobrevive a imprimir, baixar e reiniciar');
  } catch (e) { mostrarLogs(); throw e; } finally { await (q || p).parar(); }
  process.exit(0);
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
