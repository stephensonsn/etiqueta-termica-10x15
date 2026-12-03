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

  // 02/12 (TikTok/iMile, pedido da Eliane): moldura de borda a borda atravessando a faixa das barras e
  // texto grande ("8997") ao lado das barras começando no meio da altura. Antes: a moldura era
  // recolocada fora do lugar e a parte de baixo das barras saía desalinhada (código ilegível).
  const cod0 = lerCodigos(et.img)[0];
  const yRef = Math.round((cod0.y0 + cod0.y1) / 2);
  const linhaBarras = et.img.bits.slice(yRef * 800, yRef * 800 + 800);
  let bx0 = 800, bx1 = -1; for (let x = 0; x < 800; x++) if (linhaBarras[x]) { if (x < bx0) bx0 = x; bx1 = x; }
  const t = { l: 800, a: 1200, bits: new Uint8Array(800 * 1200) };
  const pinta = (xa, ya, xb, yb) => { for (let y = ya; y <= yb; y++) t.bits.fill(1, y * 800 + xa, y * 800 + xb + 1); };
  pinta(40, 60, 760, 62); pinta(40, 1140, 760, 1142); pinta(40, 60, 42, 1142); pinta(758, 60, 760, 1142); // moldura
  for (let y = 700; y < 800; y++) for (let x = bx0; x <= bx1; x++) t.bits[y * 800 + x - bx0 + 70] = linhaBarras[x]; // barras
  pinta(560, 750, 720, 840); // "8997" ao lado, começa no meio das barras
  const tp = e.protegerMargem(t);
  assert.ok(bordas(tp).esq >= 56 && bordas(tp).dir >= 56, 'moldura também dentro da margem');
  // as barras saem com a largura original, iguais ponto a ponto, em todas as linhas da faixa reduzida
  const alvo = Array.from(linhaBarras.slice(bx0, bx1 + 1)).join('');
  const linha = (y) => Array.from(tp.bits.slice(y * 800, y * 800 + 800)).join('');
  let linhasBoas = 0, xs = new Set();
  for (let y = 680; y < 820; y++) { const i = linha(y).indexOf(alvo); if (i >= 0) { linhasBoas++; xs.add(i); } }
  assert.ok(linhasBoas >= 85, `barras inteiras na altura toda (${linhasBoas} linhas)`);
  assert.strictEqual(xs.size, 1, 'todas as linhas das barras no mesmo lugar (sem degrau)');
  // nenhuma linha vertical da moldura sobrando fora do lugar reduzido
  let sobra = 0; for (let y = 700; y < 800; y++) for (let x = 0; x < 56; x++) sobra += tp.bits[y * 800 + x];
  assert.strictEqual(sobra, 0, 'moldura não reaparece na margem');

  // barras grossas (código de cima da iMile): módulo dobrado, barra mais larga passa de 18 pontos
  const grossa = { l: 800, a: 1200, bits: new Uint8Array(800 * 1200) };
  const pg = (xa, ya, xb, yb) => { for (let y = ya; y <= yb; y++) grossa.bits.fill(1, y * 800 + xa, y * 800 + xb + 1); };
  pg(30, 60, 770, 62); pg(30, 60, 32, 1142); pg(768, 60, 770, 1142); pg(30, 1140, 770, 1142);
  const larga = []; for (let x = bx0; x <= Math.min(bx1, bx0 + 299); x++) larga.push(linhaBarras[x], linhaBarras[x]);
  let maior = 0, corr = 0; for (let i = 0; i < larga.length; i++) { corr = i && larga[i] === larga[i - 1] ? corr + 1 : 1; maior = Math.max(maior, corr); }
  assert.ok(maior > 18, `caso tem barra/espaço com mais de 18 pontos (${maior})`);
  const gx = 768 - 14 - larga.length; // barras terminam a 14 pontos da moldura, como na iMile
  for (let y = 120; y < 230; y++) larga.forEach((v, i) => { grossa.bits[y * 800 + gx + i] = v; });
  // borda de 1 linha acima e abaixo das barras (como na iMile real): só parte das barras
  for (const y of [119, 230]) larga.forEach((v, i) => { if (v && i % 7 === 0) grossa.bits[y * 800 + gx + i] = 1; });
  const zs = e.faixasDeBarras(grossa);
  assert.ok(zs.some((z) => z.y0 <= 120 && z.y1 >= 229 && z.x0 <= gx && z.x1 >= gx + larga.length - 2), 'faixa de barras grossas detectada inteira');
  const gp = e.protegerMargem(grossa);
  const alvoG = larga.join('');
  let boasG = 0; for (let y = 100; y < 250; y++) if (Array.from(gp.bits.slice(y * 800, y * 800 + 800)).join('').includes(alvoG)) boasG++;
  assert.ok(boasG >= 95, `barras grossas com a largura original (${boasG} linhas)`);
  // nenhuma lasca deslocada logo acima/abaixo da faixa (entre as linhas da moldura): linha com tinta nas colunas das barras é a faixa inteira
  let lascas = 0;
  for (let y = 105; y < 255; y++) { const lin = Array.from(gp.bits.slice(y * 800, y * 800 + 800)).join(''); if (!lin.includes(alvoG) && /1/.test(lin.slice(300, 700))) lascas++; }
  assert.strictEqual(lascas, 0, 'sem lascas de barra em cima ou embaixo');

  console.log('ok margem de segurança: 7 mm de cada lado, códigos de barras intactos');
})().catch((err) => { console.error(err); process.exit(1); });
