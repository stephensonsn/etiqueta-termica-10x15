// Selos de manuseio (FRÁGIL e outros) para a térmica de 203 dpi, só preto, desenhados aqui mesmo.
//
// Pesquisa de 09/12/2026 (Firecrawl local): o padrão de mercado é o pictograma ISO 7000-0621 / ISO 780
// "Frágil, manusear com cuidado": taça com bojo em U, haste fina e base larga, com uma rachadura em
// zigue-zague a partir da borda; o texto "FRÁGIL" vai em caixa alta, sem serifa, em negrito e alto contraste.
// Nenhuma arte de terceiro é copiada: cada pictograma é uma lista de formas (polígonos, elipses, linhas)
// rasterizada a 1 bit no tamanho pedido, com 3 x 3 amostras por ponto para a forma não sair serrilhada.
// O texto sai do motor ZPL local (fonte 0 escalável, com acento), recortado na tinta.
'use strict';
const { renderizar } = require('./etiqueta');

// ---------- formas ----------
// Cada pictograma tem a própria caixa (w x h, em unidades) e uma lista de operações em ordem:
// cor 1 = preto, 0 = branco (apaga o que veio antes). "min" = espessura mínima em pontos, para a
// rachadura e os riscos finos não sumirem no tamanho pequeno (taça de 3 mm = 24 pontos).
const PICTOGRAMAS = {
  fragil: {
    nome: 'Frágil', norma: 'ISO 7000-0621', busca: 'fragil taca vidro quebra cuidado', w: 50, h: 100,
    ops: [
      { t: 'poly', pts: [[2, 0], [48, 0], [48, 30], [2, 30]] },          // bojo: parte reta
      { t: 'elipse', cx: 25, cy: 30, rx: 23, ry: 27, metade: 'baixo' },   // bojo: fundo em U
      { t: 'poly', pts: [[21, 52], [29, 52], [29, 91], [21, 91]] },       // haste
      { t: 'poly', pts: [[21, 89], [29, 89], [44, 93], [44, 100], [6, 100], [6, 93]] }, // base
      { t: 'linha', pts: [[28, -2], [19, 12], [30, 21], [22, 36]], w: 4, min: 1.6, cor: 0 }, // rachadura
    ],
  },
  // 15/12/2026: "Cuidado, frágil" com duas mãos segurando uma caixa (o símbolo comum de manuseio com cuidado).
  // Desenho próprio em formas simples: dedos para cima nas bordas, polegares para dentro, caixa em cubo.
  maos: {
    nome: 'Mãos com caixa', norma: 'Manusear com cuidado', busca: 'maos caixa cuidado fragil manusear segurar', w: 100, h: 100,
    ops: [
      ...[1, -1].flatMap((lado) => {
        const X = (x) => (lado === 1 ? x : 100 - x);
        const P = (pts) => pts.map(([x, y]) => [X(x), y]);
        return [
          { t: 'elipse', cx: X(14), cy: 16, rx: 7, ry: 7 },                                   // ponta dos dedos
          { t: 'poly', pts: P([[7, 16], [21, 16], [23, 56], [9, 62]]) },                       // dedos
          { t: 'poly', pts: P([[9, 58], [23, 52], [30, 66], [44, 76], [46, 100], [28, 100], [24, 86], [12, 74]]) }, // palma e punho
          { t: 'linha', pts: P([[25, 66], [38, 50]]), w: 9 },                                   // polegar
          { t: 'linha', pts: P([[23, 40], [23, 56]]), w: 2.5, min: 1, cor: 0 },                // vão entre dedos e palma
        ];
      }),
      { t: 'poly', pts: [[50, 8], [69, 18], [69, 41], [50, 51], [31, 41], [31, 18]] },          // caixa
      { t: 'linha', pts: [[31, 18], [50, 28], [69, 18]], w: 3, min: 1.2, cor: 0 },             // arestas de cima
      { t: 'linha', pts: [[50, 28], [50, 51]], w: 3, min: 1.2, cor: 0 },                        // aresta da frente
    ],
  },
  cima: {
    nome: 'Este lado para cima', norma: 'ISO 7000-0623', busca: 'este lado para cima setas topo', w: 76, h: 100,
    ops: [
      { t: 'poly', pts: [[0, 92], [76, 92], [76, 100], [0, 100]] },
      { t: 'poly', pts: [[14, 36], [24, 36], [24, 86], [14, 86]] },
      { t: 'poly', pts: [[1, 40], [37, 40], [19, 4]] },
      { t: 'poly', pts: [[52, 36], [62, 36], [62, 86], [52, 86]] },
      { t: 'poly', pts: [[39, 40], [75, 40], [57, 4]] },
    ],
  },
  seco: {
    nome: 'Manter seco', norma: 'ISO 7000-0626', busca: 'manter seco chuva agua guarda-chuva umidade', w: 84, h: 100,
    ops: [
      { t: 'linha', pts: [[14, 1], [10, 11]], w: 4, min: 1.4 },
      { t: 'linha', pts: [[44, 0], [40, 10]], w: 4, min: 1.4 },
      { t: 'linha', pts: [[74, 1], [70, 11]], w: 4, min: 1.4 },
      { t: 'elipse', cx: 42, cy: 50, rx: 40, ry: 34, metade: 'cima' },
      { t: 'elipse', cx: 14, cy: 56, rx: 14, ry: 9, cor: 0 },
      { t: 'elipse', cx: 42, cy: 56, rx: 14, ry: 9, cor: 0 },
      { t: 'elipse', cx: 70, cy: 56, rx: 14, ry: 9, cor: 0 },
      { t: 'poly', pts: [[39, 47], [45, 47], [45, 88], [39, 88]] },
      { t: 'anel', cx: 34, cy: 88, r: 8, w: 6, metade: 'baixo' },
    ],
  },
  empilhar: {
    nome: 'Não empilhar', norma: 'ISO 7000-2402', busca: 'nao empilhar pilha peso caixa', w: 84, h: 100,
    ops: [
      { t: 'poly', pts: [[10, 64], [74, 64], [74, 100], [10, 100]] },
      { t: 'poly', pts: [[16, 10], [68, 10], [68, 54], [16, 54]] },
      { t: 'poly', pts: [[22, 16], [62, 16], [62, 48], [22, 48]], cor: 0 },
      { t: 'linha', pts: [[4, 2], [80, 62]], w: 8, min: 2 },
      { t: 'linha', pts: [[80, 2], [4, 62]], w: 8, min: 2 },
    ],
  },
  sol: {
    nome: 'Proteger do calor', norma: 'ISO 7000-0624', busca: 'proteger do calor sol luz quente derrete', w: 100, h: 100,
    ops: [
      { t: 'elipse', cx: 50, cy: 50, rx: 22, ry: 22 },
      ...Array.from({ length: 8 }, (_, k) => {
        const ang = (k * Math.PI) / 4, c = Math.cos(ang), s = Math.sin(ang);
        return { t: 'linha', pts: [[50 + 31 * c, 50 + 31 * s], [50 + 47 * c, 50 + 47 * s]], w: 8, min: 1.6 };
      }),
    ],
  },
  pecas: {
    nome: 'Peças pequenas', norma: 'Inmetro, menores de 3 anos (Portaria 302/2021)', busca: 'pecas pequenas inmetro brinquedo idade 0-3 anos crianca', w: 100, h: 100,
    ops: [
      { t: 'anel', cx: 50, cy: 50, r: 46, w: 8 },
      { t: 'linha', pts: [[18, 18], [82, 82]], w: 8, min: 2 },
      { t: 'anel', cx: 27, cy: 68, r: 7, w: 4, ry: 10, min: 1.4 },     // "0"
      { t: 'poly', pts: [[38, 66], [46, 66], [46, 70], [38, 70]] },    // "-"
      { t: 'linha', pts: [[50, 58], [60, 58], [54, 66], [60, 70], [58, 77], [50, 78]], w: 4, min: 1.4 }, // "3"
    ],
  },
};

