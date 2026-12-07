// Pausa da impressão automática por canal (07/12/2026): com o canal pausado a etiqueta chega e fica
// esperando na fila (nada sai na impressora); os outros canais seguem; retomar não imprime as que
// esperaram (só o botão "Imprimir as N"); a pausa fica gravada no config.json.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { subir, RAIZ } = require('./ponte-teste');

const ML = fs.readFileSync(path.join(RAIZ, 'exemplos', 'mercado-livre-exemplo.txt'), 'utf8');
const TURBO = fs.readFileSync(path.join(RAIZ, 'exemplos', 'mercado-livre-turbo.txt'), 'utf8');
const escrever = (p, zpl, origin) => p.pedir('POST', '/write', JSON.stringify({ device: {}, data: zpl }), { origin, 'content-type': 'text/plain' });

(async () => {
  // classificação do canal (puro, sem ponte)
  const { canalDe } = require('../src/impressora');
  assert.strictEqual(canalDe('TikTok', { tipo: 'TikTok Shop' }), 'tiktok');
  assert.strictEqual(canalDe('Downloads', { id: 'TikTok NF 123' }), 'tiktok');
  assert.strictEqual(canalDe('https://seller.shopee.com.br', {}), 'shopee');
  assert.strictEqual(canalDe('Downloads', { tipo: 'envio + DACE (Shopee)' }), 'shopee');
  assert.strictEqual(canalDe('ML loja1', { id: '44120000000' }), 'mercadoLivre');
  assert.strictEqual(canalDe('https://www.mercadolivre.com.br', {}), 'mercadoLivre');
  console.log('ok canal de cada etiqueta: TikTok, Shopee e Mercado Livre');

  const p = await subir({ imprimir: 'direto', pausa: { tiktok: true } });
  try {
    let r = await p.pedir('GET', '/api/impressao');
    assert.deepStrictEqual(r.json.pausa, { mercadoLivre: false, tiktok: true, shopee: false });

    // TikTok pausado não segura o Mercado Livre: sai sozinho
    await escrever(p, TURBO, 'https://www.mercadolivre.com.br');
    assert.ok(await p.esperar(async () => p.impressos().length > 0, 30000), 'ML (não pausado) saiu na impressora');
    await new Promise((ok) => setTimeout(ok, 1000));
    const saiuAntes = p.impressos().length;

    // ML pausado: chega, fica esperando, nada na impressora
    await p.pedir('POST', '/api/impressao', { pausa: { mercadoLivre: true } });
    await escrever(p, ML.split('40000000001').join('40000000002'), 'https://www.mercadolivre.com.br');
    const ml = await p.esperar(async () => { const e = await p.estado(); const l = e.pedidos.filter((x) => x.canal === 'mercadoLivre' && x.estado === 'aguardando'); return l.length ? l : null; });
    if (!ml) console.error(await p.log());
    assert.ok(ml, 'ML pausado fica aguardando');
    await new Promise((ok) => setTimeout(ok, 1500));
    assert.strictEqual(p.impressos().length, saiuAntes, 'nada novo saiu na impressora');
    assert.ok(/pausado \(mercadoLivre\)/.test(await p.log()), 'o log diz que foi pausado');
    r = await p.pedir('GET', '/api/impressao');
    assert.strictEqual(r.json.esperando.mercadoLivre, ml.length);
    const saiuShopee = saiuAntes;
    console.log('ok canal pausado espera na fila; canal não pausado imprime sozinho');

    // retomar o ML: as que esperaram continuam na fila
    r = await p.pedir('POST', '/api/impressao', { pausa: { mercadoLivre: false } });
    assert.strictEqual(r.json.pausa.mercadoLivre, false);
    await new Promise((ok) => setTimeout(ok, 6500)); // passa uma volta da nova tentativa automática (5 s)
    assert.strictEqual(p.impressos().length, saiuShopee, 'retomar não imprime as que esperaram');
    assert.strictEqual((await p.pedir('GET', '/api/impressao')).json.esperando.mercadoLivre, ml.length);

    // "Imprimir as N": só as do canal
    assert.strictEqual((await p.pedir('POST', '/api/impressao/imprimir-esperando', { canal: 'nada' })).status, 400);
    r = await p.pedir('POST', '/api/impressao/imprimir-esperando', { canal: 'mercadoLivre' });
    assert.strictEqual(r.json.impressas, ml.length);
    assert.strictEqual(r.json.esperando.mercadoLivre, 0);
    assert.ok(p.impressos().length > saiuShopee);
    console.log('ok retomar não imprime as que esperaram; "Imprimir as N" imprime só as do canal');

    // pausa gravada no config.json; valor estranho é ignorado
    await p.pedir('POST', '/api/impressao', { pausa: { tiktok: true, shopee: 'sim', outro: true } });
    const cfg = JSON.parse(fs.readFileSync(path.join(p.dados, 'config.json'), 'utf8'));
    assert.deepStrictEqual(cfg.pausa, { mercadoLivre: false, tiktok: true, shopee: false });
    console.log('ok pausa gravada no config.json, só os 3 canais e só sim/não');
  } catch (e) { console.error(p.saidaProcesso().slice(-1500)); throw e; } finally { await p.parar(); }
})().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); }); // impressora.js deixa timers ligados
