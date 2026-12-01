'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const v = require('../src/vendas');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendas-'));
fs.mkdirSync(path.join(dir, 'logs'));
fs.writeFileSync(path.join(dir, 'logs', 'separacao-lote.json'), JSON.stringify({ state: { items: [{ code: '41', order: '2001' }] }, pendentes: [{ code: '42', order: '2002' }] }));
v.iniciar(dir);
assert.deepStrictEqual(v.doEnvio({ id: '42' }).vendas, ['2002']); // aproveita o lote já guardado
v.ligar([{ code: 43, order: 2003, package: 2999 }, { code: '43', order: '2004', tracking: 'MEL43' }, { code: '43', order: '2003' }, { code: '', order: '9' }]);
assert.deepStrictEqual(v.doEnvio({ id: '43' }), { vendas: ['2003', '2004'], chaves: ['2999', 'MEL43'] });
v.iniciar(dir); // sobrevive a reiniciar
assert.deepStrictEqual(v.doEnvio({ id: 'TikTok NF 1', rastreio: '43' }).vendas, ['2003', '2004']);
assert.deepStrictEqual(v.doEnvio({ id: '99' }), {});
fs.rmSync(dir, { recursive: true });
console.log('vendas: pedido de cada envio ok');