function dentroPoly(pts, x, y) {
  let d = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) d = !d;
  }
  return d;
}
function distSeg(x, y, [x1, y1], [x2, y2]) {
  const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / l2)) : 0;
  return Math.hypot(x - x1 - t * dx, y - y1 - t * dy);
}
function cobre(op, x, y, esc) {
  const meia = (cy) => (op.metade === 'baixo' ? y >= cy : op.metade === 'cima' ? y <= cy : true);
  switch (op.t) {
    case 'poly': return dentroPoly(op.pts, x, y);
    case 'elipse': return meia(op.cy) && ((x - op.cx) / op.rx) ** 2 + ((y - op.cy) / op.ry) ** 2 <= 1;
    case 'anel': {
      const w = Math.max(op.w, (op.min || 0) / esc);
      const rx = op.r, ry = op.ry || op.r;
      const fora = ((x - op.cx) / rx) ** 2 + ((y - op.cy) / ry) ** 2 <= 1;
      const dentro = ((x - op.cx) / (rx - w)) ** 2 + ((y - op.cy) / (ry - w)) ** 2 < 1;
      return meia(op.cy) && fora && !dentro;
    }
    case 'linha': {
      const w = Math.max(op.w, (op.min || 0) / esc) / 2;
      for (let i = 1; i < op.pts.length; i++) if (distSeg(x, y, op.pts[i - 1], op.pts[i]) <= w) return true;
      return false;
    }
    default: return false;
  }
}

