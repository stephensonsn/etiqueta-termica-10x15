// Prévia em PNG de um comando TSPL nativo (TEXT, BAR, BOX, BARCODE, BITMAP), para conferir na tela o que
// iria para a impressora, sem imprimir. Cada página (CLS ... PRINT) vira um ZPL equivalente desenhado pelo
// mesmo motor local das etiquetas de envio. Textos das fontes internas saem na fonte 0 do ZPL com a mesma
// caixa (largura x altura), então a posição e o tamanho batem; o desenho da letra é aproximado.
'use strict';
const { PNG } = require('pngjs');
const { renderizar } = require('./etiqueta');

const FONTE_TSPL = { 1: [8, 12], 2: [12, 20], 3: [16, 24], 4: [24, 32], 5: [32, 48] };

// separa os comandos; BITMAP leva dados binários (bytes por linha x altura) logo depois do 6º campo
function comandos(buf) {
  const txt = buf.toString('latin1'), out = [];
  let i = 0;
  while (i < txt.length) {
    while (i < txt.length && (txt[i] === '\r' || txt[i] === '\n' || txt[i] === ' ')) i++;
    if (i >= txt.length) break;
    if (txt.startsWith('BITMAP ', i)) {
      const m = /^BITMAP (-?\d+),(-?\d+),(\d+),(\d+),(\d+),/.exec(txt.slice(i, i + 60));
      if (!m) break;
      const ini = i + m[0].length, n = Number(m[3]) * Number(m[4]);
      out.push({ cmd: 'BITMAP', x: +m[1], y: +m[2], lb: +m[3], a: +m[4], dados: buf.subarray(ini, ini + n) });
      i = ini + n;
      continue;
    }
    const fim = txt.indexOf('\r\n', i);
    const linha = txt.slice(i, fim < 0 ? txt.length : fim);
    i = fim < 0 ? txt.length : fim + 2;
    const k = linha.indexOf(' ');
    out.push({ cmd: (k < 0 ? linha : linha.slice(0, k)).toUpperCase(), args: k < 0 ? '' : linha.slice(k + 1) });
  }
  return out;
}
// campos separados por vírgula, respeitando aspas
function campos(s) {
  const r = []; let cur = '', aspas = false;
  for (const ch of s) {
    if (ch === '"') { aspas = !aspas; continue; }
    if (ch === ',' && !aspas) { r.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  r.push(cur.trim());
  return r;
}

// páginas do TSPL como ZPL ({ zpl, l, a } em pontos)
function paraZpl(buf) {
  let l = 800, a = 1200, atual = null;
  const paginas = [];
  for (const c of comandos(buf)) {
    if (c.cmd === 'SIZE') {
      const m = c.args.match(/([\d.]+)\s*mm\s*,\s*([\d.]+)\s*mm/i);
      if (m) { l = Math.round(Number(m[1]) * 8); a = Math.round(Number(m[2]) * 8); }
    } else if (c.cmd === 'CLS') atual = [];
    else if (c.cmd === 'PRINT') { if (atual) paginas.push({ zpl: `^XA^CI28^PW${l}^LL${a}${atual.join('')}^XZ`, l, a }); atual = null; }
    else if (!atual) continue;
    else if (c.cmd === 'BAR') {
      const [x, y, w, h] = campos(c.args).map(Number);
      atual.push(`^FO${x},${y}^GB${w},${h},${Math.min(w, h)}^FS`);
    } else if (c.cmd === 'BOX') {
      const [x1, y1, x2, y2, t] = campos(c.args).map(Number);
      atual.push(`^FO${x1},${y1}^GB${x2 - x1},${y2 - y1},${t || 1}^FS`);
    } else if (c.cmd === 'TEXT') {
      const [x, y, f, , mx, my, t] = campos(c.args);
      const [cw, ch] = FONTE_TSPL[f] || FONTE_TSPL[2];
      atual.push(`^FO${x},${y}^A0N,${ch * Number(my || 1)},${Math.round(cw * Number(mx || 1) * 1.15)}^FD${String(t).replace(/[\^~]/g, '')}^FS`);
    } else if (c.cmd === 'BARCODE') {
      const [x, y, tipo, h, , , estreita, , dado] = campos(c.args);
      if (/^EAN13$/i.test(tipo)) {
        // barras desenhadas uma a uma (a impressora faz todas da mesma altura; o ^BE do ZPL alonga as guardas)
        const ean = require('./ean13'), d = String(dado).slice(0, 12), mods = ean.modulos(d + ean.digito(d)), w = Number(estreita) || 2;
        for (let k = 0; k < mods.length; k++) if (mods[k] === '1') atual.push(`^FO${Number(x) + k * w},${y}^GB${w},${h},${w}^FS`);
      }
      else atual.push(`^FO${x},${y}^BY${estreita}^BCN,${h},N,N^FD${String(dado).replace(/!\d{3}/g, '').replace(/[\^~]/g, '')}^FS`);
    } else if (c.cmd === 'BITMAP') {
      // TSPL: bit 0 = preto; ZPL ^GF: bit 1 = preto
      const hex = Buffer.from(c.dados.map((b) => ~b & 0xff)).toString('hex').toUpperCase();
      atual.push(`^FO${c.x},${c.y}^GFA,${c.dados.length},${c.dados.length},${c.lb},${hex}^FS`);
    }
  }
  return paginas;
}

// PNG da página "n" (0 = primeira); moldura cinza clara = borda de cada etiqueta, quando "etiquetas" vem
async function png(buf, { pagina = 0, etiquetas = null } = {}) {
  const pgs = paraZpl(buf);
  if (!pgs.length) throw new Error('o comando não tem página para mostrar');
  const p = pgs[Math.min(pagina, pgs.length - 1)];
  const img = await renderizar(p.zpl, Math.ceil(p.l / 8) * 8, p.a);
  const out = new PNG({ width: img.l, height: img.a });
  for (let i = 0; i < img.bits.length; i++) {
    const v = img.bits[i] ? 0 : 255;
    out.data[i * 4] = out.data[i * 4 + 1] = out.data[i * 4 + 2] = v; out.data[i * 4 + 3] = 255;
  }
  // fundo do rolo (cinza) fora das etiquetas, para ver onde cada uma começa e termina
  if (etiquetas) {
    for (let y = 0; y < img.a; y++) for (let x = 0; x < img.l; x++) {
      const dentro = etiquetas.some((e) => x >= e.x && x < e.x + e.l && y >= e.y && y < e.y + e.a);
      if (!dentro && !img.bits[y * img.l + x]) { const k = (y * img.l + x) * 4; out.data[k] = 203; out.data[k + 1] = 213; out.data[k + 2] = 225; }
    }
  }
  return { png: PNG.sync.write(out), paginas: pgs.length, l: img.l, a: img.a, bits: img.bits };
}

// caixas das etiquetas de uma linha do rolo de várias colunas (mesma conta de paraTsplSku)
function caixasRolo(m = {}) {
  const c = { larguraMm: 35, alturaMm: 25, espacoColunasMm: 2.2, margemEsqMm: 1, colunas: 3, ...m };
  const wCol = Math.round(c.larguraMm * 8), hEt = Math.round(c.alturaMm * 8), passo = Math.round((c.larguraMm + c.espacoColunasMm) * 8), x0 = Math.round(c.margemEsqMm * 8);
  return Array.from({ length: c.colunas }, (_, k) => ({ x: x0 + k * passo, y: 0, l: wCol, a: hEt }));
}

// Trabalho do driver de sistema em páginas 10x15 (800 x 1200 pontos, bits 1 = preto), para a fila da ponte.
function paginasDoTspl(bytes) {
  // uma página por CLS ... PRINT, com cada BITMAP e BAR na posição (x, y) do comando, numa tela de 10x15
  // (antes cada BITMAP virava uma página colada no canto: a folha de selos saía em 8 páginas quase brancas)
  const paginas = [];
  let img = null;
  const nova = () => ({ l: 800, a: 1200, bits: new Uint8Array(800 * 1200) });
  const ponto = (x, y) => { if (x >= 0 && x < 800 && y >= 0 && y < 1200) img.bits[y * 800 + x] = 1; };
  for (const c of comandos(bytes)) {
    if (c.cmd === 'CLS') img = nova();
    else if (c.cmd === 'PRINT') { if (img) paginas.push(img); img = null; }
    else if (c.cmd === 'BITMAP') {
      if (!img) img = nova(); // BITMAP sem CLS antes: ainda é uma página
      for (let y = 0; y < c.a; y++) for (let x = 0; x < c.lb * 8; x++) {
        if (!((c.dados[y * c.lb + (x >> 3)] >> (7 - (x & 7))) & 1)) ponto(c.x + x, c.y + y); // no TSPL, bit 0 = preto
      }
    } else if (c.cmd === 'BAR' && img) {
      const [x, y, w, h] = campos(c.args).map(Number);
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) ponto(x + xx, y + yy);
    }
  }
  if (img && img.bits.some((b) => b)) paginas.push(img); // terminou sem PRINT
  return paginas;
}

module.exports = { comandos, campos, paraZpl, png, caixasRolo, paginasDoTspl };
