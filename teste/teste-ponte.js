// Ponte (servidor + fila) numa pasta temporária, sem impressora: rotas, acesso, trava de envio
// repetido, imprimir uma, reimprimir uma e reimprimir várias em sequência.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { subir, RAIZ } = require('./ponte-teste');

const ML = fs.readFileSync(path.join(RAIZ, 'exemplos', 'mercado-livre-exemplo.txt'), 'utf8');
const SHOPEE = fs.readFileSync(path.join(RAIZ, 'exemplos', 'shopee-exemplo.txt'), 'utf8');
const EXT = 'chrome-extension://gnlbmakkaeblkpldbimblkgjoldhnjkl';

(async () => {
  const p = await subir();
  try {
    // ---------- rotas e acesso ----------
    assert.equal((await p.pedir('GET', '/saude')).txt, 'ok');
    const est = await p.estado();
    assert(est && est.config && Array.isArray(est.pedidos), '/api/estado responde');
    assert.equal((await p.pedir('GET', '/painel')).status, 200);
    assert.equal((await p.pedir('GET', '/api/estado', undefined, { origin: 'https://site-qualquer.com' })).status, 403, 'site de fora não lê o painel');
    assert.equal((await p.pedir('GET', '/api/estado', undefined, { origin: EXT })).status, 403, 'extensão não lê o painel inteiro');
    assert.equal((await p.pedir('GET', '/api/tiktok/impressos', undefined, { origin: EXT })).status, 200, 'extensão confere os impressos');
    // acesso da extensão a 127.0.0.1 retido no Chrome (02/12): o background precisa de CORS
    let cr = await p.pedir('OPTIONS', '/api/tiktok/arquivos', undefined, { origin: EXT, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' });
    assert.equal(cr.status, 204, 'preflight da extensão aceito');
    assert.equal(cr.cab['access-control-allow-origin'], EXT);
    assert.match(cr.cab['access-control-allow-headers'] || '', /Content-Type/i);
    cr = await p.pedir('GET', '/api/tiktok/impressos', undefined, { origin: EXT });
    assert.equal(cr.cab['access-control-allow-origin'], EXT, 'impressos com CORS para a extensão');
    cr = await p.pedir('OPTIONS', '/api/estado', undefined, { origin: EXT, 'access-control-request-method': 'GET' });
    assert.notEqual(cr.cab['access-control-allow-origin'], EXT, 'CORS só nas rotas da extensão');
    cr = await p.pedir('OPTIONS', '/api/tiktok/arquivos', undefined, { origin: 'https://site-qualquer.com', 'access-control-request-method': 'POST' });
    assert.notEqual(cr.cab['access-control-allow-origin'], 'https://site-qualquer.com', 'site de fora sem CORS');
    // endereço: CEP inválido não entra; válido entra
    let r = await p.pedir('POST', '/api/tiktok/enderecos', { lista: [{ rastreio: '3320100000009', rua: 'Rua X', cidade: 'Y', cep: '123' }] }, { origin: EXT });
    assert.equal(r.json.recebidos, 0);
    r = await p.pedir('POST', '/api/tiktok/enderecos', { lista: [{ rastreio: '3320100000009', nome: 'FULANO', rua: 'Rua X', numero: '1', cidade: 'Y', uf: 'SP', cep: '01310100' }] }, { origin: EXT });
    assert.equal(r.json.recebidos, 1);

    // ---------- Mercado Livre pelo botão do site (imitação do Zebra Browser Print) ----------
    assert.equal((await p.pedir('GET', '/default', undefined, { origin: 'https://www.mercadolivre.com.br' })).status, 200);
    r = await p.pedir('POST', '/write', JSON.stringify({ device: {}, data: ML }), { origin: 'https://www.mercadolivre.com.br', 'content-type': 'text/plain' });
    assert.equal(r.status, 200);
    const itens = await p.esperar(async () => { const e = await p.estado(); return e.pedidos.filter((x) => x.tipo !== 'erro').length ? e.pedidos : null; });
    assert(itens, 'etiqueta do ML entrou na lista');
    const qtdMl = itens.length;
    assert(itens.every((x) => x.estado === 'aguardando'), 'modo conferir: não imprime sozinho');
    assert.equal(p.impressos().length, 0);

    // o mesmo arquivo de novo em menos de 3 min (clique duplo, API + Downloads): ignorado
    await p.pedir('POST', '/write', JSON.stringify({ device: {}, data: ML }), { origin: 'https://www.mercadolivre.com.br', 'content-type': 'text/plain' });
    await p.esperar(async () => /ignorad|já veio/.test(await p.log()), 10000);
    assert.equal((await p.estado()).pedidos.length, qtdMl, 'repetido não duplica a etiqueta');

    // ---------- imprimir uma e reimprimir a mesma ----------
    const um = itens[itens.length - 1].jid;
    r = await p.pedir('POST', `/api/pedido/${um}/imprimir`);
    assert.equal(r.status, 200, r.txt);
    assert.equal(p.impressos().length, 1);
    r = await p.pedir('POST', `/api/pedido/${um}/imprimir`);
    assert.equal(r.status, 200, 'reimprimir não é barrado pela trava de repetido');
    assert.equal(p.impressos().length, 2);
    const item = (await p.estado()).pedidos.find((x) => x.jid === um);
    assert.equal(item.impressoes, 2);
    assert.equal(item.estado, 'impresso');

    // ---------- conferência do papel: suspeita quando a conexão cai e pergunta à pessoa ----------
    const ble = (conectada, x = {}) => p.pedir('POST', '/api/ble/estado', { conectada, nome: 'X', jaRespondeu: false, respondeAgora: false, ...x });
    const ver = async () => (await p.estado()).pedidos.find((x) => x.jid === um);
    assert(!(await ver()).suspeita && !(await ver()).conferido);
    await ble(true); await ble(false);
    assert(/conexão/.test((await ver()).suspeita), 'queda logo depois do envio vira suspeita');
    assert((await p.pedir('GET', '/api/pendencias')).txt.includes('confira o papel'), 'a suspeita aparece no ícone da extensão');
    assert.deepEqual((await p.pedir('POST', '/api/conferir-papel', { ok: [um] })).json, { ok: 1, falhou: 0 });
    assert((await ver()).conferido && !(await ver()).suspeita);
    await ble(true); await ble(false);
    assert(!(await ver()).suspeita, 'a já confirmada não volta a ser suspeita');
    const saidas = p.impressos().length;
    assert.deepEqual((await p.pedir('POST', '/api/conferir-papel', { falhou: [um, 'nao-existe'] })).json, { ok: 0, falhou: 1 });
    assert.equal((await ver()).estado, 'erro');
    await p.pedir('POST', '/api/config', { imprimir: 'direto' });
    await new Promise((ok) => setTimeout(ok, 6000));
    assert.equal(p.impressos().length, saidas, 'nunca reimprime sozinha o que saiu com erro: espera a pessoa mandar');
    await p.pedir('POST', '/api/config', { imprimir: 'conferir' });
    assert.equal((await p.pedir('POST', `/api/pedido/${um}/imprimir`)).status, 200);
    assert.equal((await ver()).conferido, false, 'reimpressa: pergunta de novo');
    await ble(true, { respondeAgora: true, jaRespondeu: true, estado: 4 });
    assert(/sem papel/.test((await ver()).suspeita), 'aviso da própria impressora vira suspeita');
    assert.equal((await p.pedir('POST', '/api/conferir-papel', {}, { origin: 'https://site-qualquer.com' })).status, 403);

    // ---------- reimprimir várias em sequência (painel: "Imprimir as N em sequência") ----------
    r = await p.pedir('POST', '/api/zpl', SHOPEE, { 'content-type': 'text/plain' });
    assert.equal(r.status, 200, r.txt);
    const todos = await p.esperar(async () => { const e = await p.estado(); return e.pedidos.length > qtdMl ? e.pedidos : null; });
    const ordem = todos.filter((x) => x.tipo !== 'erro').slice().reverse().map((x) => x.jid); // mais antigo primeiro, como o painel
    const antes = p.impressos().length;
    for (const jid of ordem) { r = await p.pedir('POST', `/api/pedido/${jid}/imprimir`); assert.equal(r.status, 200, r.txt); }
    const novos = p.impressos().slice(antes);
    assert.equal(novos.length, ordem.length, 'cada selecionada sai uma vez');
    assert.deepEqual(novos.map((n) => n.split('-').slice(1, 3).join('-')), ordem, 'saem na ordem do mais antigo');
    for (const n of novos) assert(fs.statSync(path.join(p.saida, n)).size > 1000, 'bytes de etiqueta de verdade (TSPL)');

    // item que não existe (ponte reiniciada): erro claro, não trava
    r = await p.pedir('POST', '/api/pedido/20000101000000-999/imprimir');
    assert.notEqual(r.status, 200);
    assert(/não encontrad/.test(r.txt));

    console.log(`ok: ponte isolada (rotas, acesso, ML pelo site, repetido ignorado, imprimir 1, reimprimir 1 e ${ordem.length} em sequência)`);
  } finally { p.parar(); }
  process.exit(0);
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