// pictograma em 1 bit com altura "alt" pontos ({ l, a, bits }, 1 = preto)
function pictograma(id, alt) {
  const p = PICTOGRAMAS[id];
  if (!p) throw new Error(`pictograma desconhecido: ${id}`);
  const a = Math.max(8, Math.round(alt)), esc = a / p.h, l = Math.max(4, Math.round(p.w * esc));
  const bits = new Uint8Array(l * a);
  const AM = [1 / 6, 1 / 2, 5 / 6];
  for (let py = 0; py < a; py++) {
    for (let px = 0; px < l; px++) {
      let pretos = 0;
      for (const sy of AM) for (const sx of AM) {
        const x = (px + sx) / esc, y = (py + sy) / esc;
        let cor = 0;
        for (const op of p.ops) if (cobre(op, x, y, esc)) cor = op.cor === 0 ? 0 : 1;
        pretos += cor;
      }
      bits[py * l + px] = pretos >= 5 ? 1 : 0;
    }
  }
  return { l, a, bits };
}

// ---------- imagens de 1 bit ----------
function limites(img) {
  let x0 = img.l, y0 = img.a, x1 = -1, y1 = -1;
  for (let y = 0; y < img.a; y++) for (let x = 0; x < img.l; x++) if (img.bits[y * img.l + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}
function recortar(img) {
  const b = limites(img);
  if (!b) return { l: 1, a: 1, bits: new Uint8Array(1) };
  const l = b.x1 - b.x0 + 1, a = b.y1 - b.y0 + 1, bits = new Uint8Array(l * a);
  for (let y = 0; y < a; y++) bits.set(img.bits.subarray((y + b.y0) * img.l + b.x0, (y + b.y0) * img.l + b.x0 + l), y * l);
  return { l, a, bits };
}
// redimensiona por média de área (cada ponto novo = fração de preto da área de origem >= 0,5)
function escalar(img, l2, a2) {
  l2 = Math.max(1, Math.round(l2)); a2 = Math.max(1, Math.round(a2));
  const bits = new Uint8Array(l2 * a2), fx = img.l / l2, fy = img.a / a2;
  for (let y = 0; y < a2; y++) {
    const ya = y * fy, yb = (y + 1) * fy;
    for (let x = 0; x < l2; x++) {
      const xa = x * fx, xb = (x + 1) * fx;
      let s = 0, t = 0;
      for (let sy = Math.floor(ya); sy < Math.ceil(yb) && sy < img.a; sy++) {
        const wy = Math.min(yb, sy + 1) - Math.max(ya, sy);
        for (let sx = Math.floor(xa); sx < Math.ceil(xb) && sx < img.l; sx++) {
          const w = wy * (Math.min(xb, sx + 1) - Math.max(xa, sx));
          t += w; if (img.bits[sy * img.l + sx]) s += w;
        }
      }
      bits[y * l2 + x] = t && s / t >= 0.5 ? 1 : 0;
    }
  }
  return { l: l2, a: a2, bits };
}
function colar(dest, orig, x0, y0) {
  for (let y = 0; y < orig.a; y++) {
    const dy = y + y0; if (dy < 0 || dy >= dest.a) continue;
    for (let x = 0; x < orig.l; x++) {
      const dx = x + x0; if (dx < 0 || dx >= dest.l) continue;
      if (orig.bits[y * orig.l + x]) dest.bits[dy * dest.l + dx] = 1;
    }
  }
}
const vazia = (l, a) => ({ l, a, bits: new Uint8Array(l * a) });
// negrito: engrossa 1 ponto para a direita (o mesmo truque do texto da impressora)
function engrossar(img) {
  const out = { l: img.l + 1, a: img.a, bits: new Uint8Array((img.l + 1) * img.a) };
  for (let y = 0; y < img.a; y++) for (let x = 0; x < img.l; x++) if (img.bits[y * img.l + x]) { out.bits[y * out.l + x] = 1; out.bits[y * out.l + x + 1] = 1; }
  return out;
}

// bitmap vindo do navegador (emoji convertido para 1 bit): { l, a, b64 } com 1 byte por linha de 8 pontos, 1 = preto
function deBase64(item) {
  const l = Math.floor(Number(item.l)), a = Math.floor(Number(item.a));
  if (!(l > 0 && l <= 256 && a > 0 && a <= 256)) throw new Error('imagem do emoji com tamanho inválido');
  const buf = Buffer.from(String(item.b64 || ''), 'base64'), lb = Math.ceil(l / 8);
  if (buf.length < lb * a) throw new Error('imagem do emoji incompleta');
  const bits = new Uint8Array(l * a);
  for (let y = 0; y < a; y++) for (let x = 0; x < l; x++) bits[y * l + x] = (buf[y * lb + (x >> 3)] >> (7 - (x & 7))) & 1;
  return { l, a, bits };
}

// ---------- texto ----------
const cacheTexto = new Map();
async function textoCru(txt, h) {
  const chave = `${h}|${txt}`;
  if (cacheTexto.has(chave)) return cacheTexto.get(chave);
  const limpo = String(txt).replace(/[\^~\\]/g, '').slice(0, 40);
  // folga em cima proporcional à fonte: com 8 pontos fixos o acento (FRÁGIL) saía cortado nas letras grandes
  const topo = Math.ceil(h * 0.4) + 8;
  const larg = Math.min(4000, Math.ceil((limpo.length * h * 1.1 + 40) / 8) * 8), alt = Math.ceil((h * 1.5 + 16 + topo) / 8) * 8;
  const img = recortar(await renderizar(`^XA^CI28^FO8,${topo}^A0N,${h},${h}^FD${limpo}^FS^XZ`, larg, alt));
  if (cacheTexto.size > 200) cacheTexto.clear();
  cacheTexto.set(chave, img);
  return img;
}
// texto com altura de tinta "alt" pontos (maiúsculas: altura da letra; acento entra na conta)
async function texto(txt, alt, negrito = true) {
  if (!String(txt || '').trim()) return null;
  const alvo = Math.max(8, Math.round(alt));
  const t1 = await textoCru(txt, Math.round(alvo * 1.25));
  let img = t1.a === alvo ? t1 : await textoCru(txt, Math.max(8, Math.round(alvo * 1.25 * (alvo / t1.a))));
  if (img.a > alvo) img = escalar(img, (img.l * alvo) / img.a, alvo);
  return negrito && alvo >= 14 ? engrossar(img) : img;
}

// ---------- montagem do selo ----------
// padrao: { itens: [{ tipo: 'picto', id } | { tipo: 'emoji', l, a, b64 }], texto, texto2, tamanhoMm, negrito, posicao,
//           molduraIcone, fundo: 'branco' | 'borda' | 'preto', orientacao: 'vertical' | 'horizontal', preencher }
// posicao: 'esquerda' (ícones à esquerda do texto), 'cima' (ícones em cima) ou 'texto' (só texto)
// caixa: { l, a } em pontos. Tudo é reduzido junto até caber; devolve a imagem recortada na tinta.
// texto em uma ou duas linhas, centralizadas, cada uma com altura de tinta "alt"
async function blocoTexto(linhas, alt, negrito, mesmaLargura = false) {
  let imgs = [];
  for (const t of linhas) { const i = await texto(t, alt, negrito); if (i) imgs.push(i); }
  // preencher: as linhas ficam da mesma largura (a palavra curta cresce), como nas etiquetas de "frágil" do mercado
  if (mesmaLargura && imgs.length > 1) { const lm = Math.max(...imgs.map((i) => i.l)); imgs = imgs.map((i) => (i.l === lm ? i : escalar(i, lm, (i.a * lm) / i.l))); }
  if (!imgs.length) return null;
  if (imgs.length === 1) return imgs[0];
  const entre = Math.max(4, Math.round(alt * 0.28));
  const l = Math.max(...imgs.map((i) => i.l)), a = imgs.reduce((s, i) => s + i.a, 0) + entre * (imgs.length - 1);
  const out = vazia(l, a);
  let y = 0;
  for (const i of imgs) { colar(out, i, Math.round((l - i.l) / 2), y); y += i.a + entre; }
  return out;
}
// ícone dentro de um quadro (15/12/2026, modelo "Cuidado Frágil"): o quadro tem altura h
function iconeEmQuadro(icone, h) {
  const t = Math.max(2, Math.round(h * 0.045)), folga = Math.max(3, Math.round(h * 0.07));
  const dentro = h - 2 * (t + folga);
  const ic = escalar(icone, (icone.l * dentro) / icone.a, dentro);
  const l = Math.max(h, ic.l + 2 * (t + folga));
  const out = vazia(l, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < l; x++) if (y < t || y >= h - t || x < t || x >= l - t) out.bits[y * l + x] = 1;
  colar(out, ic, Math.round((l - ic.l) / 2), t + folga);
  return out;
}
// retângulo de cantos redondos na caixa inteira: 'preto' = cheio com o desenho em branco; 'borda' = contorno
function comFundo(conteudo, caixa, fundo) {
  const { l, a } = caixa, r = Math.round(Math.min(l, a) * 0.08), t = Math.max(3, Math.round(Math.min(l, a) * 0.025));
  const dentroArred = (x, y, m) => {
    const x0 = m, y0 = m, x1 = l - 1 - m, y1 = a - 1 - m, rr = Math.max(0, r - m);
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const cx = x < x0 + rr ? x0 + rr : x > x1 - rr ? x1 - rr : x, cy = y < y0 + rr ? y0 + rr : y > y1 - rr ? y1 - rr : y;
    return (x - cx) ** 2 + (y - cy) ** 2 <= rr * rr;
  };
  const out = vazia(l, a);
  for (let y = 0; y < a; y++) for (let x = 0; x < l; x++) {
    const fora = dentroArred(x, y, 0);
    out.bits[y * l + x] = fundo === 'preto' ? (fora ? 1 : 0) : (fora && !dentroArred(x, y, t) ? 1 : 0);
  }
  const x0 = Math.round((l - conteudo.l) / 2), y0 = Math.round((a - conteudo.a) / 2);
  for (let y = 0; y < conteudo.a; y++) for (let x = 0; x < conteudo.l; x++) {
    if (!conteudo.bits[y * conteudo.l + x]) continue;
    const k = (y + y0) * l + x + x0;
    if (k >= 0 && k < out.bits.length) out.bits[k] = fundo === 'preto' ? 0 : 1;
  }
  return out;
}
// folga entre a borda do fundo e o desenho
const folgaDoFundo = (caixa) => Math.round(Math.min(caixa.l, caixa.a) * 0.09);

// gira 90 graus no sentido horário
function girar(img) {
  const out = vazia(img.a, img.l);
  for (let y = 0; y < img.a; y++) for (let x = 0; x < img.l; x++) if (img.bits[y * img.l + x]) out.bits[x * out.l + (img.a - 1 - y)] = 1;
  return out;
}

// 15/12/2026: orientação (vertical ou horizontal) em qualquer rolo. Na orientação contrária à do papel o selo é
// montado na caixa deitada e girado; "preencher" ocupa a etiqueta inteira, no maior tamanho que couber.
async function montarSelo(padrao, caixa) {
  const deitado = caixa.l > caixa.a;
  const quer = padrao.orientacao === 'horizontal' || padrao.orientacao === 'vertical' ? padrao.orientacao : null;
  if (quer && (quer === 'horizontal') !== deitado) {
    const img = await montarSeloReto({ ...padrao, orientacao: null }, { l: caixa.a, a: caixa.l });
    return img && girar(img);
  }
  return montarSeloReto(padrao, caixa);
}
async function montarSeloReto(padrao, caixa) {
  const fundo = padrao.fundo === 'preto' || padrao.fundo === 'borda' ? padrao.fundo : 'branco';
  if (fundo !== 'branco') {
    const f = folgaDoFundo(caixa);
    const dentro = await montarSeloReto({ ...padrao, fundo: 'branco' }, { l: caixa.l - 2 * f, a: caixa.a - 2 * f });
    return dentro && comFundo(dentro, caixa, fundo);
  }
  const itens = (padrao.posicao === 'texto' ? [] : (padrao.itens || [])).slice(0, 4);
  // preencher numa etiqueta deitada: ícone em cima deixaria sobra dos lados; vai à esquerda do texto
  if (padrao.preencher && padrao.posicao === 'cima' && itens.length && caixa.l > caixa.a * 1.25) padrao = { ...padrao, posicao: 'esquerda' };
  const linhas = [padrao.texto, padrao.texto2].map((t) => String(t || '').trim()).filter(Boolean);
  const txt = linhas.join(' ');
  const nLin = linhas.length || 1, entreLin = (alt) => (nLin > 1 ? Math.max(4, Math.round(alt * 0.28)) * (nLin - 1) : 0);
  const PM = 8, gap = Math.max(4, Math.round(Math.min(caixa.l, caixa.a) * 0.06));
  const desenharIcone = (it, h) => {
    const ic = it.tipo === 'emoji' ? (() => { const e = recortar(deBase64(it)); return escalar(e, (e.l * h) / e.a, h); })() : pictograma(it.id, h);
    return padrao.molduraIcone ? iconeEmQuadro(ic, h) : ic;
  };
  for (let fator = 1; fator > 0.2; fator *= padrao.preencher ? 0.96 : 0.9) {
    // preencher: a letra parte do maior tamanho que a etiqueta comporta (com ícone em cima, ~1/6 da altura por linha)
    const base = padrao.preencher
      ? (itens.length && padrao.posicao === 'cima' ? caixa.a * 0.17 : itens.length ? caixa.a * 0.3 : caixa.a / nLin)
      : Math.max(1.5, Math.min(30, Number(padrao.tamanhoMm) || 4)) * PM;
    let tAlt = txt ? Math.round(base * fator) : 0;
    const tTotal = (h) => (txt ? h * nLin + entreLin(h) : 0);
    let icAlt;
    if (!itens.length) icAlt = 0;
    else if (padrao.posicao === 'cima') icAlt = Math.round((caixa.a - (txt ? tTotal(tAlt) + gap : 0)) * fator);
    else icAlt = Math.round(caixa.a * fator);
    if (padrao.posicao !== 'cima' && tTotal(tAlt) > caixa.a) tAlt = Math.floor((caixa.a - entreLin(tAlt)) / nLin);
    if (txt && tAlt < 8) continue;
    if (itens.length && icAlt < 8) { if (padrao.posicao === 'cima') { tAlt = Math.round(caixa.a * 0.3 / nLin); icAlt = caixa.a - tTotal(tAlt) - gap; } if (icAlt < 8) continue; }
    const icones = itens.map((it) => desenharIcone(it, icAlt));
    const tImg = txt ? await blocoTexto(linhas, tAlt, padrao.negrito !== false, !!padrao.preencher) : null;
    const lIcones = icones.reduce((s, i) => s + i.l, 0) + Math.max(0, icones.length - 1) * gap;
    let l, a;
    if (padrao.posicao === 'cima') { l = Math.max(lIcones, tImg ? tImg.l : 0); a = (icones.length ? icAlt : 0) + (tImg ? tImg.a : 0) + (icones.length && tImg ? gap : 0); }
    else { l = lIcones + (tImg ? tImg.l : 0) + (icones.length && tImg ? gap : 0); a = Math.max(icones.length ? icAlt : 0, tImg ? tImg.a : 0); }
    if (!l || !a) return null;
    if (l > caixa.l || a > caixa.a) continue;
    const out = vazia(l, a);
    if (padrao.posicao === 'cima') {
      let x = Math.round((l - lIcones) / 2);
      for (const i of icones) { colar(out, i, x, 0); x += i.l + gap; }
      if (tImg) colar(out, tImg, Math.round((l - tImg.l) / 2), a - tImg.a);
    } else {
      let x = 0;
      for (const i of icones) { colar(out, i, x, Math.round((a - i.a) / 2)); x += i.l + gap; }
      if (tImg) colar(out, tImg, x, Math.round((a - tImg.a) / 2));
    }
    return out;
  }
  throw new Error('o selo não cabe nesta etiqueta: diminua o texto ou tire um ícone');
}

// Faixa do topo da etiqueta de estoque 35 x 25 mm (decisão do usuário, 09/12): taça de 3 mm + FRÁGIL,
// centralizados acima do nome. A faixa tem 24 pontos (3 mm) e cabe entre o topo (y = 3) e o nome (y = 30).
const FAIXA = { y: 3, a: 24 };
async function faixaEstoque(padrao, larguraPt = 280 - 32) {
  return montarSelo({ ...padrao, posicao: 'esquerda', tamanhoMm: 2.6, negrito: true }, { l: larguraPt, a: FAIXA.a });
}

// ---------- TSPL ----------
// BITMAP x,y,bytes por linha,altura,0,<dados> (bit 0 = preto, como em paraTspl)
function bitmapTspl(img, x, y) {
  const lb = Math.ceil(img.l / 8), dados = Buffer.alloc(lb * img.a, 0xff);
  for (let yy = 0; yy < img.a; yy++) for (let xx = 0; xx < img.l; xx++) if (img.bits[yy * img.l + xx]) dados[yy * lb + (xx >> 3)] &= ~(0x80 >> (xx & 7));
  return `BITMAP ${Math.round(x)},${Math.round(y)},${lb},${img.a},0,` + dados.toString('latin1');
}

// rolos em que o selo sozinho pode sair
const ROLOS = {
  estoque3: { nome: 'Rolo 3 colunas (estoque)', detalhe: '35 x 25 mm, 3 por linha' },
  folha10x15: { nome: '10x15 de entrega', detalhe: 'Folha para recortar, 8 selos de 46 x 30 mm' },
  etiqueta10x15: { nome: '10x15 inteira', detalhe: '1 selo grande por etiqueta, centralizado' },
};
// caixa útil do selo em cada rolo (pontos)
function caixaDoRolo(rolo, medidas = {}) {
  if (rolo === 'folha10x15') return { l: 46 * 8 - 32, a: 30 * 8 - 32 };
  if (rolo === 'etiqueta10x15') return { l: 800 - 96, a: 1200 - 160 }; // 6 mm de margem dos lados, 10 mm em cima e embaixo
  const m = { larguraMm: 35, alturaMm: 25, ...medidas };
  return { l: Math.round(m.larguraMm * 8) - 32, a: Math.round(m.alturaMm * 8) - 32 };
}

// TSPL com "quantidade" selos iguais: no rolo de 3 colunas (linhas de 3) ou na folha 10x15 (8 por folha, marcas de corte)
function tsplSelos(img, quantidade, rolo, medidas = {}) {
  const n = Math.max(1, Math.min(999, Math.floor(Number(quantidade) || 0)));
  const { gradeFolha } = require('./etiqueta');
  const m = { larguraMm: 35, alturaMm: 25, espacoColunasMm: 2.2, margemEsqMm: 1, colunas: 3, gapMm: 2, densidade: 8, velocidade: 4, ...medidas };
  const out = [];
  if (rolo === 'etiqueta10x15') {
    // um selo por etiqueta 10x15, centralizado nos dois eixos
    out.push('\r\n'.repeat(1024) + 'SIZE 100 mm,150 mm', `GAP ${m.gapMm} mm,0 mm`, 'REFERENCE 0,0', 'DIRECTION 0', 'OFFSET 0 mm', `DENSITY ${m.densidade}`, `SPEED ${m.velocidade}`);
    for (let i = 0; i < n; i++) out.push('CLS', bitmapTspl(img, (800 - img.l) / 2, (1200 - img.a) / 2), 'PRINT 1,1');
  } else if (rolo === 'folha10x15') {
    const g = gradeFolha(46, 30), PM = 8;
    const CEL_W = g.celW * PM, CEL_H = g.celH * PM, porFolha = g.cols * g.lins, marca = 3 * PM;
    const ox = Math.round((100 * PM - g.cols * CEL_W) / 2), oy = Math.round((150 * PM - g.lins * CEL_H) / 2);
    out.push('\r\n'.repeat(1024) + 'SIZE 100 mm,150 mm', `GAP ${m.gapMm} mm,0 mm`, 'REFERENCE 0,0', 'DIRECTION 0', 'OFFSET 0 mm', `DENSITY ${m.densidade}`, `SPEED ${m.velocidade}`);
    for (let i = 0; i < n; i += porFolha) {
      out.push('CLS');
      for (let k = 0; k < Math.min(porFolha, n - i); k++) {
        const cx = ox + (k % g.cols) * CEL_W, cy = oy + Math.floor(k / g.cols) * CEL_H;
        for (const [x, y, dx, dy] of [[cx, cy, 1, 1], [cx + CEL_W, cy, -1, 1], [cx, cy + CEL_H, 1, -1], [cx + CEL_W, cy + CEL_H, -1, -1]]) {
          out.push(`BAR ${dx > 0 ? x : x - marca},${dy > 0 ? y : y - 2},${marca},2`, `BAR ${dx > 0 ? x : x - 2},${dy > 0 ? y : y - marca},2,${marca}`);
        }
        out.push(bitmapTspl(img, cx + (CEL_W - img.l) / 2, cy + (CEL_H - img.a) / 2));
      }
      out.push('PRINT 1,1');
    }
  } else {
    const PM = 8, wCol = Math.round(m.larguraMm * PM), hEt = Math.round(m.alturaMm * PM);
    const passo = Math.round((m.larguraMm + m.espacoColunasMm) * PM), x0 = Math.round(m.margemEsqMm * PM);
    const larguraTotalMm = Math.min(108, Math.ceil(m.margemEsqMm + m.colunas * m.larguraMm + (m.colunas - 1) * m.espacoColunasMm));
    const centro = Math.round((larguraTotalMm * PM) / 2) + Math.round((Number(m.deslocXmm) || 0) * PM); void x0; void wCol;
    out.push('\r\n'.repeat(1024) + `SIZE ${larguraTotalMm} mm,${m.alturaMm} mm`, `GAP ${m.gapMm} mm,0 mm`, 'REFERENCE 0,0', 'DIRECTION 0', 'OFFSET 0 mm', `DENSITY ${m.densidade}`, `SPEED ${m.velocidade}`);
    for (let i = 0; i < n; i += m.colunas) {
      out.push('CLS');
      // 15/12/2026: a impressora centraliza a área de impressão (SIZE) no rolo; as colunas saem do centro
      // dela (a do meio no centro, as outras a um passo), não da borda esquerda, que deslocava ~2,5 mm
      for (let c = 0; c < Math.min(m.colunas, n - i); c++) out.push(bitmapTspl(img, Math.max(0, centro + (c - (m.colunas - 1) / 2) * passo - img.l / 2), (hEt - img.a) / 2));
      out.push('PRINT 1,1');
    }
  }
  return Buffer.from(out.join('\r\n') + '\r\n', 'latin1');
}

// ---------- squishy ----------
const ehSquishy = (...textos) => textos.some((t) => /squish/i.test(String(t || '')));
// texto de um ZPL (campos ^FD, com ^FH em hexadecimal decodificado), para achar "squishy" na etiqueta de envio
function textoDoZpl(zpl) {
  const z = String(zpl || '');
  return z.replace(/_([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

// ---------- carimbo na etiqueta de envio 10x15 ----------
// Procura um espaço em branco (com folga de 2 mm em volta e longe das bordas) e cola o selo ali.
// Sem espaço livre, não carimba (nada encavala na etiqueta de envio) e avisa.
function acharEspaco(img, l, a, folga = 16, borda = 40) {
  const L = img.l, A = img.a, S = new Uint32Array((L + 1) * (A + 1));
  for (let y = 0; y < A; y++) { let lin = 0; for (let x = 0; x < L; x++) { lin += img.bits[y * L + x]; S[(y + 1) * (L + 1) + x + 1] = S[y * (L + 1) + x + 1] + lin; } }
  const soma = (x0, y0, x1, y1) => S[y1 * (L + 1) + x1] - S[y0 * (L + 1) + x1] - S[y1 * (L + 1) + x0] + S[y0 * (L + 1) + x0];
  const W = l + 2 * folga, H = a + 2 * folga;
  for (let y = A - borda - H; y >= borda; y -= 8) {
    for (let x = L - borda - W; x >= borda; x -= 8) if (soma(x, y, x + W, y + H) === 0) return { x: x + folga, y: y + folga };
  }
  return null;
}
function carimbar(img, selo) {
  const lugar = acharEspaco(img, selo.l, selo.a);
  if (!lugar) return null;
  const out = { l: img.l, a: img.a, bits: new Uint8Array(img.bits) };
  colar(out, selo, lugar.x, lugar.y);
  return out;
}

module.exports = { PICTOGRAMAS, ROLOS, FAIXA, pictograma, montarSelo, faixaEstoque, bitmapTspl, tsplSelos, caixaDoRolo, ehSquishy, textoDoZpl, acharEspaco, carimbar, recortar, escalar, deBase64, limites };
