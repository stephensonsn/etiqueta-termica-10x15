// PDF com as etiquetas 10x15 já montadas, uma por página (17/12/2026): para baixar da fila as que não
// imprimiram e imprimir em outro computador, em qualquer impressora, em escala 100%.
// Sem dependência: cada página é a imagem de 1 bit da etiqueta (203 dpi), comprimida com Flate (zlib).
'use strict';
const zlib = require('zlib');

const MM = 72 / 25.4; // pontos do PDF por milímetro

// img: { l, a, bits } (1 = preto), na resolução da etiqueta (800 x 1200 = 100 x 150 mm a 203 dpi)
function linhasDeBits(img) {
  const porLinha = Math.ceil(img.l / 8), out = Buffer.alloc(porLinha * img.a, 0xff); // 1 = branco no DeviceGray
  for (let y = 0; y < img.a; y++) for (let x = 0; x < img.l; x++) if (img.bits[y * img.l + x]) out[y * porLinha + (x >> 3)] &= ~(0x80 >> (x & 7));
  return out;
}

function pdfEtiquetas(imgs, { larguraMm = 100, alturaMm = 150, titulo = 'Etiquetas' } = {}) {
  if (!Array.isArray(imgs) || !imgs.length) throw new Error('nenhuma etiqueta para o PDF');
  const W = (larguraMm * MM).toFixed(2), H = (alturaMm * MM).toFixed(2);
  const objs = []; // [conteúdo em Buffer] na ordem dos números (1..n)
  const add = (b) => { objs.push(Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1')); return objs.length; };
  const catalogo = add(''), paginas = add(''); // preenchidos no fim
  const kids = [];
  for (const img of imgs) {
    const dados = zlib.deflateSync(linhasDeBits(img));
    const im = add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${img.l} /Height ${img.a} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode /Length ${dados.length} >>\nstream\n`, 'latin1'), dados, Buffer.from('\nendstream', 'latin1')]));
    const desenho = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    const cont = add(`<< /Length ${desenho.length} >>\nstream\n${desenho}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${paginas} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${cont} 0 R >>`));
  }
  const info = add(`<< /Title (${String(titulo).replace(/[()\\]/g, '').replace(/[^\x20-\x7e]/g, '')}) /Producer (Etiqueta Termica) >>`);
  objs[catalogo - 1] = Buffer.from(`<< /Type /Catalog /Pages ${paginas} 0 R /ViewerPreferences << /PrintScaling /None >> >>`, 'latin1');
  objs[paginas - 1] = Buffer.from(`<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`, 'latin1');
  const partes = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let pos = partes[0].length;
  const offs = [];
  objs.forEach((o, i) => {
    offs.push(pos);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), o, Buffer.from('\nendobj\n', 'latin1')]);
    partes.push(b); pos += b.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  partes.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${catalogo} 0 R /Info ${info} 0 R >>\nstartxref\n${pos}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(partes);
}

module.exports = { pdfEtiquetas };
