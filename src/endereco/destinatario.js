// Mercado Livre: às vezes o comprador cadastra a rua no lugar do nome de quem recebe, e a etiqueta vem com
// "Rua das Flores (USUARIO)" (14/12/2026). Aqui o nome do comprador, que a extensão lê da venda,
// entra no lugar. Só mexe na linha do nome: código de barras, QR, endereço e CEP ficam iguais.
// Segurança: a linha antiga é desenhada de novo e tem de bater com a da imagem; se não bater, nada muda.
'use strict';
const RUA = /^(av\.?|avenida|rua|r\.|travessa|tv\.?|alameda|al\.|estrada|rodovia|rod\.?|pra[çc]a|beco|viela|quadra|endere[çc]o)\s+\S/i;
const nomeEhEndereco = (nome) => RUA.test(String(nome || '').trim());

const hex = (t) => [...Buffer.from(String(t), 'utf8')].map((b) => `_${b.toString(16).padStart(2, '0')}`).join('');
// texto numa linha só, recortado na tinta
async function desenhar(texto, fonte) {
  const { renderizar } = require('../etiqueta');
  const img = await renderizar(`^XA^CI28^LH0,0^FO10,10^A0N,${fonte},${fonte}^FH^FD${hex(texto)}^FS^XZ`, 800, 80);
  let x0 = img.l, x1 = -1, y0 = img.a, y1 = -1;
  for (let y = 0; y < img.a; y++) for (let x = 0; x < img.l; x++) if (img.bits[y * img.l + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = y; }
  if (x1 < 0) return null;
  const l = x1 - x0 + 1, a = y1 - y0 + 1, bits = new Uint8Array(l * a);
  for (let y = 0; y < a; y++) for (let x = 0; x < l; x++) bits[y * l + x] = img.bits[(y + y0) * img.l + x + x0];
  return { l, a, bits };
}
// estica o desenho para l x a (a etiqueta pode ter sido reduzida para caber na margem)
function esticar(d, l, a) {
  const bits = new Uint8Array(l * a);
  for (let y = 0; y < a; y++) for (let x = 0; x < l; x++) bits[y * l + x] = d.bits[Math.min(d.a - 1, Math.floor((y + 0.5) * d.a / a)) * d.l + Math.min(d.l - 1, Math.floor((x + 0.5) * d.l / l))];
  return { l, a, bits };
}
// parte da tinta de um que cai a até 1 ponto da tinta do outro
function coberto(p, q) {
  let tinta = 0, ok = 0;
  for (let y = 0; y < p.a; y++) for (let x = 0; x < p.l; x++) {
    if (!p.bits[y * p.l + x]) continue;
    tinta++;
    let achou = false;
    for (let j = Math.max(0, y - 1); j <= Math.min(q.a - 1, y + 1) && !achou; j++) for (let i = Math.max(0, x - 1); i <= Math.min(q.l - 1, x + 1); i++) if (q.bits[j * q.l + i]) { achou = true; break; }
    if (achou) ok++;
  }
  return tinta ? ok / tinta : 0;
}
// linhas de texto logo abaixo de cada risco de lado a lado: é onde o Mercado Livre escreve quem recebe
function linhasCandidatas(img) {
  const { l: L, a: A, bits: b } = img;
  const tinta = (y, x0, x1) => { let n = 0; for (let x = x0; x < x1; x++) n += b[y * L + x]; return n; };
  const saida = [];
  for (let r = 1; r < A - 60; r++) {
    if (tinta(r, 0, L) < L * 0.8 || tinta(r + 1, 0, L) >= L * 0.8) continue;
    const meia = Math.floor(L / 2);
    let y0 = r + 1;
    while (y0 < r + 60 && !tinta(y0, 0, meia)) y0++;
    let y1 = y0;
    while (y1 < y0 + 60 && tinta(y1, 0, meia)) y1++;
    if (y1 - y0 < 12 || y1 - y0 > 45) continue;
    const coluna = (x) => { for (let y = y0; y < y1; y++) if (b[y * L + x]) return true; return false; };
    let x0 = 0; while (x0 < L && !coluna(x0)) x0++;
    let x1 = x0; for (let x = x0, vazio = 0; x < L && vazio < 24; x++) { if (coluna(x)) { x1 = x; vazio = 0; } else vazio++; }
    let livre = x1 + 1; while (livre < L && !coluna(livre)) livre++; // até o QR (ou a borda)
    const l = x1 - x0 + 1, a = y1 - y0, bits = new Uint8Array(l * a);
    for (let y = 0; y < a; y++) for (let x = 0; x < l; x++) bits[y * l + x] = b[(y + y0) * L + x + x0];
    saida.push({ x: x0, y: y0, l, a, bits, livre: Math.max(l, Math.min(livre - 16, L - 56) - x0) });
  }
  return saida;
}
const IGUAL = 0.93; // nas duas direções
// devolve a imagem com o nome trocado, ou null quando não dá para trocar com certeza
async function trocarNome(img, { nome, nick, comprador }) {
  const novoNome = String(comprador || '').trim();
  if (!nomeEhEndereco(nome) || !novoNome || nomeEhEndereco(novoNome)) return null;
  const fim = nick ? ` (${nick})` : '';
  const velho = await desenhar(String(nome).trim() + fim, 26);
  if (!velho) return null;
  for (const linha of linhasCandidatas(img)) {
    const v = esticar(velho, linha.l, linha.a);
    if (Math.abs(velho.l / velho.a - linha.l / linha.a) > 3 || coberto(v, linha) < IGUAL || coberto(linha, v) < IGUAL) continue;
    let novo = null;
    for (let f = 34; f >= 18 && !novo; f--) { const n = await desenhar(novoNome + fim, f); if (n && n.l <= linha.livre && n.a <= linha.a + 1) novo = n; }
    if (!novo) return null;
    const bits = Uint8Array.from(img.bits);
    for (let y = linha.y; y < linha.y + linha.a; y++) bits.fill(0, y * img.l + linha.x, y * img.l + linha.x + linha.l);
    for (let y = 0; y < novo.a; y++) for (let x = 0; x < novo.l; x++) if (novo.bits[y * novo.l + x]) bits[(y + linha.y) * img.l + x + linha.x] = 1;
    return { l: img.l, a: img.a, bits };
  }
  return null;
}
module.exports = { nomeEhEndereco, trocarNome };
