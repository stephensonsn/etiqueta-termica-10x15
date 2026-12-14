// Bluetooth: um só aparelho escreve na impressora e uma etiqueta por vez (14/12/2026: o painel do Chrome e o
// conector do computador mandaram duas etiquetas ao mesmo tempo e os dados se misturaram). Só a fila em
// memória: nada é enviado a impressora nenhuma.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'etiqueta-ble-'));
process.env.ETIQUETA_DADOS = base;
process.env.ETIQUETA_DOWNLOADS = base;
const { _escreverBle, bleInformar, bleProximo, bleFeito } = require('../src/impressora');

(async () => {
  bleInformar({ conectada: true, nome: 'X' });
  const a = _escreverBle(Buffer.from('A'), 5000);
  const b = _escreverBle(Buffer.from('B'), 5000);
  assert.equal(bleProximo(true), null, 'com o conector ativo, o navegador não recebe etiqueta');
  const t1 = bleProximo();
  assert.equal(Buffer.from(t1.dados, 'base64').toString(), 'A');
  assert.equal(bleProximo(true), null, 'nem durante o envio da outra');
  assert.equal(bleProximo(), null, 'a segunda espera a primeira confirmar');
  bleFeito(t1.id, true); await a;
  const t2 = bleProximo();
  assert.equal(Buffer.from(t2.dados, 'base64').toString(), 'B', 'a segunda sai na vez dela');
  bleFeito(t2.id, true); await b;

  // conector parado (sem notícia há mais de 8 s): o navegador continua podendo imprimir
  const agora = Date.now; Date.now = () => agora() + 10000;
  assert.equal(bleProximo(true), null);
  const c = _escreverBle(Buffer.from('C'), 5000);
  const t3 = bleProximo(true);
  assert.equal(Buffer.from(t3.dados, 'base64').toString(), 'C', 'sem conector, sai pelo Chrome');
  bleFeito(t3.id, true); await c;
  console.log('ok  Bluetooth: um aparelho e uma etiqueta por vez');
  fs.rmSync(base, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.error('FALHOU', e.message); process.exit(1); });
