// Lê o texto de um pedaço da etiqueta com o leitor do próprio macOS (leitor-texto, local e offline).
// Lê em 4 tamanhos diferentes e só aceita o texto em que pelo menos 3 concordam: endereço lido
// errado é pior do que endereço feio. Sem o leitor (Windows, sem compilador), devolve null.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { PNG } = require('pngjs');

const BIN = path.join(__dirname, '..', '..', 'leitor-texto', 'leitor-texto');
const LIMITE_MS = 60000; // a 1ª leitura depois de ligar o Mac carrega o modelo e demora; as outras levam ~1 s

function pngAmpliado(img, f) {
  const png = new PNG({ width: img.l * f, height: img.a * f });
  for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
    const v = img.bits[Math.floor(y / f) * img.l + Math.floor(x / f)] ? 0 : 255, i = (y * png.width + x) * 4;
    png.data[i] = png.data[i + 1] = png.data[i + 2] = v; png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

// Junta os pedaços que o leitor separou numa mesma linha e ordena de cima para baixo
function emLinhas(pedacos, larg, alt) {
  const linhas = [];
  for (const p of [...pedacos].sort((a, b) => a.y0 - b.y0)) {
    const meio = (p.y0 + p.y1) / 2, ult = linhas[linhas.length - 1];
    if (ult && meio > ult.y0 && meio < ult.y1) ult.p.push(p);
    else linhas.push({ y0: p.y0, y1: p.y1, p: [p] });
  }
  return linhas.map((l) => {
    l.p.sort((a, b) => a.x0 - b.x0);
    return { t: l.p.map((p) => p.t).join(' '), x1: l.p[l.p.length - 1].x1 * larg, y0: l.y0 * alt };
  });
}

const chave = (l) => l.map((x) => x.t.replace(/\s+/g, '')).join('|');
const maioria = (leituras, min = 3) => leituras.find((a) => a.length && leituras.filter((b) => chave(a) === chave(b)).length >= min) || null;

// as 4 leituras, cada uma em linhas; [] se não houver leitor
async function lerLeituras(img, bin = BIN) {
  if (!fs.existsSync(bin)) return [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etiqueta-ler-'));
  try {
    const arqs = [2, 3, 4, 5].map((f) => { const a = path.join(dir, `${f}.png`); fs.writeFileSync(a, pngAmpliado(img, f), { mode: 0o600 }); return a; });
    const txt = await new Promise((ok, erro) => execFile(bin, arqs, { timeout: LIMITE_MS, maxBuffer: 1 << 20 }, (e, s) => (e ? erro(e) : ok(s))));
    return JSON.parse(txt).map((l) => emLinhas(l, img.l, img.a));
  } catch (_) { return []; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const lerTexto = async (img, bin) => maioria(await lerLeituras(img, bin));

module.exports = { lerTexto, lerLeituras, maioria, emLinhas, BIN };
