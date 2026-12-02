// Margem de segurança lateral (02/12/2026: 6 etiquetas do ML saíram com a esquerda cortada porque o
// papel correu de lado). O que vai para a térmica precisa ter 7 mm livres de cada lado, os códigos de
// barras precisam continuar lendo o mesmo número com as mesmas barras, e a régua não pode mudar.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const e = require('../src/etiqueta');
const { lerCodigos } = require('../src/code128');

const bordas = (im) => { let a = im.l, b = -1; for (let y = 0; y < im.a; y++) for (let x = 0; x < im.l; x++) if (im.bits[y * im.l + x]) { if (x < a) a = x; if (x > b) b = x; } return { esq: a, dir: im.l - 1 - b }; };
const larguras = (im, y) => { const r = []; let c = 0, v = im.bits[y * im.l]; for (let x = 0; x < im.l; x++) { const b = im.bits[y * im.l + x]; if (b === v) c++; else { if (v) r.push(c); c = 1; v = b; } } return r; };
// imagem da etiqueta como a impressora recebe (bitmap do TSPL compacto, bit 0 = preto)
function doTspl(buf) {
  const img = { l: 800, a: 1200, bits: new Uint8Array(800 * 1200) };
  const txt = buf.toString('latin1');
  const re = /BITMAP (\d+),(\d+),(\d+),(\d+),1,/g;
  let m;
  while ((m = re.exec(txt))) {
    const [x0, y0, lb, n] = m.slice(1).map(Number);
    const ini = m.index + m[0].length;
    for (let y = 0; y < n; y++) for (let x = 0; x < lb * 8; x++) if (!((buf[ini + y * lb + (x >> 3)] >> (7 - (x & 7))) & 1)) img.bits[(y0 + y) * 800 + x0 + x] = 1;
    re.lastIndex = ini + lb * n;
  }
  return img;
}

(async () => {
  const zpl = fs.readFileSync(path.join(__dirname, '..', 'exemplos', 'mercado-livre-exemplo.txt'), 'utf8');
  const [et] = await e.montar(zpl, 'junto');
  const antes = bordas(et.img);
  assert.ok(antes.esq < 56, 'o exemplo começa com menos de 7 mm de margem (o caso que cortou)');

  const p = e.protegerMargem(et.img);
  const depois = bordas(p);
  assert.ok(depois.esq >= 56 && depois.dir >= 56, `7 mm livres de cada lado (${depois.esq}/${depois.dir})`);
  assert.ok(Math.abs(depois.esq - depois.dir) <= 2, 'centralizada');
  assert.strictEqual(e.protegerMargem(p), p, 'idempotente: já protegida volta igual');

  // códigos de barras: mesmo texto e mesmas larguras de barra (não são reduzidos)
  const cod = (im) => lerCodigos(im).map((c) => c.texto).sort();
  assert.deepStrictEqual(cod(p), cod(et.img), 'os códigos de barras leem o mesmo');
  for (const c of lerCodigos(et.img)) {
    const novo = lerCodigos(p).find((x) => x.texto === c.texto);
    const yA = Math.round((c.y0 + c.y1) / 2), yN = Math.round((novo.y0 + novo.y1) / 2);
    assert.deepStrictEqual(larguras(p, yN), larguras(et.img, yA), `barras de ${c.texto} com as mesmas larguras`);
  }

  // o que vai para a térmica (TSPL) já sai protegido, e a prévia mostra o mesmo
  const impresso = doTspl(e.paraTsplCompacto(et.img, {}));
  const bi = bordas(impresso);
  assert.ok(bi.esq >= 56 && bi.dir >= 56, `TSPL com 7 mm de cada lado (${bi.esq}/${bi.dir})`);

  // régua de calibração (de borda a borda) não muda
  const regua = await e.etiquetaRegua();
  assert.strictEqual(e.protegerMargem(regua), regua, 'régua intacta');
  // margem desligada (margemSeguraMm: 0) imprime como veio
  assert.deepStrictEqual(bordas(doTspl(e.paraTsplCompacto(et.img, { margemSeguraMm: 0 }))), antes, 'margem 0 = como veio');

  console.log('ok margem de segurança: 7 mm de cada lado, códigos de barras intactos');
})().catch((err) => { console.error(err); process.exit(1); });
