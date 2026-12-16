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
// 16/12/2026: produtos lidos na lista de vendas (dados inventados) ficam guardados por envio
v.ligar([{ code: '44', order: '2005', produtos: [{ titulo: 'Squishy Teste', variacao: 'Cor: Azul', sku: 'SKU-TESTE-1', qtd: 2, anuncio: 'MLB1234567' }] }]);
v.iniciar(dir);
assert.deepStrictEqual(v.doEnvio({ id: '44' }).produtos, [{ titulo: 'Squishy Teste', variacao: 'Cor: Azul', sku: 'SKU-TESTE-1', qtd: 2, anuncio: 'MLB1234567' }]);
assert.strictEqual(v.doEnvio({ id: '43' }).produtos, undefined, 'envio sem produtos não inventa');
// medidas do anúncio: chave por SKU e por anúncio + variação, no formato da Separação
const ml = require('../src/ml');
const atr = (id, n, u) => ({ id, value_struct: { number: n, unit: u } });
const pacote = [atr('SELLER_PACKAGE_LENGTH', 20, 'cm'), atr('SELLER_PACKAGE_WIDTH', 15, 'cm'), atr('SELLER_PACKAGE_HEIGHT', 10, 'cm'), atr('SELLER_PACKAGE_WEIGHT', 200, 'g')];
const md = ml.medidasDoAnuncio({ id: 'MLB1234567', title: 'Squishy Teste', attributes: pacote, variations: [
  { attribute_combinations: [{ name: 'Cor', value_name: 'Azul Céu' }, { name: 'Personagem', value_name: 'Urso' }], attributes: [{ id: 'SELLER_SKU', value_name: 'sku-teste-1' }] }] });
assert.deepStrictEqual(md.map((m) => m.chave).sort(), ['anuncio:MLB1234567|cor : azul ceu | personagem : urso', 'sku:SKU-TESTE-1']);
assert.deepStrictEqual(md[0].medidas, [20, 15, 10]);
assert.strictEqual(md[0].peso, 0.2);
assert.deepStrictEqual(ml.medidasDoAnuncio({ id: 'MLB7654321', attributes: pacote }).map((m) => m.chave), ['anuncio:MLB7654321|'], 'anúncio sem variação');
assert.deepStrictEqual(ml.medidasDoAnuncio({ id: 'MLB1', attributes: [] }), [], 'sem medida: nada');
fs.rmSync(dir, { recursive: true });
console.log('vendas: pedido de cada envio ok');
