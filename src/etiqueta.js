// Converte a etiqueta ZPL do Mercado Livre (envio + DACE) em UMA etiqueta 10x15 cm
// e gera o comando TSPL para a impressora térmica. Tudo local: nada sai da máquina.
'use strict';
const ean = require('./ean13');
const { PNG } = require('pngjs');
const { zplToBase64Async } = require('zpl-renderer-js');

const L = 800;          // largura da etiqueta em pontos (100 mm a 203 dpi)
const A = 1200;         // altura da etiqueta em pontos (150 mm)
const ENVIO_L = 832;    // o ZPL do ML passa um pouco de 800; renderiza com folga
const ENVIO_A = 1218;
const LINHAS_MAX = 1198; // 150 mm a 203 dpi
const MX = 36;           // margem lateral de segurança (4,5 mm de cada lado)
const MY = 32;           // margem de cima e de baixo (4 mm)
const UTIL = L - 2 * MX; // largura útil, centralizada

// ---------- utilidades de ZPL ----------
function separarPaginas(zpl) {
  const paginas = [];
  // a Shopee manda a etiqueta como imagem: "~DG<gráfico>" antes do ^XA que a usa
  const re = /((?:~DG[^~^]*)*)\^XA[\s\S]*?\^XZ/g;
  let m;
  while ((m = re.exec(zpl))) {
    // página sem nada para imprimir (só apaga gráfico da memória, ou só comando de controle como o
    // "^XA^MCY^XZ" que o Mercado Livre manda depois de cada etiqueta): não vira etiqueta
    if (!/\^(FD|XG|GF|GB|B[A-Z0-9])/.test(m[0].replace(/\^ID[^\^]*\^FS/, ''))) continue;
    paginas.push(m[0]);
  }
  return paginas;
}
// Página que é só uma imagem pronta (modelo da Shopee): não tem texto para remontar.
// Shopee: "~DG" + "^XG". TikTok Shop: uma página só com "^GFA" (imagem 808 x ~1127), sem texto.
const ehImagemPronta = (pagina) => ((/~DG/.test(pagina) && /\^XG/.test(pagina)) || /\^GF[AB],/.test(pagina)) && !/\^FD/.test(pagina);
const ehTikTok = (pagina) => /\^GF[AB],/.test(pagina) && !/~DG/.test(pagina);

