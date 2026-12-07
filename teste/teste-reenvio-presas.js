// Reimpressão automática das presas (06/12/2026): térmica fora por 1 h depois de reiniciar o Mac.
// Ao voltar, TikTok e Mercado Livre saem sozinhos até 24 h depois, cada envio uma vez só.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'etiqueta-reenvio-'));
process.env.ETIQUETA_DADOS = dados;
process.env.ETIQUETA_SAIDA_TESTE = path.join(dados, 'saida');
const { escolherReenvio } = require('../src/impressora');

const agora = Date.parse('2026-12-07T02:00:00Z');
const H = 3600 * 1000;
const item = (jid, id, haH, extra = {}) => ({ jid, id, hora: new Date(agora - haH * H).toISOString(), estado: 'erro', repetir: true, impressoes: 0, ...extra });

try {
  const lista = [
    item('ml-2h', '48700021005', 2),                                            // ML presa há 2 h: sai
    item('tt-1', 'TikTok NF 73', 1.2),                                          // TikTok: sai
    item('tt-2', 'TikTok NF 73', 1),                                            // cópia da NF 73: descarta
    item('velha', '48000000000', 25),                                           // passou de 24 h: não mexe
    item('papel', '48111111111', 1, { repetir: false }),                        // saiu com erro no papel: não volta sozinha
    item('reimp', '48222222222', 1, { impressoes: 1 }),                         // já saiu uma vez: não volta sozinha
    { jid: 'ok', id: '48333333333', hora: new Date(agora - 3 * H).toISOString(), estado: 'impresso', impressoes: 1 },
    item('dup-ok', '48333333333', 1),                                           // mesmo envio já impresso: descarta
  ];
  const { imprimir, descartar } = escolherReenvio(lista, agora);
  assert.deepEqual(imprimir.map((p) => p.jid), ['ml-2h', 'tt-1'], 'imprime as presas, mais antiga primeiro');
  assert.deepEqual(descartar.map((p) => p.jid).sort(), ['dup-ok', 'tt-2'], 'cópias do mesmo envio saem uma vez só');
  console.log('ok: presas até 24 h saem sozinhas quando a térmica volta, TikTok e ML, sem duplicar');
} finally { fs.rmSync(dados, { recursive: true, force: true }); }
process.exit(0);
