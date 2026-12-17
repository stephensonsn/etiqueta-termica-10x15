// Imprimir em outro computador da casa (17/12/2026): o "Mac" recebe pela bancada na rede só com o recurso
// ligado e usuário marcado "pode imprimir aqui"; o "notebook" pareia (a senha não fica), manda com chave
// única (repetir não duplica), e fora do ar a etiqueta fica com o motivo. Também: PDF 10x15 da fila e
// reenvio sozinho só das etiquetas do mesmo dia. Tudo em 127.0.0.1, com dados inventados.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'etiqueta-rede-'));
process.env.ETIQUETA_DADOS = dados;
process.env.ETIQUETA_SAIDA_TESTE = path.join(dados, 'saida');
const imp = require('../src/impressora');
const { escolherReenvio } = imp;
const { criar: criarBancada } = require('../src/bancada-rede');
const { criar: criarRede } = require('../src/impressao-rede');
const { pdfEtiquetas } = require('../src/pdf-etiquetas');

const etiqueta = (k = 0) => { const l = 800, a = 1200, bits = new Uint8Array(l * a); for (let i = 0; i < bits.length; i++) if ((i + k) % 13 === 0) bits[i] = 1; return { l, a, bits }; };
const pngB64 = () => require('../src/etiqueta').paraPng(etiqueta()).toString('base64');