// Decodifica texto de um ^FD com ^FH (ex.: _C3_A7 -> ç)
function decodificarFH(txt) {
  const bytes = [];
  const bruto = Buffer.from(txt, 'utf8');
  for (let i = 0; i < bruto.length; i++) {
    if (bruto[i] === 0x5f && i + 2 < bruto.length + 0 && /^[0-9A-Fa-f]{2}$/.test(bruto.toString('latin1', i + 1, i + 3))) {
      bytes.push(parseInt(bruto.toString('latin1', i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(bruto[i]);
  }
  return Buffer.from(bytes).toString('utf8');
}

// Codifica texto para um ^FD com ^FH (acentos e caracteres de controle viram _XX)
function codificarFH(txt) {
  let s = '';
  for (const b of Buffer.from(String(txt), 'utf8')) {
    if (b < 0x20 || b > 0x7e || b === 0x5f || b === 0x5e || b === 0x7e) s += '_' + b.toString(16).toUpperCase().padStart(2, '0');
    else s += String.fromCharCode(b);
  }
  return s;
}

function camposTexto(pagina) {
  const campos = [];
  const re = /\^FD([\s\S]*?)\^FS/g;
  let m;
  while ((m = re.exec(pagina))) campos.push(decodificarFH(m[1]).trim());
  return campos;
}

// ---------- documento fiscal (2ª página: DACE ou DANFE simplificado) ----------
// Dígito verificador da chave de acesso (módulo 11, pesos 2 a 9 da direita para a esquerda).
function chaveValida(c) {
  if (!/^\d{44}$/.test(c)) return false;
  let soma = 0, peso = 2;
  for (let i = 42; i >= 0; i--) { soma += Number(c[i]) * peso; peso = peso === 9 ? 2 : peso + 1; }
  const r = soma % 11, dv = r < 2 ? 0 : 11 - r;
  return dv === Number(c[43]);
}
// Acha a chave de 44 dígitos mesmo quando vem em grupos ("3526 1170 ...") ou com prefixo de
// código de barras (">;"), em qualquer campo da página; prefere a que passa no dígito verificador.
function acharChave(campos) {
  const candidatas = [];
  for (const c of campos) {
    for (const m of c.matchAll(/\d[\d .\-]{42,80}\d/g)) {
      const d = m[0].replace(/\D/g, '');
      if (d.length === 44) candidatas.push(d);
    }
    const so = c.replace(/^>[;:5]?/, '').replace(/\D/g, '');
    if (so.length === 44) candidatas.push(so);
  }
  return candidatas.find(chaveValida) || candidatas[0] || null;
}

function lerFiscal(pagina) {
  const campos = camposTexto(pagina);
  const tudo = campos.join('\n');
  const chave = acharChave(campos);
  if (!chave) return null;
  const dace = /DACE|DECLARA.{1,6}O AUXILIAR/i.test(tudo);
  const pega = (re) => ((tudo.match(re) || [])[1] || '').trim();
  return {
    titulo: dace ? 'DACE Resumida' : 'Danfe Simplificado',
    numero: pega(/N\S{0,6}\s+(\d[\d.]*)/) || String(parseInt(chave.slice(25, 34), 10)),
    serie: pega(/S.RIE:?\s+(\d+)/i) || String(parseInt(chave.slice(22, 25), 10)),
    emissao: pega(/EMISS.O:?\s*(\d{2}[-\/]\d{2}[-\/]\d{4})/i).replace(/-/g, '/'),
    tipoOp: /(^|\D)0\s*[-–]\s*ENTRADA/i.test(tudo) ? '0 - Entrada' : '1 - Saída',
    chave,
  };
}

// Faixa fiscal no rodapé, no padrão usado no mercado para "etiqueta casada" (PrintFlow, GFA):
//   DANFE SIMPLIFICADO - ETIQUETA   (ou DACE RESUMIDA: uma substitui a outra)
//   1 - Saída | NF: 5 | Série: 1 | Emissão: 17/11/2026
//   [código de barras da chave]
//   3526 1170 0509 ... (chave em grupos de 4)
// compacta: código de barras mais baixo, para envios com topo comprido (J&T, coleta). As barras
// mantêm 2 pontos de largura: só perdem altura, o que não muda a leitura.
function zplFaixaFiscal(f, compacta = false) {
  const altB = compacta ? 56 : 84, yB = 66, yT = yB + altB + 6;
  const titulo = /DACE/i.test(f.titulo) ? 'DACE RESUMIDA' : 'DANFE SIMPLIFICADO - ETIQUETA';
  const info = [f.tipoOp, `NF: ${f.numero}`, `Série: ${f.serie}`, f.emissao ? `Emissão: ${f.emissao}` : ''].filter(Boolean).join(' | ');
  const grupos = f.chave.replace(/(\d{4})(?=\d)/g, '$1 ');
  return ['^XA', '^CI28', '^PW800', '^LH0,0',
    `^FO${MX},0^GB${UTIL},3,3^FS`,
    `^FO${MX},12^A0N,28,28^FB${UTIL},1,0,C^FH^FD${codificarFH(titulo)}^FS`,
    `^FO${MX},40^A0N,22,22^FB${UTIL},1,0,C^FH^FD${codificarFH(info)}^FS`,
    `^FO123,${yB}^BY2,,0^BCN,${altB},N,N,N^FD>;` + f.chave + '^FS',
    `^FO${MX},${yT}^A0N,22,22^FB${UTIL},1,0,C^FD${grupos}^FS`,
    '^XZ'].join('\n');
}

// Reposiciona um ZPL do Mercado Livre para dentro das margens de segurança, centralizado.
// O conteúdo original vai de x=20 até x=800 (passa da etiqueta de 100 mm). Aqui cada posição,
// largura e fonte é reduzida na mesma proporção (cerca de 3,6%), mantendo o alinhamento entre
// os campos. Códigos de barras e QR não mudam de tamanho: só de posição.
function ajustarMargens(zpl, my = MY) {
  const lh = zpl.match(/\^LH(\d+),(\d+)/);
  const lx = lh ? Number(lh[1]) : 0;
  const k = UTIL / 780;
  const esc = (v) => Math.max(1, Math.round(v * k));
  return zpl.replace(/\^LH\d+,\d+/, '^LH0,0').split('^FS').map((seg) => {
    let x = null, dir = null; // dir = borda direita que o campo teria sem o limite da margem
    seg = seg.replace(/\^FO(\d+),(\d+)/, (_, fx, fy) => {
      const natural = MX + (Number(fx) + lx - 5 - 20 + (lx ? 0 : 5)) * k;
      x = Math.max(MX, Math.round(natural));
      dir = (w) => Math.min(L - MX, Math.round(natural + w * k));
      return `^FO${x},${Number(fy) + my}`;
    });
    if (x === null) return seg;
    seg = seg.replace(/\^A0N,(\d+),(\d+)/, (_, h, w) => `^A0N,${esc(h)},${esc(w)}`);
    // quando o início encosta na margem, a largura encolhe para a borda direita ficar no lugar
    // texto centralizado (^FB...,C) mantém a largura proporcional: se a caixa for cortada na borda
    // direita, o centro anda para a esquerda e o texto cai em cima do vizinho (ex.: "CEP:" do Envio Flex)
    const centralizado = /\^FB\d+,\d+,\d+,C/.test(seg);
    seg = seg.replace(/\^FB(\d+)/, (_, w) => `^FB${centralizado ? esc(Number(w)) : Math.max(1, dir(Number(w)) - x)}`);
    seg = seg.replace(/\^GB(\d+),(\d+),(\d+)/, (_, w, h, t) => {
      const w2 = Number(w) <= 4 ? Number(w) : Math.max(1, dir(Number(w)) - x);
      return `^GB${w2},${h},${Math.min(Number(t), Math.max(w2, Number(h)))}`;
    });
    return seg;
  }).join('^FS');
}

// ---------- zona do destinatário, refeita em fluxo ----------
// Lê os textos e o QR da seção "RECEIVER ZONE" do ZPL do Mercado Livre.
function lerDestinatario(pagina) {
  const ini = pagina.search(/\^FX\s+RECEIVER ZONE/);
  if (ini < 0) return null;
  const secao = pagina.slice(ini);
  const qr = (secao.match(/\^BQ[^\^]*\^FD([\s\S]*?)\^FS/) || [])[1];
  const textos = [];
  const re = /\^FO\d+,\d+\^A0N,(\d+),\d+[^\n]*?\^FD([\s\S]*?)\^FS/g;
  let m;
  while ((m = re.exec(secao))) {
    if (/\^FR/.test(m[0])) continue; // caixa "R" em negativo
    textos.push({ fonte: Number(m[1]), bruto: m[2], txt: decodificarFH(m[2]).trim() });
  }
  // o ML repete o rótulo ("Endereço:") antes do texto completo: fica só o completo
  const unicos = textos.filter((t, i) => t.txt && !textos.some((o, j) => j !== i && (o.txt.length > t.txt.length ? o.txt.startsWith(t.txt) : o.txt === t.txt && j < i)));
  const letra = (secao.match(/\^FR\^FD([A-Z0-9]{1,3})\^FS/) || [])[1] || '';
  return { topo: pagina.slice(0, ini) + '^XZ', textos: unicos, qr, letra };
}

// ---------- imagem ----------
// Alguns ZPL (logotipo do vendedor em etiquetas do Mercado Livre) vêm com espaços e quebras de linha
// no meio dos dados de imagem de "^GFA" (ex.: ",,: : : :M01E,"). Impressoras Zebra ignoram, mas o
// desenhista recusa ("invalid byte ' '"): os espaços dentro dos dados do gráfico são removidos.
function limparGraficos(zpl) {
  return zpl.replace(/(\^GF[AB],\d+,\d+,\d+,)([^\^~]*)/g, (_, cab, dados) => cab + dados.replace(/[ \t\r\n]+/g, ''));
}

async function renderizar(zpl, larg, alt) {
  const b64 = await zplToBase64Async(limparGraficos(zpl), larg / 8, alt / 8, 8);
  const png = PNG.sync.read(Buffer.from(b64, 'base64'));
  const bits = new Uint8Array(png.width * png.height);
  for (let i = 0; i < bits.length; i++) {
    const p = i * 4;
    const lum = (png.data[p] * 299 + png.data[p + 1] * 587 + png.data[p + 2] * 114) / 1000;
    bits[i] = png.data[p + 3] > 127 && lum < 128 ? 1 : 0;
  }
  return { l: png.width, a: png.height, bits };
}

// Acha o deslocamento (0..2) que deixa as barras do código alinhadas de 3 em 3 pontos,
// para que a redução a 2/3 transforme cada módulo de 3 pontos em exatamente 2.
function alinhamentoBarras(img) {
  const pontos = [0, 0, 0];
  for (let y = 240; y < 380 && y < img.a; y += 10) {
    for (let x = 1; x < img.l; x++) {
      if (img.bits[y * img.l + x] !== img.bits[y * img.l + x - 1]) pontos[x % 3]++;
    }
  }
  return pontos.indexOf(Math.max(...pontos));
}

// Reduz a 2/3 por média de área (cada ponto de saída cobre 1,5 x 1,5 pontos de origem)
function reduzirDoisTercos(img, desloc) {
  const l = Math.floor(((img.l - desloc) * 2) / 3);
  const a = Math.floor((img.a * 2) / 3);
  const bits = new Uint8Array(l * a);
  const amostra = (i) => (i % 2 === 0 ? [[(i / 2) * 3, 1], [(i / 2) * 3 + 1, 0.5]] : [[((i - 1) / 2) * 3 + 1, 0.5], [((i - 1) / 2) * 3 + 2, 1]]);
  for (let y = 0; y < a; y++) {
    const ys = amostra(y);
    for (let x = 0; x < l; x++) {
      let soma = 0;
      for (const [sy, wy] of ys) {
        if (sy >= img.a) continue;
        for (const [sx0, wx] of amostra(x)) {
          const sx = sx0 + desloc;
          if (sx < img.l && img.bits[sy * img.l + sx]) soma += wy * wx;
        }
      }
      bits[y * l + x] = soma / 2.25 >= 0.34 ? 1 : 0;
    }
  }
  return { l, a, bits };
}

function colar(dest, orig, x0, y0, maxL, maxA) {
  for (let y = 0; y < orig.a && y < maxA; y++) {
    for (let x = 0; x < orig.l && x < maxL; x++) {
      if (orig.bits[y * orig.l + x]) dest.bits[(y + y0) * dest.l + x + x0] = 1;
    }
  }
}

function paraPng(img0) {
  const img = protegerMargem(img0); // a prévia mostra o que sai no papel
  const png = new PNG({ width: img.l, height: img.a });
  for (let i = 0; i < img.bits.length; i++) {
    const v = img.bits[i] ? 0 : 255;
    png.data[i * 4] = png.data[i * 4 + 1] = png.data[i * 4 + 2] = v;
    png.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(png);
}

// Desloca a imagem (em pontos); o que sai da etiqueta é cortado.
function deslocar(img, dx, dy) {
  if (!dx && !dy) return img;
  const bits = new Uint8Array(img.l * img.a);
  for (let y = 0; y < img.a; y++) {
    const ny = y + dy;
    if (ny < 0 || ny >= img.a) continue;
    for (let x = 0; x < img.l; x++) {
      const nx = x + dx;
      if (nx >= 0 && nx < img.l && img.bits[y * img.l + x]) bits[ny * img.l + nx] = 1;
    }
  }
  return { l: img.l, a: img.a, bits };
}

// ---------- margem de segurança lateral ----------
// 02/12/2026: 6 etiquetas do Mercado Livre seguidas saíram com a esquerda cortada. A imagem estava
// certa (margem de ~4 mm dos dois lados); o papel correu de lado na impressora. Para um desvio
// desses não comer dado, o conteúdo é reduzido por igual e centralizado até ficar com `mm` livres de
// cada lado. Códigos de barras lineares NÃO são reduzidos (barras perderiam pontos e o leitor
// falharia): cada faixa de barras é recolocada inteira, no centro do lugar reduzido.
// Idempotente: imagem já dentro da margem volta igual. Arte de borda a borda (régua) fica como está.
const MARGEM_SEGURA_MM = 7;
// Faixas de código de barras: só as colunas das barras (o grupo denso de transições; linhas da
// moldura e textos ao lado ficam de fora) e todas as linhas em que essas colunas se repetem, mesmo
// que ao lado comece um texto (02/12: o "8997" grande da iMile ao lado das barras cortava a faixa
// pela metade e a parte de baixo das barras saía desalinhada; a moldura entrava na faixa e era
// recolocada fora do lugar).
function colunasDeBarras(b, L, y) {
  const trans = [];
  for (let x = 1; x < L; x++) if (b[y * L + x] !== b[y * L + x - 1]) trans.push(x);
  if (trans.length < 40) return null;
  // grupos de transições com vão de até 4,6 módulos (a barra mais larga do Code128 tem 4); a zona de
  // silêncio (10 módulos) separa a barra da moldura e do texto. Módulo = vão típico mais fino (02/12:
  // o código de cima da iMile tem barras grossas e um limite fixo de 18 pontos o partia em pedaços).
  const vaos = trans.slice(1).map((x, i) => x - trans[i]).sort((p, q) => p - q);
  const modulo = vaos[Math.floor(vaos.length * 0.1)] || 1;
  const limite = Math.max(12, Math.ceil(modulo * 4.6));
  let melhor = null, ini = 0;
  for (let i = 1; i <= trans.length; i++) {
    if (i === trans.length || trans[i] - trans[i - 1] > limite) {
      if (i - ini >= 40 && (!melhor || i - ini > melhor.n)) melhor = { n: i - ini, x0: trans[ini], x1: trans[i - 1] - 1 };
      ini = i;
    }
  }
  return melhor;
}
function faixasDeBarras(img) {
  const { l: L, a: A, bits: b } = img;
  const faixas = [];
  const igual = (y, x0, x1) => { for (let x = x0; x <= x1; x++) if (b[y * L + x] !== b[(y - 1) * L + x]) return false; return true; };
  let y = 1;
  while (y < A) {
    const c = colunasDeBarras(b, L, y);
    if (!c || !igual(y, c.x0, c.x1)) { y++; continue; }
    let y0 = y - 1, y1 = y;
    while (y0 > 0 && igual(y0, c.x0, c.x1)) y0--;
    while (y1 + 1 < A && igual(y1 + 1, c.x0, c.x1)) y1++;
    if (y1 - y0 + 1 >= 25) faixas.push({ y0, y1, x0: c.x0, x1: c.x1 });
    y = y1 + 1;
  }
  return faixas;
}
function protegerMargem(img, mm = MARGEM_SEGURA_MM) {
  if (!img || !img.bits || !(mm > 0)) return img;
  const { l: L, a: A, bits: b } = img;
  const m = Math.round(mm * 8);
  let x0 = L, x1 = -1, y0 = A, y1 = -1;
  for (let y = 0; y < A; y++) for (let x = 0; x < L; x++) if (b[y * L + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
  if (x1 < 0) return img; // em branco
  if (x0 >= m && x1 <= L - 1 - m) return img; // já dentro da margem
  if (x0 <= 2 && x1 >= L - 3) return img; // de borda a borda de propósito (régua de calibração)
  const f = Math.min(1, (L - 2 * m) / (x1 - x0 + 1));
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, ncx = (L - 1) / 2;
  const out = new Uint8Array(L * A);
  for (let ny = 0; ny < A; ny++) {
    const sy = Math.round((ny - cy) / f + cy);
    if (sy < 0 || sy >= A) continue;
    for (let nx = 0; nx < L; nx++) {
      const sx = Math.round((nx - ncx) / f + cx);
      if (sx >= 0 && sx < L && b[sy * L + sx]) out[ny * L + nx] = 1;
    }
  }
  // barras: largura original (o leitor depende da largura de cada barra), altura reduzida como o
  // resto (repetir linha iguais não muda a leitura) e centradas no lugar reduzido. Só as colunas
  // das barras, com 4 pontos de zona de silêncio de cada lado, são apagadas e redesenhadas.
  for (const z of faixasDeBarras(img)) {
    const w = z.x1 - z.x0 + 1;
    const dx = Math.round(((z.x0 + z.x1) / 2 - cx) * f + ncx - (w - 1) / 2);
    if (dx < 0 || dx + w > L) continue;
    // mesmas linhas que a redução usou para a faixa (mesma conta): nenhuma lasca de barra reduzida
    // sobra em cima ou embaixo
    const ny0 = Math.floor((z.y0 - cy) * f + cy) - 2, ny1 = Math.ceil((z.y1 - cy) * f + cy) + 2;
    const a0 = Math.max(0, dx - 4), a1 = Math.min(L, dx + w + 4);
    for (let ny = Math.max(0, ny0); ny <= Math.min(A - 1, ny1); ny++) {
      const sy = Math.round((ny - cy) / f + cy);
      if (sy < z.y0 - 2 || sy > z.y1 + 2) continue;
      out.fill(0, ny * L + a0, ny * L + a1);
      if (sy < z.y0 || sy > z.y1) continue; // borda de 1-2 linhas da barra original: só apaga (lasca deslocada)
      for (let x = 0; x < w; x++) if (b[z.y0 * L + z.x0 + x]) out[ny * L + dx + x] = 1;
    }
  }
  return { l: L, a: A, bits: out };
}

// Comando TSPL (bit 0 = ponto preto). Cabeçalho igual ao do driver oficial (rastertodlabel).
// calib: deslocXmm, deslocYmm, densidade, velocidade, gapMm, offsetMm,
//        faixaLinhas (0 = imagem inteira num comando; N = fatias de N linhas), crlfInicial
// A impressora perde o começo de cada trabalho (primeiro pacote USB). Linhas vazias na frente
// garantem que o que se perde é enchimento, e não o comando SIZE.
const PREAMBULO = '\r\n'.repeat(1024);
function paraTspl(img0, calib = {}, copias = 1) {
  const c = { deslocXmm: 0, deslocYmm: 0, densidade: 6, velocidade: 8, gapMm: 2, offsetMm: 2, faixaLinhas: 0, crlfInicial: true, ...calib };
  const img = deslocar(protegerMargem(img0, c.margemSeguraMm), Math.round(c.deslocXmm * 8), Math.round(c.deslocYmm * 8));
  const lb = Math.ceil(img.l / 8);
  const alt = Math.min(img.a, LINHAS_MAX);
  const dados = Buffer.alloc(lb * alt, 0xff);
  for (let y = 0; y < alt; y++) {
    for (let x = 0; x < img.l; x++) {
      if (img.bits[y * img.l + x]) dados[y * lb + (x >> 3)] &= ~(0x80 >> (x & 7));
    }
  }
  const partes = [Buffer.from(
    `${c.crlfInicial ? PREAMBULO : ''}SIZE 100 mm,150 mm\r\nREFERENCE 0 ,0 \r\nDIRECTION 0\r\nGAP ${c.gapMm} mm,0 mm\r\nOFFSET ${c.offsetMm} mm\r\nDENSITY ${c.densidade}\r\nSPEED ${c.velocidade}\r\nCLS\r\n`, 'latin1')];
  const passo = c.faixaLinhas > 0 ? c.faixaLinhas : alt;
  for (let y = 0; y < alt; y += passo) {
    const n = Math.min(passo, alt - y);
    partes.push(Buffer.from(`BITMAP 0,${y},${lb},${n},1,`, 'latin1'), dados.subarray(y * lb, (y + n) * lb), Buffer.from('\r\n', 'latin1'));
  }
  partes.push(Buffer.from(`PRINT 1,${copias}\r\n`, 'latin1'));
  return Buffer.concat(partes);
}

// Versão compacta do mesmo comando: manda só as faixas que têm tinta, recortadas na largura.
// A imagem impressa é idêntica; o volume cai bastante, o que importa no Bluetooth de baixo consumo.
function paraTsplCompacto(img0, calib = {}, copias = 1) {
  const c = { deslocXmm: 0, deslocYmm: 0, densidade: 6, velocidade: 8, gapMm: 2, offsetMm: 2, ...calib };
  const img = deslocar(protegerMargem(img0, c.margemSeguraMm), Math.round(c.deslocXmm * 8), Math.round(c.deslocYmm * 8));
  const lb = Math.ceil(img.l / 8);
  const alt = Math.min(img.a, LINHAS_MAX);
  const partes = [Buffer.from(`\r\n\r\nSIZE 100 mm,150 mm\r\nREFERENCE 0 ,0 \r\nDIRECTION 0\r\nGAP ${c.gapMm} mm,0 mm\r\nOFFSET ${c.offsetMm} mm\r\nDENSITY ${c.densidade}\r\nSPEED ${c.velocidade}\r\nCLS\r\n`, 'latin1')];
  const FAIXA = 16;
  for (let y = 0; y < alt; y += FAIXA) {
    const n = Math.min(FAIXA, alt - y);
    let b0 = lb, b1 = -1;
    const linhas = [];
    for (let yy = y; yy < y + n; yy++) {
      const linha = Buffer.alloc(lb, 0xff);
      for (let x = 0; x < img.l; x++) {
        if (img.bits[yy * img.l + x]) { linha[x >> 3] &= ~(0x80 >> (x & 7)); if ((x >> 3) < b0) b0 = x >> 3; if ((x >> 3) > b1) b1 = x >> 3; }
      }
      linhas.push(linha);
    }
    if (b1 < 0) continue; // faixa toda em branco
    partes.push(Buffer.from(`BITMAP ${b0 * 8},${y},${b1 - b0 + 1},${n},1,`, 'latin1'), ...linhas.map((l) => l.subarray(b0, b1 + 1)), Buffer.from('\r\n', 'latin1'));
  }
  partes.push(Buffer.from(`PRINT 1,${copias}\r\n`, 'latin1'));
  return Buffer.concat(partes);
}

// Versão comprimida: a imagem inteira num BITMAP modo 3 (zlib), que a OIA-8370-B aceita (testado
// em 18/11/2026). Fica de 5 a 10 vezes menor que a compacta, o que no Bluetooth (cerca de 10 KB/s)
// derruba o tempo por etiqueta de 6-8 s para cerca de 1 s. Mesma imagem, mesmo cabeçalho.
function paraTsplZlib(img0, calib = {}, copias = 1) {
  const c = { deslocXmm: 0, deslocYmm: 0, densidade: 6, velocidade: 8, gapMm: 2, offsetMm: 2, faixaZlib: 96, ...calib };
  const img = deslocar(protegerMargem(img0, c.margemSeguraMm), Math.round(c.deslocXmm * 8), Math.round(c.deslocYmm * 8));
  const lb = Math.ceil(img.l / 8);
  const alt = Math.min(img.a, LINHAS_MAX);
  const partes = [Buffer.from(`\r\n\r\nSIZE 100 mm,150 mm\r\nREFERENCE 0 ,0 \r\nDIRECTION 0\r\nGAP ${c.gapMm} mm,0 mm\r\nOFFSET ${c.offsetMm} mm\r\nDENSITY ${c.densidade}\r\nSPEED ${c.velocidade}\r\nCLS\r\n`, 'latin1')];
  // a etiqueta inteira (120 KB descomprimida) não cabe na memória de descompressão da impressora:
  // vai em faixas de até 96 linhas (cerca de 10 KB cada), recortadas na largura e sem as faixas em branco
  for (let y = 0; y < alt; y += c.faixaZlib) {
    const n = Math.min(c.faixaZlib, alt - y);
    let b0 = lb, b1 = -1;
    for (let yy = y; yy < y + n; yy++) for (let x = 0; x < img.l; x++) if (img.bits[yy * img.l + x]) { const b = x >> 3; if (b < b0) b0 = b; if (b > b1) b1 = b; }
    if (b1 < 0) continue;
    const w = b1 - b0 + 1, dados = Buffer.alloc(w * n, 0xff); // TSPL: bit 0 = preto
    for (let yy = 0; yy < n; yy++) for (let x = b0 * 8; x < (b1 + 1) * 8 && x < img.l; x++) if (img.bits[(y + yy) * img.l + x]) dados[yy * w + ((x >> 3) - b0)] &= ~(0x80 >> (x & 7));
    const z = require('zlib').deflateSync(dados, { level: 9 });
    partes.push(Buffer.from(`BITMAP ${b0 * 8},${y},${w},${n},3,${z.length},`, 'latin1'), z, Buffer.from('\r\n', 'latin1'));
  }
  partes.push(Buffer.from(`PRINT 1,${copias}\r\n`, 'latin1'));
  return Buffer.concat(partes);
}

// Etiqueta de régua: moldura na borda, linhas a cada 10 mm e marcas de canto.
// Serve para ver no papel onde a impressão começa e o que está sendo cortado.
async function etiquetaRegua() {
  const z = ['^XA', '^CI28', '^PW800', '^LL1200', '^LH0,0', '^FO0,0^GB800,1198,3^FS'];
  for (let mm = 10; mm < 150; mm += 10) {
    const y = mm * 8;
    z.push(`^FO0,${y}^GB800,${mm % 50 === 0 ? 3 : 1},${mm % 50 === 0 ? 3 : 1}^FS`);
    z.push(`^FO12,${y + 6}^A0N,22,22^FD${mm} mm do topo^FS`);
    z.push(`^FO640,${y + 6}^A0N,22,22^FD${mm} mm^FS`);
  }
  for (let mm = 10; mm < 100; mm += 10) {
    const x = mm * 8;
    z.push(`^FO${x},0^GB1,60,1^FS`, `^FO${x + 4},34^A0N,20,20^FD${mm}^FS`);
    z.push(`^FO${x},1138^GB1,60,1^FS`);
  }
  z.push('^FO250,8^A0N,24,24^FDTOPO  |  largura em mm^FS');
  z.push('^FO200,600^GB400,60,60^FS', '^FO200,614^A0N,36,36^FB400,1,0,C^FR^FDCENTRO 50 x 75^FS');
  z.push('^FO250,1150^A0N,30,30^FDFIM DA ETIQUETA 150 mm^FS', '^XZ');
  return renderizar(z.join('\n'), L, A);
}

// ---------- montagem ----------
const linhaTemPreto = (img, y) => { const o = y * img.l; for (let x = 0; x < img.l; x++) if (img.bits[o + x]) return true; return false; };
function ultimaLinha(img) { for (let y = img.a - 1; y >= 0; y--) if (linhaTemPreto(img, y)) return y; return -1; }
function recortar(img, altura) { return { l: img.l, a: altura, bits: img.bits.slice(0, img.l * altura) }; }
function limites(img) { // caixa que contém o preto
  let x0 = img.l, x1 = -1, y1 = ultimaLinha(img);
  for (let y = 0; y <= y1; y++) for (let x = 0; x < img.l; x++) if (img.bits[y * img.l + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
  return { x0, x1, y1 };
}
// Empilha imagens de mesma largura com um espaço entre elas
function empilhar(imgs, espaco) {
  const a = imgs.reduce((t, i) => t + i.a + espaco, 0);
  const out = { l: L, a, bits: new Uint8Array(L * a) };
  let y = 0;
  for (const i of imgs) { colar(out, i, 0, y, L, i.a); y += i.a + espaco; }
  return out;
}
// Encolhe as faixas em branco maiores que "maximo" linhas
function apertar(img, maximo) {
  const linhas = [];
  let brancas = 0, comecou = false; // a margem de cima (antes do primeiro preto) não é apertada
  for (let y = 0; y < img.a; y++) {
    if (linhaTemPreto(img, y)) { brancas = 0; comecou = true; linhas.push(y); } else if (!comecou || ++brancas <= maximo) linhas.push(y);
  }
  const out = { l: img.l, a: linhas.length, bits: new Uint8Array(img.l * linhas.length) };
  linhas.forEach((y, i) => out.bits.set(img.bits.subarray(y * img.l, (y + 1) * img.l), i * img.l));
  return out;
}
// Tira o branco que sobra em cima, deixando exatamente a margem de segurança
function ancorarTopo(img) {
  let y0 = 0;
  while (y0 < img.a && !linhaTemPreto(img, y0)) y0++;
  const corte = Math.max(0, y0 - MY);
  return { l: img.l, a: img.a - corte, bits: img.bits.slice(corte * img.l) };
}
const bloco = (corpo, alt = 420) => renderizar(`^XA^CI28^PW800^LH0,0\n${corpo}\n^XZ`, L, alt);

// Texto em negativo dentro de caixa preta (canal "21", "XSP10"): a letra do renderizador é mais
// larga que a da Zebra e o número encostava na borda. Aqui o texto é medido e, se preciso,
// estreitado para caber com folga, e fica centralizado na caixa nas duas direções.
async function ajustarCaixas(zpl) {
  const re = /\^FO(\d+),(\d+)\^GB(\d+),(\d+),(\d+)\^FS(\s*(?:\^FX[^\n]*\n\s*)?)\^FO(\d+),(\d+)\^A0N,(\d+),(\d+)\^FB(\d+),1,0,C\^FR((?:\^FH)?)\^FD([^\^]*)\^FS/g;
  const trocas = [];
  let m;
  while ((m = re.exec(zpl))) {
    const [tudo, bx, by, bw, bh, bt, meio, , , fh, fw, , h, txt] = m;
    if (Number(bt) < Math.min(Number(bw), Number(bh)) / 2) continue; // só caixa cheia
    // folga mínima: 12% da largura de cada lado e a tinta ocupa no máximo 68% da altura da caixa
    const folga = Math.max(8, Math.round(Number(bw) * 0.12));
    const medir = async (fa, fl) => {
      const img = await bloco(`^FO20,20^A0N,${fa},${fl}${h}^FD${txt}^FS`, 300);
      const lim = limites(img);
      let y0 = 0; while (y0 < img.a && !linhaTemPreto(img, y0)) y0++;
      return { larg: lim.x1 - lim.x0 + 1, alt: lim.y1 - y0 + 1, y0 };
    };
    let fa = Number(fh), fl = Number(fw);
    let md = await medir(fa, fl);
    const fator = Math.min(1, (Number(bw) - 2 * folga) / md.larg, (Number(bh) * 0.68) / md.alt);
    if (fator < 1) {
      fa = Math.max(10, Math.floor(fa * fator)); fl = Math.max(10, Math.floor(fl * fator));
      md = await medir(fa, fl);
    }
    const ty = Number(by) + Math.round((Number(bh) - md.alt) / 2) - (md.y0 - 20);
    trocas.push([tudo, `^FO${bx},${by}^GB${bw},${bh},${bt}^FS${meio}^FO${bx},${ty}^A0N,${fa},${fl}^FB${bw},1,0,C^FR${h}^FD${txt}^FS`]);
  }
  for (const [de, para] of trocas) zpl = zpl.replace(de, para);
  return zpl;
}

// Layout conjunto no modelo do Mercado Livre, com blocos fixos:
//   TOPO   (fixo em cima)  : etiqueta de envio original, dentro das margens
//   MEIO   (flexível)      : destinatário; se o texto crescer, a letra diminui até caber
//   RODAPÉ (fixo embaixo)  : faixa fiscal (DACE/DANFE) com a chave em código de barras
// Nada passa das margens e nenhum bloco invade o outro.
const FONTE_MIN = 20;      // 2,5 mm: menor letra aceita no destinatário
const ESPACO_TOPO = 18;    // espaço em branco máximo entre as partes do topo

async function zonaDestinatario(d, reducao) {
  const fonte = (f) => Math.max(FONTE_MIN, f - reducao);
  // QR e letra encostados na margem direita
  const qr0 = await bloco(`^FO500,2^BQN,2,6^FD${d.qr}^FS`);
  const l0 = limites(qr0);
  const qx = 500 + (L - MX - 1 - l0.x1);
  const lq = { x0: l0.x0 + qx - 500, larg: l0.x1 - l0.x0 + 1, y1: l0.y1 };
  const dir = await bloco(`^FO${qx},2^BQN,2,6^FD${d.qr}^FS` + (d.letra
    ? `\n^FO${lq.x0},${lq.y1 + 12}^GB${lq.larg},36,36^FS\n^FO${lq.x0},${lq.y1 + 16}^A0N,34,34^FB${lq.larg},1,0,C^FR^FD${d.letra}^FS` : ''));
  const largEsq = lq.x0 - 24 - MX; // coluna de texto: da margem até o QR, com respiro
  const colEsq = [], largos = [];
  for (const t of d.textos) {
    const comp = /^Complemento/i.test(t.txt);
    const f = fonte(t.fonte);
    const img = await bloco(`^FO${MX},2^A0N,${f},${f}^FB${comp ? UTIL : largEsq},8,0,L^FH^FD${t.bruto}^FS`);
    (comp ? largos : colEsq).push(recortar(img, ultimaLinha(img) + 1));
  }
  const esq = empilhar(colEsq, 12);
  const altDir = ultimaLinha(dir) + 1;
  const alt = Math.max(esq.a, altDir);
  const lado = { l: L, a: alt, bits: new Uint8Array(L * alt) };
  colar(lado, esq, 0, 0, L, esq.a); colar(lado, dir, 0, 0, L, altDir);
  const tudo = empilhar([lado, ...largos], 12);
  return recortar(tudo, ultimaLinha(tudo) + 1);
}

// Encolhe uma imagem só na vertical, até a altura pedida, sem perder linhas finas (cada linha
// nova é o "ou" das linhas de origem que caem nela). A margem de cima (MY) não encolhe.
function encolherAltura(img, alturaNova) {
  if (alturaNova >= img.a) return img;
  const fixo = Math.min(MY, img.a), resto = img.a - fixo, novoResto = alturaNova - fixo;
  const out = { l: img.l, a: alturaNova, bits: new Uint8Array(img.l * alturaNova) };
  out.bits.set(img.bits.subarray(0, fixo * img.l));
  for (let y = 0; y < novoResto; y++) {
    const de = fixo + Math.floor(y * resto / novoResto), ate = fixo + Math.max(Math.floor((y + 1) * resto / novoResto), Math.floor(y * resto / novoResto) + 1);
    const base = (fixo + y) * img.l;
    for (let s = de; s < ate && s < img.a; s++) {
      const o = s * img.l;
      for (let x = 0; x < img.l; x++) if (img.bits[o + x]) out.bits[base + x] = 1;
    }
  }
  return out;
}

// Junção para modelos sem a "RECEIVER ZONE" (ex.: Envio Flex, com o QR no meio): o envio é
// desenhado inteiro e só os espaços em branco entre as linhas são apertados até a faixa fiscal
// caber embaixo. Nada é encolhido, porque o QR está no meio do desenho.
async function montarConjuntaGenerica(pagEnvio, fiscal) {
  const env0 = ancorarTopo(await renderizar(ajustarMargens(await ajustarCaixas(alinharCep(pagEnvio))), L, ENVIO_A));
  const base = recortar(env0, ultimaLinha(env0) + 1);
  for (const compacta of [false, true]) {
    const fx0 = await bloco(zplFaixaFiscal(fiscal, compacta), 260);
    const faixa = recortar(fx0, ultimaLinha(fx0) + 1);
    const yFaixa = LINHAS_MAX - MY - faixa.a;
    for (const aperto of [40, 24, 16, 12, 8, 6]) {
      const env = apertar(base, aperto);
      if (env.a + 10 > yFaixa) continue;
      const folha = { l: L, a: A, bits: new Uint8Array(L * A) };
      colar(folha, env, 0, 0, L, env.a);
      colar(folha, faixa, 0, yFaixa, L, faixa.a);
      return folha;
    }
  }
  return null;
}

// "CEP:" pequeno ao lado do número grande (Envio Flex): o ML põe os dois pelo topo, e o rótulo fica
// "voando" acima do número. Alinha o rótulo pela base do número.
function alinharCep(zpl) {
  // o campo do rótulo não pode atravessar outro ^FS/^FO: o ZPL do Envio Turbo vem numa linha só e
  // a busca pegava o primeiro texto da etiqueta (nome do vendedor) e o jogava em cima do CEP (04/12/2026)
  return zpl.replace(/\^FO(\d+),(\d+)(\^A0N,(\d+),\d+(?:\^(?!FS|FO)[^^]*)*?\^FD\s*CEP:\s*\^FS)([\s\S]{0,40}?)\^FO(\d+),(\d+)\^A0N,(\d+)/,
    (_, x1, y1, resto1, h1, meio, x2, y2, h2) => `^FO${x1},${Number(y2) + Math.round((Number(h2) - Number(h1)) * 0.85)}${resto1}${meio}^FO${x2},${y2}^A0N,${h2}`);
}

async function montarConjunta(pagEnvio, fiscal) {
  const d = lerDestinatario(pagEnvio);
  if (!d || !d.qr) return montarConjuntaGenerica(pagEnvio, fiscal);
  const topo0 = ancorarTopo(await renderizar(ajustarMargens(await ajustarCaixas(d.topo)), L, ENVIO_A));
  // Ordem do que se abre mão, do menos ao mais visível: 1) espaço em branco do topo;
  // 2) letra do destinatário; 3) altura do código de barras da chave (faixa compacta).
  // O código de barras do envio, o QR e a chave inteira nunca encolhem.
  for (const compacta of [false, true]) {
    const fx0 = await bloco(zplFaixaFiscal(fiscal, compacta), 260);
    const faixa = recortar(fx0, ultimaLinha(fx0) + 1);
    const yFaixa = LINHAS_MAX - MY - faixa.a;
    for (let reducao = 0; reducao <= 8; reducao += 2) {
      const zona = await zonaDestinatario(d, reducao);
      for (const aperto of [ESPACO_TOPO, 12, 8, 4]) {
        const topo = apertar(recortar(topo0, ultimaLinha(topo0) + 1), aperto);
        const sobra = yFaixa - 10 - (topo.a + 10) - zona.a;
        if (sobra < 0) continue;
        const folha = { l: L, a: A, bits: new Uint8Array(L * A) };
        colar(folha, topo, 0, 0, L, topo.a);
        colar(folha, zona, 0, topo.a + 10 + Math.floor(sobra / 2), L, zona.a); // centralizado no espaço do meio
        colar(folha, faixa, 0, yFaixa, L, faixa.a);
        return folha;
      }
    }
  }
  // Último recurso, para tudo sair numa etiqueta só: encolhe o TOPO só na altura. O topo não tem
  // QR; os códigos de barras são lidos na horizontal, então perder altura não muda a leitura
  // (a largura das barras fica igual). Cada linha nova junta as linhas de origem com "ou", para
  // linhas finas de caixas não sumirem. Abaixo de 60% a letra fica ruim: aí sai separado.
  const fx0 = await bloco(zplFaixaFiscal(fiscal, true), 260);
  const faixa = recortar(fx0, ultimaLinha(fx0) + 1);
  const yFaixa = LINHAS_MAX - MY - faixa.a;
  const zona = await zonaDestinatario(d, 8);
  const topo = apertar(recortar(topo0, ultimaLinha(topo0) + 1), 4);
  const cabe = yFaixa - 20 - zona.a;
  if (cabe >= topo.a * 0.6) {
    const baixo = encolherAltura(topo, cabe);
    const folha = { l: L, a: A, bits: new Uint8Array(L * A) };
    colar(folha, baixo, 0, 0, L, baixo.a);
    colar(folha, zona, 0, baixo.a + 10, L, zona.a);
    colar(folha, faixa, 0, yFaixa, L, faixa.a);
    return folha;
  }
  return null; // nem assim coube: quem chamou imprime separado
}

// Encaixa uma etiqueta que já vem como imagem (816 x 1218 na Shopee) na área de 800 x 1198,
// sem redimensionar (para não estragar os códigos de barras): centraliza e corta só as sobras das bordas.
async function encaixarImagem(pagina) {
  // tamanho da imagem: "~DG<nome>,<total>,<bytes por linha>," (Shopee) ou "^GFA,<comp>,<total>,<bytes por linha>," (TikTok)
  const gf = pagina.match(/\^GF[AB],\d+,(\d+),(\d+),/);
  const larg = gf ? Number(gf[2]) * 8 : Number((pagina.match(/~DG[^,]*,\d+,(\d+),/) || [])[1] || 102) * 8;
  const total = gf ? Number(gf[1]) : Number((pagina.match(/~DG[^,]*,(\d+),\d+,/) || [])[1] || 0);
  const alt = total && larg ? Math.ceil(total / (larg / 8)) : ENVIO_A;
  const img = await renderizar(pagina, larg, alt);
  const lim = limites(img);
  let y0 = 0; while (y0 < img.a && !linhaTemPreto(img, y0)) y0++;
  const largTinta0 = lim.x1 - lim.x0 + 1, altTinta0 = lim.y1 - y0 + 1;
  // 15/12/2026: a Shopee manda 816 de largura e a área tem 800: cortar as sobras tirava a margem do código
  // de barras da direita. Agora, se a tinta não cabe com 2 mm de folga de cada lado (ou na altura), a
  // imagem inteira é reduzida na mesma proporção e centralizada; o que já cabe segue sem redimensionar.
  const FOLGA = 16;
  const esc = Math.min(1, (L - 2 * FOLGA) / largTinta0, (LINHAS_MAX - 2 * MY) / altTinta0);
  const largTinta = Math.round(largTinta0 * esc), altTinta = Math.round(altTinta0 * esc);
  const dx = Math.round((L - largTinta) / 2);
  const dy = altTinta <= LINHAS_MAX - 2 * MY ? MY : Math.round((LINHAS_MAX - altTinta) / 2);
  const folha = { l: L, a: A, bits: new Uint8Array(L * A) };
  for (let ny = 0; ny < altTinta; ny++) {
    const y = y0 + Math.min(altTinta0 - 1, Math.floor(ny / esc)); const oy = ny + dy; if (oy < 0 || oy >= LINHAS_MAX) continue;
    for (let nx = 0; nx < largTinta; nx++) {
      const x = lim.x0 + Math.min(largTinta0 - 1, Math.floor(nx / esc)); const ox = nx + dx; if (ox < 0 || ox >= L) continue;
      if (img.bits[y * img.l + x]) folha.bits[oy * L + ox] = 1;
    }
  }
  return folha;
}

// Shopee (15/12/2026): a etiqueta vem como uma imagem de 816 x 1218. Reduzir para caber deixava a letra
// pequena e estragava QR e códigos; cortar a sobra tirava a margem do código da direita. Aqui a imagem fica
// no tamanho original: só as linhas horizontais (que vão de borda a borda) passam da área e são aparadas.
// O conteúdo (colunas com texto ou código) é centralizado com 2 mm de folga. Em cima do código de barras
// do rastreio, o número vira "AA1234" pequeno + "56789" grande + "BR" pequeno: os 5 últimos dígitos para
// conferir na separação, como no Mercado Livre. Fora do desenho esperado, devolve null (sai como antes).
async function encaixarShopee(pagina) {
  const larg = Number((pagina.match(/~DG[^,]*,\d+,(\d+),/) || [])[1] || 0) * 8;
  const total = Number((pagina.match(/~DG[^,]*,(\d+),\d+,/) || [])[1] || 0);
  if (!larg || !total) return null;
  let img = await renderizar(pagina, larg, Math.ceil(total / (larg / 8)));
  let FOLGA = 16;
  // colunas de conteúdo: tinta fora das linhas horizontais longas (trechos de mais de 300 pontos seguidos)
  const conteudo = new Uint8Array(img.l);
  for (let y = 0; y < img.a; y++) {
    const o = y * img.l;
    for (let x = 0; x < img.l;) {
      if (!img.bits[o + x]) { x++; continue; }
      let f = x; while (f < img.l && img.bits[o + f]) f++;
      if (f - x <= 300) for (let k = x; k < f; k++) conteudo[k] = 1;
      x = f;
    }
  }
  let c0 = conteudo.indexOf(1), c1 = conteudo.lastIndexOf(1);
  // folga igual dos dois lados: até 2 mm, no mínimo 1 mm (o conteúdo da Shopee tem ~770 de 800)
  FOLGA = Math.max(8, Math.min(16, Math.floor((L - (c1 - c0 + 1)) / 2)));
  let y0 = 0; while (y0 < img.a && !linhaTemPreto(img, y0)) y0++;
  let y1 = img.a - 1; while (y1 > y0 && !linhaTemPreto(img, y1)) y1--;
  if (c0 < 0 || c1 - c0 + 1 > L - 2 * FOLGA || y1 - y0 + 1 > LINHAS_MAX - 2 * MY) return null;
  // rastreio dos Correios no código de barras de cima, e a linha do número logo acima dele
  const codigos = require('./code128').lerCodigos(img);
  const cod = codigos.find((c) => /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(c.texto));
  let troca = null;
  if (cod) {
    const tinta = (y) => { let n = 0; for (let x = cod.x0; x <= cod.x1; x++) n += img.bits[y * img.l + x]; return n; };
    const cheio = (cod.x1 - cod.x0) * 0.3;
    let y = cod.y0 - 1; while (y > 0 && tinta(y) > cheio) y--; // sobe pelas barras
    while (y > 0 && !tinta(y)) y--;
    const tFim = y; while (y > 0 && tinta(y)) y--;
    const tIni = y + 1;
    // linha de cima ("SEDEX", "PAC"): copiada da própria imagem e posta na mesma linha do rastreio
    let y2 = tIni - 1; while (y2 > 0 && !tinta(y2)) y2--;
    const sFim = y2; while (y2 > 0 && tinta(y2)) y2--;
    const sIni = y2 + 1;
    let acima = sIni - 1; while (acima > 0 && !tinta(acima)) acima--; // fim do que vem antes (ID, contrato)
    const base = cod.y0 - 6, topo = Math.max(acima + 6, sIni - 14), alt = base - topo;
    if (tFim - tIni >= 8 && tFim - tIni <= 34 && sFim - sIni >= 6 && sFim - sIni <= 30 && alt >= 40) {
      let sx0 = img.l, sx1 = -1;
      for (let yy = sIni; yy <= sFim; yy++) for (let x = cod.x0; x <= cod.x1; x++) if (img.bits[yy * img.l + x]) { sx0 = Math.min(sx0, x); sx1 = Math.max(sx1, x); }
      const servico = { l: sx1 - sx0 + 1, a: sFim - sIni + 1, bits: new Uint8Array((sx1 - sx0 + 1) * (sFim - sIni + 1)) };
      for (let yy = 0; yy < servico.a; yy++) for (let x = 0; x < servico.l; x++) servico.bits[yy * servico.l + x] = img.bits[(yy + sIni) * img.l + x + sx0];
      const t = cod.texto, dig = t.slice(2, 11);
      const partes = [[t.slice(0, 2) + dig.slice(0, 4), 28], [dig.slice(4), Math.min(58, alt)], [t.slice(11), 28]];
      const imgs = [servico];
      for (const [txt, hh] of partes) {
        const b = await bloco(`^FO0,0^A0N,${hh},${Math.round(hh * 0.92)}^FD${txt}^FS`, hh + 20);
        const lim = limites(b); if (lim.x1 < 0) { imgs.length = 0; break; }
        let tt = 0; while (tt < lim.y1 && !linhaTemPreto(b, tt)) tt++;
        const l = lim.x1 - lim.x0 + 1, a = lim.y1 - tt + 1, bits = new Uint8Array(l * a);
        for (let yy = 0; yy < a; yy++) for (let x = 0; x < l; x++) bits[yy * l + x] = b.bits[(yy + tt) * b.l + x + lim.x0];
        imgs.push({ l, a, bits });
      }
      if (imgs.length === 4 && imgs[2].a <= alt) troca = { imgs, apagar: [sIni, tFim], base, x0: cod.x0, x1: cod.x1 };
    }
  }
  // 17/12/2026: letra maior (textos lidos e reescritos; códigos copiados ponto a ponto). Não deu: segue igual.
  if (troca) try {
    const alt = Math.max(...troca.imgs.map((im) => im.a)), esps = [28, 8, 8];
    const larg = troca.imgs.reduce((n, im) => n + im.l, 0) + esps.reduce((n, e) => n + e, 0);
    const linhaR = { l: larg, a: alt, bits: new Uint8Array(larg * alt) };
    let x = 0; troca.imgs.forEach((im, k) => { colar(linhaR, im, x, alt - im.a, im.l, im.a); x += im.l + (esps[k] || 0); });
    const novo = await redesenharShopee(img, cod, linhaR, { codigos });
    if (novo) return { img: novo.img, rastreio: cod.texto, pedido: novo.pedido, letraGrande: true };
  } catch (_) { /* sai no tamanho original */ }
  // 17/12/2026: mais espaço para escrever no Recebedor e na Assinatura, e o DESTINATÁRIO mais para baixo
  if (cod) { const ab = abrirAssinaturaShopee(img, cod, LINHAS_MAX - 2 * MY - (y1 - y0 + 1)); if (ab) { img = ab; y1 = img.a - 1; while (y1 > y0 && !linhaTemPreto(img, y1)) y1--; } }
  const dx = Math.round((L - (c1 - c0 + 1)) / 2) - c0;
  const dy = Math.round((LINHAS_MAX - (y1 - y0 + 1)) / 2) - y0; // centraliza na altura também
  const folha = { l: L, a: A, bits: new Uint8Array(L * A) };
  for (let y = y0; y <= y1; y++) {
    const ny = y + dy; if (ny < 0 || ny >= LINHAS_MAX) continue;
    for (let x = 0; x < img.l; x++) {
      const nx = x + dx; if (nx < FOLGA || nx >= L - FOLGA) continue;
      if (img.bits[y * img.l + x]) folha.bits[ny * L + nx] = 1;
    }
  }
  if (troca) {
    // apaga o número pequeno (na largura do código e um pouco além) e escreve o novo na mesma linha de base
    for (let y = troca.apagar[0] - 2; y <= troca.apagar[1] + 2; y++) { const ny = y + dy; folha.bits.fill(0, ny * L + Math.max(FOLGA, troca.x0 + dx - 40), ny * L + Math.min(L - FOLGA, troca.x1 + dx + 40)); }
    const esps = [28, 8, 8], larg2 = troca.imgs.reduce((n, im) => n + im.l, 0) + esps.reduce((n, e) => n + e, 0);
    let x = Math.round((troca.x0 + troca.x1) / 2 + dx - larg2 / 2);
    const base = troca.base + dy;
    troca.imgs.forEach((im, k) => { colar(folha, im, x, base - im.a + 1, im.l, im.a); x += im.l + (esps[k] || 0); });
  }
  // 17/12/2026: número do pedido ("ID pedido", acima do rastreio), para a Separação ligar o pedido da planilha
  // ao rastreio da etiqueta. Lido no computador; sem leitor ou sem 3 leituras iguais, fica vazio.
  let pedido = '';
  if (cod) try {
    const y0p = Math.max(0, cod.y0 - 130), y1p = Math.max(y0p + 1, cod.y0 - 50), x1p = Math.min(img.l, 320);
    const r = { l: x1p, a: y1p - y0p, bits: new Uint8Array(x1p * (y1p - y0p)) };
    for (let y = 0; y < r.a; y++) r.bits.set(img.bits.subarray((y0p + y) * img.l, (y0p + y) * img.l + x1p), y * r.l);
    pedido = pedidoShopee(await require('./endereco/leitor').lerLeituras(r));
  } catch (_) { pedido = ''; }
  return { img: folha, rastreio: cod ? cod.texto : '', pedido };
}

// Shopee no tamanho original: entre o código de barras do rastreio e a linha do DESTINATÁRIO ficam duas
// linhas de texto (Recebedor; Assinatura e Documento), coladas. Abre `sobra` pontos em branco (até 90, ~11 mm):
// acima de cada uma (é onde se escreve, sobre a linha) e antes do DESTINATÁRIO. Pura; fora do desenho
// esperado (sem as duas linhas), devolve null e nada muda. Só mexe abaixo do código de barras.
function abrirAssinaturaShopee(img, cod, sobra) {
  const extra = Math.min(90, Math.floor(sobra));
  if (extra < 24) return null;
  const preto = (y) => img.bits.subarray(y * img.l, (y + 1) * img.l).some(Boolean);
  let yDest = -1; // primeira linha que vai de borda a borda (mais de 700 pontos seguidos) abaixo do código
  for (let y = cod.y1 + 1; y < img.a && yDest < 0; y++) {
    let run = 0; for (let x = 0; x < img.l; x++) { if (img.bits[y * img.l + x]) { if (++run > 700) { yDest = y; break; } } else run = 0; }
  }
  if (yDest < 0 || yDest - cod.y1 > 120) return null;
  let yIni = cod.y1 + 1; while (yIni < yDest && preto(yIni)) yIni++; // pé das barras
  const faixas = []; // linhas de texto entre o código e a linha do destinatário (rótulo + linha de escrever)
  for (let y = yIni; y < yDest; y++) {
    if (!preto(y)) continue;
    if (faixas.length && y - faixas[faixas.length - 1].y1 <= 6) faixas[faixas.length - 1].y1 = y; else faixas.push({ y0: y, y1: y });
  }
  if (faixas.length !== 2) return null;
  const a = Math.round(extra * 0.4), b = Math.round(extra * 0.4), c = extra - a - b;
  const cortes = [[faixas[0].y0, a], [faixas[1].y0, b], [yDest - 1, c]];
  const out = { l: img.l, a: img.a + extra, bits: new Uint8Array(img.l * (img.a + extra)) };
  let de = 0, para = 0;
  for (const [y, n] of cortes) { out.bits.set(img.bits.subarray(de * img.l, y * img.l), para * img.l); para += y - de + n; de = y; }
  out.bits.set(img.bits.subarray(de * img.l), para * img.l);
  return out;
}

// Número do pedido da Shopee (6 dígitos da data + 8 letras ou dígitos), aceito só se 3 das 4 leituras concordam
function pedidoShopee(leituras) {
  const achados = (leituras || []).map((ls) => ((ls || []).map((l) => l.t).join(' ').toUpperCase().match(/\b(\d{6}[0-9A-Z]{8})\b/) || [])[1]).filter(Boolean);
  return achados.find((x) => achados.filter((y) => y === x).length >= 3) || '';
}

// TikTok Shop no padrão "etiqueta casada" do Mercado Livre: a etiqueta da iMile já traz a chave da
// NF-e em código de barras no rodapé. A chave é lida da imagem e o rodapé vira a faixa fiscal
// (DANFE SIMPLIFICADO - ETIQUETA, 1 - Saída | NF | Série, código de barras e chave em grupos de 4).
// Sem chave legível, devolve null e a etiqueta sai como veio.
async function casarTikTok(folha) {
  const { lerCodigos } = require('./code128');
  const cod = lerCodigos(folha).find((c) => chaveValida(c.texto));
  if (!cod || cod.y0 < folha.a / 2) return null; // só a etiqueta de envio tem a chave no rodapé
  const chave = cod.texto;
  const fiscal = { titulo: 'Danfe Simplificado', numero: String(parseInt(chave.slice(25, 34), 10)), serie: String(parseInt(chave.slice(22, 25), 10)), emissao: '', tipoOp: '1 - Saída', chave };
  const corte = Math.max(0, cod.y0 - 22); // acima da linha que separa o código da chave
  for (const compacta of [false, true]) {
    const fx0 = await bloco(zplFaixaFiscal(fiscal, compacta), 260);
    const faixa = recortar(fx0, ultimaLinha(fx0) + 1);
    const yFaixa = LINHAS_MAX - MY - faixa.a;
    if (corte + 6 > yFaixa) continue;
    const out = { l: L, a: A, bits: new Uint8Array(L * A) };
    out.bits.set(folha.bits.subarray(0, corte * L));
    // fecha a moldura da etiqueta da iMile onde ela foi cortada
    let xa = -1, xb = -1;
    for (let x = 0; x < L; x++) if (folha.bits[(corte - 1) * L + x]) { if (xa < 0) xa = x; xb = x; }
    if (xa >= 0 && xb - xa > L / 2) for (let y = corte - 2; y < corte; y++) for (let x = xa; x <= xb; x++) out.bits[y * L + x] = 1;
    colar(out, faixa, 0, yFaixa, L, faixa.a);
    return { img: out, chave, numero: fiscal.numero, serie: fiscal.serie };
  }
  return null;
}

// Endereço do TikTok no padrão do Mercado Livre: src/endereco/ (padrao.js, leitor.js e tiktok.js)
const { linhasEndereco: textoEndereco } = require('./endereco/padrao');
const { redesenharShopee } = require('./endereco/shopee')({ bloco, ultimaLinha, limites, colar, codificarFH, L, A, LINHAS_MAX, MY });
const { registrarEnderecosTikTok, caixaEnderecoTikTok, reescreverEnderecoTikTok, destacarFinalTikTok } = require('./endereco/tiktok')({ bloco, ultimaLinha, recortar, limites, colar, codificarFH, linhasLongas, chaveValida });

// Faixas de linhas com tinta, separadas por linhas em branco: [[y0, y1], ...]
function faixasDeTinta(img) {
  const out = []; let ini = -1;
  for (let y = 0; y < img.a; y++) {
    const tem = linhaTemPreto(img, y);
    if (tem && ini < 0) ini = y;
    if (!tem && ini >= 0) { out.push([ini, y - 1]); ini = -1; }
  }
  if (ini >= 0) out.push([ini, img.a - 1]);
  return out;
}
// linhas horizontais longas (molduras), para achar onde cortar a etiqueta da iMile
function linhasLongas(img, min = 500) {
  const ys = [];
  for (let y = 0; y < img.a; y++) {
    let run = 0, maior = 0;
    for (let x = 0; x < img.l; x++) { if (img.bits[y * img.l + x]) { run++; if (run > maior) maior = run; } else run = 0; }
    if (maior >= min) ys.push(y);
  }
  return ys;
}
// recorta as linhas [y0, y1] de uma imagem
function linhas(img, y0, y1) { return { l: img.l, a: y1 - y0 + 1, bits: img.bits.slice(y0 * img.l, (y1 + 1) * img.l) }; }

// TikTok com o DANFE simplificado completo: etiqueta da iMile até a caixa "Qntd | Peso | D2D" (o
// bloco de baixo repete o código de rastreio do topo) + título + emissão/tipo/série/número +
// código de barras e chave + protocolo, emitente e destinatário, copiados do DANFE do TikTok.
// "danfe" é a página de NF-e do mesmo pacote (mesma posição no lote). Se não couber, null.
async function casarTikTokCompleto(folha, danfes) {
  // aceita uma página ou a lista do lote: usa a que tem o código de barras desta chave
  for (const d of [].concat(danfes || [])) {
    const r = await casarComDanfe(folha, d);
    if (r) return r;
  }
  return null;
}
async function casarComDanfe(folha, danfe) {
  const { lerCodigos } = require('./code128');
  const cod = lerCodigos(folha).find((c) => chaveValida(c.texto));
  if (!cod || cod.y0 < folha.a / 2 || !danfe) return null;
  const chave = cod.texto;
  // corte: última moldura horizontal antes do bloco de baixo (código de rastreio repetido)
  const molduras = linhasLongas(folha).filter((y) => y < cod.y0 - 120);
  if (!molduras.length) return null;
  const corte = molduras[molduras.length - 1] + 1;
  // DANFE: título, linha da chave, emissão/número, código de barras da chave, protocolo..destinatário
  const fx = faixasDeTinta(danfe);
  const barra = fx.find(([a, b]) => b - a > 60 && a < danfe.a / 2); // código de barras da chave
  if (!barra) return null;
  // trava: o código de barras do DANFE tem que ser o desta chave (senão é de outro pacote)
  const { confereCodigo } = require('./code128');
  if (confereCodigo(danfe, barra[0], barra[1], chave) < 0.97) return null;
  const antes = fx.filter(([a, b]) => b < barra[0] && b - a > 4); // título, chave em texto, emissão, número
  if (antes.length < 3) return null;
  const blocoA = { y0: antes[2][0], y1: antes[antes.length - 1][1] }; // emissão/tipo/série + número
  let fimB = barra[1];
  for (const [a, b] of fx) { if (a <= barra[1]) continue; if (a - fimB > 150) break; fimB = b; } // até o destinatário
  const imgA = apertar(linhas(danfe, blocoA.y0, blocoA.y1), 4);
  const imgB = apertar(linhas(danfe, barra[1] + 1, fimB), 4);
  const tit0 = await bloco(`^FO${MX},0^GB${UTIL},3,3^FS\n^FO${MX},10^A0N,28,28^FB${UTIL},1,0,C^FH^FD${codificarFH('DANFE SIMPLIFICADO - ETIQUETA')}^FS`, 60);
  const tit = recortar(tit0, ultimaLinha(tit0) + 1);
  for (const altB of [64, 48]) {
    const bc0 = await bloco(`^FO123,0^BY2,,0^BCN,${altB},N,N,N^FD>;${chave}^FS\n^FO${MX},${altB + 4}^A0N,22,22^FB${UTIL},1,0,C^FD${chave.replace(/(\d{4})(?=\d)/g, '$1 ')}^FS`, 160);
    const bc = recortar(bc0, ultimaLinha(bc0) + 1);
    const pecas = [tit, imgA, bc, imgB];
    const total = pecas.reduce((t, p) => t + p.a, 0) + 6 * pecas.length;
    if (corte + total > LINHAS_MAX - MY) continue;
    const out = { l: L, a: A, bits: new Uint8Array(L * A) };
    out.bits.set(folha.bits.subarray(0, corte * L));
    let y = corte + 6;
    for (const p of pecas) { colar(out, p, 0, y, L, p.a); y += p.a + 6; }
    return { img: out, chave, numero: String(parseInt(chave.slice(25, 34), 10)), serie: String(parseInt(chave.slice(22, 25), 10)) };
  }
  return null;
}

// "Nome do destinatário (USUARIO)": o campo logo antes de "Endereço:" na etiqueta do Mercado Livre
const camposZpl = (pagina) => [...pagina.matchAll(/\^FD([^^]*)\^FS/g)].map((m) => Buffer.from(m[1].replace(/(?:_[0-9A-Fa-f]{2})+/g, (h) => `\u0000${Buffer.from(h.replace(/_/g, ''), 'hex').toString('utf8')}`).replace(/\u0000/g, '')).toString('utf8').trim());
function nomeMercadoLivre(pagina) {
  const campos = camposZpl(pagina);
  // Flex/Turbo: "Destinatario: Nome (USUARIO)"; o campo antes de "Endereço:" ali é RESIDENCIAL/COMERCIAL
  const dest = campos.find((c) => /^Destinat.rio:\s*\S/i.test(c));
  if (dest) return dest.replace(/^Destinat.rio:\s*/i, '').replace(/\s*\([^)]*\)\s*$/, '').slice(0, 80);
  const i = campos.findIndex((c) => /^Endere.o:/i.test(c));
  const n = i > 0 ? campos[i - 1].replace(/\s*\([^)]*\)\s*$/, '').slice(0, 80) : '';
  return /^(RESIDENCIAL|COMERCIAL)$/i.test(n) ? '' : n;
}
// modalidade do envio do Mercado Livre que vai no tipo da fila: Turbo, Flex ou nada (Mercado Envios comum)
function modalidadeMercadoLivre(pagina) {
  const campos = camposZpl(pagina);
  if (campos.some((c) => /^Envio Turbo$/i.test(c))) return 'Turbo';
  if (campos.some((c) => /\bFlex\b/i.test(c) || /^(RESIDENCIAL|COMERCIAL)$/i.test(c))) return 'Flex';
  return '';
}

// Recebe o ZPL completo de UM envio (1 ou 2 páginas) e devolve as etiquetas 10x15 prontas.
// modo 'junto'  : envio + faixa fiscal na mesma etiqueta, no modelo do Mercado Livre (padrão)
// modo 'cheio'  : cada página numa etiqueta inteira
async function montar(zpl, modo = 'junto', opcoes = {}) {
  const paginas = separarPaginas(zpl);
  if (!paginas.length) throw new Error('Nenhuma etiqueta ZPL (^XA...^XZ) encontrada');
  if (ehImagemPronta(paginas[0])) {
    // Shopee: a etiqueta já vem como imagem completa, com a DACE resumida no rodapé
    const saidaImg = [];
    for (const p of paginas) {
      const h = require('crypto').createHash('sha1').update(p).digest('hex').slice(0, 6);
      if (ehTikTok(p)) {
        let img = await encaixarImagem(p);
        // endereço na ordem certa (rua e número antes do complemento), com os dados que a extensão mandou
        const end = await reescreverEnderecoTikTok(img, { esperarMs: opcoes.esperarEnderecoMs || 0 });
        if (end.img) img = end.img;
        // final do rastreio grande embaixo do código de barras, como no Mercado Livre (conferência)
        try { const r = end.rastreio || (require('./code128').lerCodigos(img).find((c) => /^\d{10,20}$/.test(c.texto) && !chaveValida(c.texto)) || {}).texto; const f = await destacarFinalTikTok(img, r); if (f) img = f; } catch (_) { /* sai como veio */ }
        const aviso = end.img ? `endereço no padrão do Mercado Livre (rastreio ${end.rastreio}; fonte: ${end.fonte}; letra ${end.escala.end})` : `endereço como veio do TikTok: ${end.motivo}`;
        const casada = modo !== 'junto' ? null : ((opcoes.danfes && await casarTikTokCompleto(img, opcoes.danfes)) || await casarTikTok(img));
        saidaImg.push(casada
          ? { id: 'TikTok NF ' + casada.numero, tipo: 'envio + Danfe (TikTok)', img: casada.img, chave: casada.chave, aviso, rastreio: end.rastreio, nome: end.nome, semExtensao: end.fonte !== 'extensão' }
          : { id: 'TikTok ' + h, tipo: 'TikTok Shop', img, aviso, rastreio: end.rastreio, nome: end.nome, semExtensao: end.fonte !== 'extensão' });
      } else {
        // 15/12/2026: Shopee no tamanho original (letra, QR e códigos sem reduzir) e final do rastreio grande
        let img = null, rastreio = '', pedido = '';
        try { const r = await encaixarShopee(p); if (r) ({ img, rastreio, pedido } = r); } catch (_) { img = null; }
        saidaImg.push({ id: 'Shopee ' + h, tipo: 'envio + DACE (Shopee)', img: img || await encaixarImagem(p), ...(rastreio ? { rastreio } : {}), ...(pedido ? { pedido } : {}) });
      }
    }
    return saidaImg;
  }
  const id = (paginas[0].match(/"id":"(\d+)"/) || [])[1] || '';
  const fiscal = paginas[1] ? lerFiscal(paginas[1]) : null;
  const nome = nomeMercadoLivre(paginas[0]);
  const modalidade = modalidadeMercadoLivre(paginas[0]);
  const comModalidade = (t) => (modalidade ? t.replace(/^envio/, `envio ${modalidade}`) : t);
  const despachar = ((paginas[0].match(/\^FD\s*(Despachar:[^^]*)\^FS/i) || [])[1] || '').trim().slice(0, 80);
  if (modo === 'junto' && fiscal) {
    // o envio traz "NF:" vazio quando a nota é do vendedor: preenche com o número do documento fiscal
    const envioComNf = paginas[0].replace(/(\^FD\s*NF:)\s*(\^FS)/, `$1 ${fiscal.numero}$2`);
    const folha = await montarConjunta(envioComNf, fiscal);
    if (folha) {
      const saida = [{ id, tipo: comModalidade(`envio + ${fiscal.titulo.split(' ')[0]}`), img: folha, nome, despachar }];
      for (const extra of paginas.slice(2)) saida.push({ id, tipo: 'extra', img: await renderizar(extra, L, A) });
      return saida;
    }
  }
  const saida = [];
  for (const [i, p] of paginas.entries()) {
    // a página fiscal original já tem moldura própria até a borda: entra sem margem extra em cima
    const img0 = i === 0 ? ancorarTopo(await renderizar(ajustarMargens(await ajustarCaixas(alinharCep(p))), L, ENVIO_A)) : await renderizar(ajustarMargens(p, 0), L, ENVIO_A);
    // a página original do ML passa de 150 mm: aperta os espaços em branco até caber com margem
    let img = recortar(img0, ultimaLinha(img0) + 1);
    for (let g = 40; img.a > LINHAS_MAX - MY && g >= 4; g -= 2) img = apertar(recortar(img0, ultimaLinha(img0) + 1), g);
    const folha = { l: L, a: A, bits: new Uint8Array(L * A) };
    colar(folha, img, 0, 0, L, A);
    saida.push({ id, tipo: i === 0 ? comModalidade('envio') : 'fiscal', img: folha, nome, despachar });
  }
  return saida;
}

// Separa um arquivo com vários envios (cada envio = etiqueta com QR "id" + página fiscal seguinte)
function separarEnvios(zpl) {
  const paginas = separarPaginas(zpl);
  const envios = [];
  for (const p of paginas) {
    if (/"id":"\d+"/.test(p) || ehImagemPronta(p) || !envios.length) envios.push(p);
    else envios[envios.length - 1] += p;
  }
  return envios;
}

// Etiquetas de produto (SKU) em rolo de várias colunas, com comandos nativos da impressora.
//
// Medido na foto da impressão de 17/11 (rolo 34 x 23 mm, 3 colunas):
//  - cada coluna saía ~2,5 mm mais à esquerda que a anterior: o código somava só a largura da
//    etiqueta (34 mm) e esquecia o espaço entre as colunas do rolo. A 3ª coluna perdia o começo
//    do texto ("ERDE", "OSA", "10001"). Agora cada coluna começa em largura + espaço entre colunas.
//  - o número aparecia duas vezes, um deles por cima das barras: os parâmetros do BARCODE estavam
//    fora de ordem (o "2" que devia ser a largura da barra virou "texto legível centralizado").
//  - "810001" não é um EAN-13 válido (precisa de 13 dígitos); o código de barras certo para
//    números curtos é o Code 128.
//  - texto alinhado à esquerda ficava torto entre as colunas: agora cada linha é centralizada pela
//    largura real da fonte da impressora.
// Fontes internas TSPL (largura x altura do caractere, em pontos): "1" 8x12, "2" 12x20, "3" 16x24.
const FONTE_TSPL = { 1: [8, 12], 2: [12, 20], 3: [16, 24], 4: [24, 32] };

// Largura do Code 128 em módulos: início (11) + símbolos (11 cada) + verificador (11) + fim (13).
// Só dígitos em quantidade par usa o subconjunto C (2 dígitos por símbolo).
function modulosCode128(txt) {
  const simbolos = /^\d+$/.test(txt) && txt.length % 2 === 0 ? txt.length / 2 : txt.length;
  return 11 + simbolos * 11 + 11 + 13;
}

// posições verticais da etiqueta de produto, em pontos, para 25 mm de altura (200 pontos)
const LAYOUT_SKU = { nome: 30, cor: 52, barras: 80, altBarras: 58, codigo: 142, sku: 166 };

// Etiqueta de produto do Mercado Livre Full, na mesma ordem da etiqueta que o ML entrega (foto oficial
// em centrodefornecedores.mercadolivre.com.br/ajuda/54155, "A etiqueta deve ser legível"):
// barras no topo, Código ML grande e em negrito, título em até 2 linhas, variação em negrito e "SKU: ...".
// Texto alinhado à esquerda, como no original. Posições em pontos para 25 mm (200 pontos).
const LAYOUT_FULL = { barras: 10, altBarras: 60, codigo: 76, titulo1: 106, titulo2: 120, variacao: 136, sku: 158 };
// Etiqueta 60 x 40 mm (tamanho 6x4 do download do ML), em pontos de 203 dpi: barras de 3 pontos por módulo
// (0,375 mm), código em fonte 4 e texto em fonte 2, com folga entre as linhas. Usada na folha 10 x 15.
const LAYOUT_FULL_G = { barras: 16, altBarras: 100, codigo: 128, titulo1: 172, titulo2: 198, variacao: 228, sku: 258 };
// Etiqueta 46 x 30 mm (folha 10 x 15 em 2 colunas, 8 por folha): barras de 2 pontos mais altas, código em
// fonte 4 e texto em fonte 2, com pelo menos 6 pontos entre as linhas.
const LAYOUT_FULL_M = { barras: 8, altBarras: 70, codigo: 86, titulo1: 126, titulo2: 152, variacao: 180, sku: 208 };
// quantas etiquetas cabem numa folha 10 x 15 (célula = etiqueta + 6 mm para as marcas de corte)
function gradeFolha(larguraMm, alturaMm) {
  const celW = larguraMm + (larguraMm >= 60 ? 6 : larguraMm >= 46 ? 3 : 8), celH = alturaMm + (alturaMm >= 40 ? 6 : alturaMm >= 30 ? 5 : 4);
  return { celW, celH, cols: Math.max(1, Math.floor(100 / celW)), lins: Math.max(1, Math.floor(150 / celH)) };
}

function paraTsplSku(etiquetas, opts = {}) {
  const {
    larguraMm = 35, alturaMm = 25, colunas = 3,
    espacoColunasMm = 2.2,   // espaço entre uma etiqueta e a do lado, no rolo
    margemEsqMm = 1,         // da borda do rolo até a 1ª coluna
    gapMm = 2, densidade = 8, velocidade = 4,
  } = opts;
  if (!Array.isArray(etiquetas) || !etiquetas.length) throw new Error('lista de etiquetas vazia');
  const PM = 8; // pontos por mm (203 dpi)
  const wCol = Math.round(larguraMm * PM);
  const passo = Math.round((larguraMm + espacoColunasMm) * PM);
  const x0 = Math.round(margemEsqMm * PM);
  const hEt = Math.round(alturaMm * PM);
  const larguraTotalMm = Math.min(108, Math.ceil(margemEsqMm + colunas * larguraMm + (colunas - 1) * espacoColunasMm));
  const limpar = (t, max) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/["\\]/g, '').toUpperCase().slice(0, max);

  // texto centralizado; reduz a ampliação até caber, e corta se ainda assim não couber
  const texto = (cmds, col, y, fonte, txt, mult = 1) => {
    const [cw] = FONTE_TSPL[fonte];
    const util = wCol - 2 * 16; // 2 mm de folga de cada lado
    while (mult > 1 && txt.length * cw * mult > util) mult--;
    const max = Math.floor(util / (cw * mult));
    const t = txt.slice(0, max);
    const x = col + Math.max(16, Math.round((wCol - t.length * cw * mult) / 2));
    cmds.push(`TEXT ${x},${y},"${fonte}",0,${mult},${mult},"${t}"`);
  };

  // layout vertical para 25 mm (200 pontos), com folga em cima e embaixo; a prévia da tela usa
  // os mesmos números (LAYOUT_SKU), para o que aparece na tela ser o que sai no papel
  const esc = hEt / 200;
  const Y = {}; for (const [k, v] of Object.entries(LAYOUT_SKU)) Y[k] = Math.round(v * esc);

  // etiqueta Full: sem passar para maiúsculas (o ML mantém o título como no anúncio), só sem acento
  const limparFull = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '').trim();
  const FY = {}; for (const [k, v] of Object.entries(LAYOUT_FULL)) FY[k] = Math.round(v * (hEt / 200));
  const esq = (cmds, col, y, fonte, txt, negrito = false) => {
    const max = Math.floor((wCol - 16) / FONTE_TSPL[fonte][0]);
    const t = txt.slice(0, max);
    cmds.push(`TEXT ${col + 8},${y},"${fonte}",0,1,1,"${t}"`);
    if (negrito) cmds.push(`TEXT ${col + 9},${y},"${fonte}",0,1,1,"${t}"`); // negrito: mesmo texto 1 ponto ao lado
  };
  // quebra o título em 2 linhas no fim de uma palavra; a 2ª linha é cortada se não couber
  const duasLinhas = (txt, max) => {
    if (txt.length <= max) return [txt, ''];
    let corte = txt.lastIndexOf(' ', max); if (corte < max / 2) corte = max;
    return [txt.slice(0, corte).trim(), txt.slice(corte).trim().slice(0, max)];
  };
  // etiqueta grande (60 x 40): barras de 3 pontos e letras maiores; pequena (40 x 25): modelo de antes
  const grande = hEt >= 300 && wCol >= 440, media = !grande && hEt >= 240 && wCol >= 360;
  const GY = {}; for (const [k, v] of Object.entries(LAYOUT_FULL_G)) GY[k] = Math.round(v * (hEt / 320));
  const MY = {}; for (const [k, v] of Object.entries(LAYOUT_FULL_M)) MY[k] = Math.round(v * (hEt / 240));
  function desenharFull(cmds, col, et, codigo, oy = 0) {
    const mod = grande && (et.code128.modulos + 20) * 3 <= wCol ? 3 : 2;
    const L = grande ? GY : media ? MY : FY, fTit = grande || media ? 2 : 1, fCod = grande || media ? 4 : 3;
    const xb = col + Math.round((wCol - et.code128.modulos * mod) / 2);
    cmds.push(`BARCODE ${xb},${L.barras + oy},"128M",${L.altBarras},0,0,${mod},${mod},"${et.code128.tspl}"`);
    const [cw] = FONTE_TSPL[fCod];
    const xc = col + Math.max(8, Math.round((wCol - codigo.length * cw) / 2));
    cmds.push(`TEXT ${xc},${L.codigo + oy},"${fCod}",0,1,1,"${codigo}"`, `TEXT ${xc + 1},${L.codigo + oy},"${fCod}",0,1,1,"${codigo}"`);
    const [l1, l2] = duasLinhas(limparFull(et.nome || 'Produto'), Math.floor((wCol - 16) / FONTE_TSPL[fTit][0]));
    esq(cmds, col, L.titulo1 + oy, fTit, l1);
    if (l2) esq(cmds, col, L.titulo2 + oy, fTit, l2);
    if (et.variacao) esq(cmds, col, L.variacao + oy, fTit, limparFull(et.variacao), true);
    if (et.sku) esq(cmds, col, et.variacao ? L.sku + oy : L.variacao + 6 + oy, fTit, limparFull(et.sku));
  }

  // Folha 10 x 15 para recortar (07/12/2026): enquanto não chega o rolo 40 x 25, as etiquetas do Full
  // saem no rolo de envio que já está na impressora. 40 x 25: 2 x 5 por folha (célula 48 x 29 mm);
  // 46 x 30 (padrão desde 07/12; a de 40 x 25 saiu apertada demais para ler): 2 x 4 por folha (célula 49 x 35);
  // 60 x 40: 3 por folha (célula 66 x 46).
  // Marcas só nos cantos para guiar a tesoura (linha inteira perto do código de barras viraria barra).
  if (opts.folha) {
    const g = gradeFolha(larguraMm, alturaMm);
    const CEL_W = g.celW * PM, CEL_H = g.celH * PM, COLS = g.cols, LINS = g.lins;
    const ox = Math.round((100 * PM - COLS * CEL_W) / 2), oy0 = Math.round((150 * PM - LINS * CEL_H) / 2);
    const marca = 3 * PM;
    const out = ['\r\n'.repeat(1024) + 'SIZE 100 mm,150 mm', `GAP ${gapMm} mm,0 mm`, 'REFERENCE 0,0', 'DIRECTION 0', 'OFFSET 0 mm', `DENSITY ${densidade}`, `SPEED ${velocidade}`];
    const porFolha = COLS * LINS;
    for (let i = 0; i < etiquetas.length; i += porFolha) {
      out.push('CLS');
      etiquetas.slice(i, i + porFolha).forEach((et, k) => {
        const cx = ox + (k % COLS) * CEL_W, cy = oy0 + Math.floor(k / COLS) * CEL_H;
        // marcas de corte nos 4 cantos da célula (L de 3 mm, 2 pontos de espessura)
        for (const [x, y, dx, dy] of [[cx, cy, 1, 1], [cx + CEL_W, cy, -1, 1], [cx, cy + CEL_H, 1, -1], [cx + CEL_W, cy + CEL_H, -1, -1]]) {
          out.push(`BAR ${dx > 0 ? x : x - marca},${dy > 0 ? y : y - 2},${marca},2`, `BAR ${dx > 0 ? x : x - 2},${dy > 0 ? y : y - marca},2,${marca}`);
        }
        const codigo = String(et.barcode || '').replace(/[^\x20-\x7e]/g, '').replace(/"/g, '');
        if (et.code128 && /^[!0-9A-Za-z]+$/.test(et.code128.tspl)) desenharFull(out, cx + Math.round((CEL_W - wCol) / 2), et, codigo, cy + Math.round((CEL_H - hEt) / 2));
      });
      out.push('PRINT 1,1');
    }
    return Buffer.from(out.join('\r\n') + '\r\n', 'latin1');
  }

  const cmds = [
    '\r\n'.repeat(1024) + `SIZE ${larguraTotalMm} mm,${alturaMm} mm`,
    `GAP ${gapMm} mm,0 mm`,
    'REFERENCE 0,0', 'DIRECTION 0', 'OFFSET 0 mm',
    `DENSITY ${densidade}`, `SPEED ${velocidade}`,
  ];
  for (let i = 0; i < etiquetas.length; i += colunas) {
    cmds.push('CLS');
    etiquetas.slice(i, i + colunas).forEach((et, c) => {
      const col = x0 + c * passo;
      const codigo = String(et.barcode || '').replace(/[^\x20-\x7e]/g, '').replace(/"/g, '');
      if (et.modelo === 'full' && et.code128 && /^[!0-9A-Za-z]+$/.test(et.code128.tspl) && et.code128.modulos * 2 <= wCol - 16) {
        desenharFull(cmds, col, et, codigo);
        return;
      }
      // nome: fonte média se couber; senão fonte pequena, cortado no fim de uma palavra
      const nome = limpar(et.nome || 'PRODUTO', 80);
      const cabe = (f) => Math.floor((wCol - 32) / FONTE_TSPL[f][0]);
      if (nome.length <= cabe(2)) texto(cmds, col, Y.nome, 2, nome);
      else texto(cmds, col, Y.nome + 4, 1, nome.length <= cabe(1) ? nome : nome.slice(0, cabe(1) + 1).replace(/\s+\S*$/, ''));
      if (et.cor) texto(cmds, col, Y.cor, 3, limpar(et.cor, 20));
      if (ean.valido(codigo)) {
        // EAN-13: 95 módulos de 2 pontos (0,25 mm) = 23,75 mm, com zona livre de 11 e 7 módulos nas pontas
        const xb = col + Math.round((wCol - 95 * 2) / 2);
        // BARCODE x,y,"EAN13",altura,texto legível (0 = não; os números vão logo abaixo, centralizados),rotação,estreita,larga,"12 dígitos"
        cmds.push(`BARCODE ${xb},${Y.barras},"EAN13",${Y.altBarras},0,0,2,2,"${codigo.slice(0, 12)}"`);
        texto(cmds, col, Y.codigo, 2, codigo);
      } else if (codigo && et.code128 && /^[!0-9A-Za-z]+$/.test(et.code128.tspl) && et.code128.modulos * 2 <= wCol - 16) {
        // código do Mercado Livre Full (letras + números): Code 128 com a troca B/C escolhida em src/full.js
        // ("128M" = subconjunto manual), barra de 2 pontos; é o mesmo desenho que a prova de leitura conferiu
        const xb = col + Math.round((wCol - et.code128.modulos * 2) / 2);
        cmds.push(`BARCODE ${xb},${Y.barras},"128M",${Y.altBarras},0,0,2,2,"${et.code128.tspl}"`);
        texto(cmds, col, Y.codigo, 2, codigo);
      } else if (codigo) {
        // código que não é EAN-13: Code 128, barra estreita de 2 pontos (1 se não couber)
        const estreita = modulosCode128(codigo) * 2 <= wCol - 32 ? 2 : 1;
        const xb = col + Math.max(8, Math.round((wCol - modulosCode128(codigo) * estreita) / 2));
        cmds.push(`BARCODE ${xb},${Y.barras},"128",${Y.altBarras},0,0,${estreita},${estreita},"${codigo}"`);
        texto(cmds, col, Y.codigo, 2, codigo);
      }
      if (et.sku) texto(cmds, col, Y.sku, 1, limpar(et.sku, 32));
      // selo FRÁGIL (09/12/2026): faixa no topo, taça de 3 mm + FRÁGIL, centralizada acima do nome.
      // Só entra se couber entre o topo e o nome (o bitmap vem pronto de src/selos.js, em opts.selo).
      if (et.fragil && opts.selo && opts.selo.a <= Y.nome - 4 && opts.selo.l <= wCol - 16) {
        const { bitmapTspl } = require('./selos');
        cmds.push(bitmapTspl(opts.selo, col + Math.round((wCol - opts.selo.l) / 2), Math.max(2, Math.round((Y.nome - opts.selo.a) / 2) - 1)));
      }
    });
    cmds.push('PRINT 1,1');
  }
  return Buffer.from(cmds.join('\r\n') + '\r\n', 'latin1');
}

module.exports = { pedidoShopee, abrirAssinaturaShopee, renderizar, protegerMargem, faixasDeBarras, MARGEM_SEGURA_MM, textoEnderecoTikTok: textoEndereco, registrarEnderecosTikTok, reescreverEnderecoTikTok, _destacarFinalTikTok: destacarFinalTikTok, caixaEnderecoTikTok, casarTikTok, casarTikTokCompleto, ehTikTok, ehImagemPronta, paraTsplZlib, LAYOUT_SKU, LAYOUT_FULL, LAYOUT_FULL_G, LAYOUT_FULL_M, gradeFolha, chaveValida, acharChave, montar, separarEnvios, separarPaginas, paraPng, paraTspl, paraTsplCompacto, paraTsplSku, lerFiscal, etiquetaRegua, PREAMBULO };
