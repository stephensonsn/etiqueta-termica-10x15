// Nome do destinatário de etiqueta já impressa, lido da imagem guardada no histórico. Serve para o
// histórico de antes de a ponte guardar o nome (as novas já chegam com ele).
'use strict';
const { lerLeituras } = require('./leitor');

const recorte = (img, x0, y0, x1, y1) => {
  const r = { l: x1 - x0, a: y1 - y0, bits: new Uint8Array((x1 - x0) * (y1 - y0)) };
  for (let y = 0; y < r.a; y++) r.bits.set(img.bits.subarray((y0 + y) * img.l + x0, (y0 + y) * img.l + x1), y * r.l);
  return r;
};

// "Nome (USUARIO)" ou nome em duas linhas, logo acima de "Endereço:"
function nomeAntesDoEndereco(linhas) {
  const i = linhas.findIndex((l) => /^Endere.?.?o\s*:/i.test(l.t));
  if (i < 1) return '';
  let n = linhas[i - 1].t;
  if (/^\(/.test(n) && i > 1) n = linhas[i - 2].t; // usuário sozinho na segunda linha
  else if (/\)/.test(n) && !/\(/.test(n) && i > 1) n = `${linhas[i - 2].t} ${n}`;
  n = n.replace(/\s*\(.*$/, '').trim();
  return /^[\p{L}][\p{L} .'’-]{2,79}$/u.test(n) ? n : '';
}

// etiqueta Flex/Turbo do Mercado Livre: "Destinatario: Nome (USUARIO)" no pé da etiqueta. O campo antes de
// "Endereço:" ali é o tipo de endereço (RESIDENCIAL/COMERCIAL), não o nome.
function nomeDestinatario(linhas) {
  const l = linhas.find((x) => /^Destinat.rio\s*:?\s*\S/i.test(x.t));
  const n = l ? l.t.replace(/^Destinat.rio\s*:?\s*/i, '').replace(/\s*\(.*$/, '').trim() : '';
  return /^[\p{L}][\p{L} .'’-]{2,79}$/u.test(n) ? n : '';
}
const TIPO_ENDERECO = /^(RESIDENCIAL|COMERCIAL)$/i;

// o nome em que pelo menos 3 das 4 leituras concordam (o resto do texto pode divergir)
const acordo = (nomes) => nomes.find((n) => n && nomes.filter((m) => m === n).length >= 3) || '';
const nomeTikTok = (l) => { const n = l.length ? l[0].t.replace(/\s*\(.*$/, '').trim() : ''; return /^\p{L}[\p{L} .'’-]{2,59}$/u.test(n) ? n : ''; };

async function nomeDaImagem(img, tiktok, ler = lerLeituras) {
  if (tiktok) {
    return acordo((await ler(recorte(img, 150, 474, Math.min(520, img.l), 700))).map(nomeTikTok));
  }
  for (const [y0, y1] of [[690, 1000], [600, 1000], [730, 900]]) {
    const leituras = await ler(recorte(img, 0, y0, Math.min(590, img.l), Math.min(y1, img.a)));
    const flex = acordo(leituras.map(nomeDestinatario));
    if (flex) return flex;
    const n = acordo(leituras.map(nomeAntesDoEndereco));
    if (n && !TIPO_ENDERECO.test(n)) return n;
  }
  // Flex/Turbo: o destinatário fica mais embaixo
  const baixo = await ler(recorte(img, 0, Math.floor(img.a * 0.45), Math.min(590, img.l), img.a));
  const n = acordo(baixo.map(nomeDestinatario));
  if (n) return n;
  return '';
}

module.exports = { nomeDaImagem, nomeAntesDoEndereco, nomeDestinatario, TIPO_ENDERECO };