(async () => {
  try {
    // PDF: uma página 100x150 mm por etiqueta, imagem 1 bit comprimida
    const pdf = pdfEtiquetas([etiqueta(0), etiqueta(5), etiqueta(9)]);
    const txt = pdf.toString('latin1');
    assert.ok(txt.startsWith('%PDF-1.4') && txt.trimEnd().endsWith('%%EOF'), 'PDF bem formado');
    assert.equal((txt.match(/\/Type \/Page /g) || []).length, 3, 'uma página por etiqueta');
    assert.match(txt, /\/MediaBox \[0 0 283\.46 425\.20\]/, '100 x 150 mm');
    assert.match(txt, /\/Count 3/);
    const xref = Number(/startxref\n(\d+)/.exec(txt)[1]);
    assert.equal(txt.slice(xref, xref + 4), 'xref', 'tabela xref no lugar certo');
    const m = /\/Length (\d+) >>\nstream\n/.exec(txt.slice(txt.indexOf('/Subtype /Image')));
    assert.ok(m && zlib.inflateSync(pdf.subarray(txt.indexOf('stream\n', txt.indexOf('/Subtype /Image')) + 7).subarray(0, Number(m[1]))).length === 100 * 1200, 'imagem 1 bit de 800 x 1200');
    assert.throws(() => pdfEtiquetas([]), /nenhuma/);
    console.log('ok: PDF 10x15 com uma etiqueta por página');

    // reenvio sozinho: só as do mesmo dia (a de ontem fica para baixar ou imprimir escolhendo)
    const agora = new Date(2026, 11, 17, 8, 0).getTime();
    const presa = (jid, h) => ({ jid, id: jid, hora: new Date(agora - h * 3600e3).toISOString(), estado: 'erro', repetir: true, impressoes: 0 });
    const { imprimir } = escolherReenvio([presa('madrugada', 7), presa('ontem', 10)], agora);
    assert.deepEqual(imprimir.map((p) => p.jid), ['madrugada'], 'a da madrugada sai; a de ontem à noite não');
    console.log('ok: reenvio sozinho só das etiquetas do mesmo dia');

    // lado que recebe, com o código de verdade (impressora.receberDaRede): saída de teste grava o .tspl
    imp.cfg.imprimir = 'direto';
    imp.cfg.conexao = { tipo: 'rede', host: '127.0.0.1', portaRede: 9100 };
    const r1 = imp.receberDaRede([{ chave: 'note-teste:jid-10', png: pngB64(), id: 'ENVIO-TESTE-10', canal: 'mercadoLivre', nome: 'Cliente Teste' }], { computador: 'Notebook-Teste' });
    assert.ok(r1.ok && r1.etiquetas[0].ok && !r1.etiquetas[0].repetida, 'entra na fila daqui');
    const r2 = imp.receberDaRede([{ chave: 'note-teste:jid-10', png: pngB64(), id: 'ENVIO-TESTE-10' }], { computador: 'Notebook-Teste' });
    assert.ok(r2.etiquetas[0].repetida && r2.etiquetas[0].jid === r1.etiquetas[0].jid, 'mesma chave não duplica');
    const pequena = require('../src/etiqueta').paraPng({ l: 100, a: 100, bits: new Uint8Array(100 * 100) }).toString('base64');
    assert.match(imp.receberDaRede([{ chave: 'note-teste:jid-11', png: pequena }], {}).etiquetas[0].erro, /tamanho/, 'imagem que não é etiqueta 10x15 recusada');
    assert.match(imp.receberDaRede([{ chave: 'x', png: pngB64() }], {}).etiquetas[0].erro, /chave/, 'sem chave válida recusada');
    imp.salvarConfig({ pausa: { shopee: true } });
    assert.match(imp.receberDaRede([{ chave: 'note-teste:jid-12', png: pngB64(), canal: 'shopee' }], {}).etiquetas[0].erro, /pausada/, 'canal pausado aqui recusa');
    imp.salvarConfig({ pausa: { shopee: false } });
    for (let i = 0; i < 50 && !(fs.existsSync(process.env.ETIQUETA_SAIDA_TESTE) && fs.readdirSync(process.env.ETIQUETA_SAIDA_TESTE).some((f) => f.endsWith('.tspl'))); i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(fs.readdirSync(process.env.ETIQUETA_SAIDA_TESTE).filter((f) => /ENVIO-TESTE-10/.test(f)).length, 1, 'saiu uma vez na impressora daqui');
    imp.cfg.conexao = { tipo: 'rede', host: '' };
    assert.ok(imp.receberDaRede([{ chave: 'note-teste:jid-13', png: pngB64() }], {}).semImpressora, 'sem impressora aqui: recusa antes de registrar');
    // a chave do pareamento nunca sai no estado do painel
    imp.cfg.conexao = { tipo: 'computador', computador: { host: '127.0.0.1', porta: 9180, nome: 'Mac-Teste', usuario: 'u', chave: 'f'.repeat(64) } };
    assert.ok(!JSON.stringify(imp.estado().config).includes('f'.repeat(64)), 'estado sem a chave do aparelho');
    imp.cfg.conexao = { tipo: 'ble' };
    console.log('ok: quem recebe imprime uma vez, recusa imagem errada, canal pausado e sem impressora');

    // "Mac": bancada na rede em 127.0.0.1 recebendo impressões
    const recebidas = [];
    let semImpressora = false;
    const cfgMac = { bancadaRede: { ligado: true, modo: 'local', porta: 0 } };
    const logs = [];
    const mac = criarBancada({
      cfg: cfgMac, salvar: () => {}, log: (t) => logs.push(t), lote: async () => ({ items: [] }), marcarEmbalado: async () => ({}), permitirLocal: true, nome: () => 'Mac-Teste',
      imprimirRecebido: async (itens) => {
        if (semImpressora) return { semImpressora: true, erro: 'sem impressora' };
        const r = itens.map((e) => { const rep = recebidas.some((x) => x.chave === e.chave); if (!rep) recebidas.push(e); return { chave: e.chave, ok: true, repetida: rep }; });
        return { ok: true, etiquetas: r };
      },
    });
    cfgMac.bancadaRede.porta = 39000 + Math.floor(Math.random() * 500);
    await mac.aplicar();
    const porta = cfgMac.bancadaRede.porta;
    await mac.configurar({ usuario: 'sogra.teste', senha: 'senha-de-teste-1', nome: 'Teste' });

    const cfgNote = { conexao: { tipo: 'ble' } };
    const rede = criarRede({ cfg: cfgNote, salvar: () => {}, log: () => {}, permitirLocal: true, esperar: async () => {} });
    await assert.rejects(rede.parear({ host: '8.8.8.8', porta, usuario: 'x', senha: 'y' }), /rede local/, 'só IP da rede local');
    await assert.rejects(rede.parear({ host: '127.0.0.1', porta, usuario: 'sogra.teste', senha: 'senha-de-teste-1' }), /não pode imprimir/, 'sem "pode imprimir aqui" não pareia');
    await mac.configurar({ usuario: 'sogra.teste', podeImprimir: true });
    await assert.rejects(rede.parear({ host: '127.0.0.1', porta, usuario: 'sogra.teste', senha: 'errada-123' }), /não conferem/);
    const est = await rede.parear({ host: '127.0.0.1', porta, usuario: 'sogra.teste', senha: 'senha-de-teste-1' });
    assert.equal(cfgNote.conexao.tipo, 'computador');
    assert.ok(/^[a-f0-9]{64}$/.test(cfgNote.conexao.computador.chave) && !JSON.stringify(cfgNote).includes('senha-de-teste-1'), 'guarda a chave do aparelho, nunca a senha');
    assert.equal(est.computador.nome, 'Mac-Teste');
    assert.ok(!logs.join('\n').includes(cfgNote.conexao.computador.chave), 'a chave não vai para o log');
    assert.ok(mac.estado().usuarios[0].aparelhos.length === 1 && !('hash' in mac.estado().usuarios[0].aparelhos[0]), 'painel lista o aparelho sem o hash');
    assert.equal(rede.vivo(), false, 'recebimento ainda desligado no Mac');
    assert.match(rede.estado().motivo, /receber impressões/);

    await mac.configurar({ receberImpressoes: true });
    assert.equal(await rede.conferir(), true);
    const et = { chave: 'note:jid-1', png: pngB64(), id: 'ENVIO-TESTE-1', canal: 'shopee' };
    assert.equal((await rede.enviar(et)).repetida, false);
    assert.equal((await rede.enviar(et)).repetida, true, 'mandar de novo não duplica');
    assert.equal(recebidas.length, 1);

    // a chave do aparelho só serve para imprimir
    const http = require('http');
    const get = (rota, cab) => new Promise((ok) => http.get({ host: '127.0.0.1', port: porta, path: rota, headers: cab }, (r) => { r.resume(); r.on('end', () => ok(r.statusCode)); }));
    assert.equal(await get('/bancada/lote', { Authorization: `Aparelho ${cfgNote.conexao.computador.chave}` }), 403, 'aparelho não lê o lote');
    assert.equal(await get('/bancada/saude', { Authorization: `Aparelho ${cfgNote.conexao.computador.chave}`, Origin: 'http://site.test' }), 403, 'página de navegador recusada');

    // Mac sem impressora: recusa sem registrar, notebook fica com o motivo
    semImpressora = true;
    await assert.rejects(rede.enviar({ ...et, chave: 'note:jid-2' }), /sem impressora/);
    assert.equal(rede.vivo(), false);
    semImpressora = false;

    // tirar "pode imprimir aqui" cancela o pareamento
    await mac.configurar({ usuario: 'sogra.teste', podeImprimir: false });
    assert.equal(await rede.conferir(), false);
    assert.match(rede.estado().motivo, /pareie de novo/);
    await mac.parar();
    console.log('ok: outro computador imprime só com recebimento ligado, usuário autorizado e chave do aparelho; sem duplicar');
  } finally { fs.rmSync(dados, { recursive: true, force: true }); }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
