// Etiqueta da Shopee com letra maior (17/12/2026, a pedido do usuário: "está muito pequeno").
// A Shopee manda a etiqueta pronta como imagem, com a letra pequena e muito espaço vazio. Aqui os textos
// são lidos no computador (leitor.js, 3 de 4 leituras iguais) e reescritos maiores, na mesma ordem da
// etiqueta. O que é lido por máquina não muda: os códigos de barras (rastreio, CEP e chave da nota), o
// DataMatrix, o logotipo e o círculo do serviço são copiados ponto a ponto, no tamanho original.
// Travas: CEP do destinatário igual ao código de barras do CEP; chave lida igual ao código de barras da
// nota; número do pedido no formato da Shopee. Falhou alguma, ou não coube: devolve null e a etiqueta
// sai como antes (tamanho original).
'use strict';
const { lerTexto } = require('./leitor');
const { lerCodigos } = require('../code128');

module.exports = (des) => {
const { bloco, ultimaLinha, limites, colar, codificarFH, L, LINHAS_MAX, MY } = des;
const MX = 24; // margem lateral do texto (3 mm)

// ---------- leitura (funções puras, testadas com dados inventados) ----------
const so8 = (t) => String(t || '').replace(/\D/g, '');

// "ID pedido:" / "261201ABCD1234 Contrato: 123"
function lerTopo(linhas) {
  const t = (linhas || []).map((l) => l.t).join(' ');
  const pedido = (t.toUpperCase().match(/\b(\d{6}[0-9A-Z]{8})\b/) || [])[1];
  const contrato = (t.match(/Contrato:?\s*(\d{6,})/i) || [])[1] || '';
  return pedido ? { pedido, contrato } : null;
}

// nome; endereço (1 ou mais linhas); bairro; cidade; estado; CEP (igual ao código de barras do CEP)
function lerDestinatario(linhas, cepBarras) {
  const ls = (linhas || []).map((l) => l.t.trim()).filter(Boolean);
  if (ls.length < 6) return null;
  const cep = so8(ls[ls.length - 1]);
  if (!/^\d{8}$/.test(cep) || cep !== so8(cepBarras) || !/^\d{5}-?\d{3}$/.test(ls[ls.length - 1].replace(/\s/g, ''))) return null;
  const [bairro, cidade, estado] = ls.slice(-4, -1);
  return { nome: ls[0], endereco: ls.slice(1, -4), bairro, cidade, estado, cep: cep.slice(0, 5) + '-' + cep.slice(5) };
}

// "Remetente: NOME"; endereço; cidade; "estado CEP"
function lerRemetente(linhas) {
  const ls = (linhas || []).map((l) => l.t.trim()).filter(Boolean);
  if (ls.length < 3 || !/^Remetente:/i.test(ls[0])) return null;
  const m = ls[ls.length - 1].match(/^(.*?)\s*(\d{8}|\d{5}-\d{3})$/);
  if (!m) return null;
  const nome = ls[0].replace(/^Remetente:\s*/i, '');
  return { nome, linhas: [...ls.slice(1, -1), m[1]].filter(Boolean), cep: so8(m[2]) };
}

// título; "1 - Saída NF: 8 Série: 4 Emissão: ..."; chave (igual ao código de barras)
function lerFiscal(linhas, chaveBarras) {
  const ls = (linhas || []).map((l) => l.t.trim()).filter(Boolean);
  if (ls.length < 3 || !/DANFE|DACE/i.test(ls[0]) || so8(ls[ls.length - 1]) !== chaveBarras) return null;
  const info = ls.slice(1, -1).join(' ').replace(/\s*(NF:|Série:|Emissão:)/g, ' | $1').replace(/^\s*\|\s*/, '');
  return { titulo: ls[0], info, chave: chaveBarras };
}

// ---------- desenho ----------
// caixa da tinta com a 1ª linha (o limites() da etiqueta.js não traz o y0)
function caixa(img) {
  const lim = limites(img);
  let y0 = 0; while (y0 <= lim.y1 && !img.bits.subarray(y0 * img.l, (y0 + 1) * img.l).some(Boolean)) y0++;
  return { ...lim, y0 };
}
function pedaco(img, x0, x1, y0, y1) {
  x0 = Math.max(0, x0); x1 = Math.min(img.l, x1); y0 = Math.max(0, y0); y1 = Math.min(img.a, y1);
  const r = { l: x1 - x0, a: y1 - y0, bits: new Uint8Array(Math.max(0, (x1 - x0) * (y1 - y0))) };
  for (let y = 0; y < r.a; y++) r.bits.set(img.bits.subarray((y0 + y) * img.l + x0, (y0 + y) * img.l + x1), y * r.l);
  return r;
}
// recorta a tinta (sem margem branca em volta)
function justo(img) {
  const lim = caixa(img);
  if (lim.x1 < 0) return null;
  return pedaco(img, lim.x0, lim.x1 + 1, lim.y0, lim.y1 + 1);
}
// uma linha (ou parágrafo de até 2 linhas) de texto; null se não couber na largura
async function texto(txt, h, larg, { linhas = 1, centro = false } = {}) {
  const alin = centro ? 'C' : 'L';
  const img = await bloco(`^FO0,16^A0N,${h},${Math.round(h * 0.92)}^FB${larg},${linhas},${Math.round(h * 0.12)},${alin}^FH^FD${codificarFH(txt)}^FS`, h * linhas * 1.3 + 36);
  const lim = caixa(img);
  if (lim.x1 < 0 || lim.x1 >= larg - 1 || ultimaLinha(img) >= img.a - 2) return null;
  // ^FB corta o que passa das linhas pedidas: com uma linha a mais, nada pode aparecer embaixo
  const mais = await bloco(`^FO0,16^A0N,${h},${Math.round(h * 0.92)}^FB${larg},${linhas + 1},${Math.round(h * 0.12)},${alin}^FH^FD${codificarFH(txt)}^FS`, h * (linhas + 1) * 1.3 + 36);
  if (ultimaLinha(mais) > ultimaLinha(img) + 2) return null;
  return centro ? pedaco(img, 0, larg, lim.y0, lim.y1 + 1) : pedaco(img, 0, lim.x1 + 1, lim.y0, lim.y1 + 1);
}
function caixaPreta(img, pad) { // texto branco em caixa preta (o "DESTINATÁRIO" da Shopee)
  const out = { l: img.l + 2 * pad, a: img.a + 2 * pad, bits: new Uint8Array((img.l + 2 * pad) * (img.a + 2 * pad)).fill(1) };
  for (let y = 0; y < img.a; y++) for (let x = 0; x < img.l; x++) if (img.bits[y * img.l + x]) out.bits[(y + pad) * out.l + x + pad] = 0;
  return out;
}
const regua = (larg, alt = 3) => ({ l: larg, a: alt, bits: new Uint8Array(larg * alt).fill(1) });
const lado = (a, b, larg) => { // a à esquerda, b à direita, na mesma linha de base
  const alt = Math.max(a.a, b.a), out = { l: larg, a: alt, bits: new Uint8Array(larg * alt) };
  colar(out, a, 0, alt - a.a, larg, a.a); colar(out, b, larg - b.l, alt - b.a, b.l, b.a);
  return out;
};
const pilha = (partes, vao) => { // empilha à esquerda
  const ps = partes.filter(Boolean), l = Math.max(...ps.map((p) => p.l)), a = ps.reduce((n, p) => n + p.a, 0) + vao * (ps.length - 1);
  const out = { l, a, bits: new Uint8Array(l * a) };
  let y = 0; for (const p of ps) { colar(out, p, 0, y, p.l, p.a); y += p.a + vao; }
  return out;
};

// Recebedor, Assinatura e Documento (17/12/2026, a pedido do usuário: "dar mais espaço para escreverem").
// Desenhados de novo, com a linha de escrever embaixo e `alt` pontos de altura em cada linha (8 = 1 mm).
async function blocoAssinatura(h, larg, alt) {
  const rotulo = async (t) => texto(t, h, larg);
  const [rec, ass, doc] = [await rotulo('Recebedor:'), await rotulo('Assinatura:'), await rotulo('Documento:')];
  if (!rec || !ass || !doc) return null;
  const out = { l: larg, a: 2 * alt, bits: new Uint8Array(larg * 2 * alt) };
  const traco = (x0, x1, yBase) => { for (let y = yBase - 1; y <= yBase; y++) out.bits.fill(1, y * larg + x0, y * larg + x1); };
  const meio = Math.round(larg * 0.56);
  const linha = (r, x, x1, yBase) => { colar(out, r, x, yBase - r.a - 1, r.l, r.a); traco(x + r.l + 6, x1, yBase); };
  linha(rec, 0, larg, alt - 1);
  linha(ass, 0, meio - 16, 2 * alt - 1);
  linha(doc, meio, larg, 2 * alt - 1);
  return out;
}

// Tamanhos de letra (203 dpi = 8 pontos/mm), do maior para o menor; usa o primeiro em que tudo cabe.
// assin: altura de cada linha de escrever do Recebedor/Assinatura (60 = 7,5 mm), cai junto com a letra.
const ESCALA = [
  { nome: 46, end: 36, cep: 50, rot: 30, rem: 29, fis: 32, info: 26, assin: 60 },
  { nome: 43, end: 35, cep: 47, rot: 29, rem: 28, fis: 31, info: 25, assin: 58 },
  { nome: 40, end: 33, cep: 44, rot: 28, rem: 27, fis: 30, info: 24, assin: 56 },
  { nome: 38, end: 31, cep: 42, rot: 27, rem: 26, fis: 28, info: 23, assin: 54 },
  { nome: 36, end: 29, cep: 40, rot: 26, rem: 25, fis: 28, info: 22, assin: 52 },
  { nome: 33, end: 27, cep: 36, rot: 25, rem: 24, fis: 26, info: 22, assin: 50 },
];

// img: a etiqueta da Shopee como veio (816 x 1218); cod: o código de barras do rastreio já lido;
// rastreio: [imagens da linha "PAC AP1234 56789 BR"] já montadas pela etiqueta.js
async function redesenharShopee(img, cod, linhaRastreio, { ler = lerTexto, codigos = [] } = {}) {
  const cepB = codigos.find((c) => /^\d{8}$/.test(c.texto) && c.y0 > cod.y1);
  const chaveB = codigos.find((c) => /^\d{44}$/.test(c.texto) && c.y0 > (cepB ? cepB.y1 : cod.y1));
  if (!cepB || !chaveB) return null;
  // linhas longas da grade: a de cima do destinatário, a do remetente e a da nota
  const longas = [];
  for (let y = cod.y1; y < chaveB.y0; y++) {
    let run = 0, max = 0; for (let x = 0; x < img.l; x++) { if (img.bits[y * img.l + x]) { if (++run > max) max = run; } else run = 0; }
    if (max > 700 && (!longas.length || y - longas[longas.length - 1].y1 > 1)) longas.push({ y0: y, y1: y }); else if (max > 700) longas[longas.length - 1].y1 = y;
  }
  const lDest = longas.find((l) => l.y0 < cepB.y0), lRem = longas.find((l) => l.y0 > cepB.y1), lFis = longas.find((l) => l.y0 > (lRem ? lRem.y1 : 1e9) && l.y0 < chaveB.y0);
  if (!lDest || !lRem || !lFis) return null;
  // caixa preta "DESTINATÁRIO": logo abaixo da linha; o texto começa depois dela
  let yCaixa = lDest.y1 + 1;
  // a caixa encosta na linha: o texto começa na 1ª linha toda branca depois dela
  while (yCaixa < cepB.y0 && img.bits.subarray(yCaixa * img.l + 40, yCaixa * img.l + 220).some(Boolean)) yCaixa++;
  // cabeçalho: até o fim do DataMatrix (coluna do meio), acima do "ID pedido"
  const meio0 = Math.round(img.l * 0.37), meio1 = Math.round(img.l * 0.63);
  let yTopo = 0; while (yTopo < cod.y0 && !img.bits.subarray(yTopo * img.l, (yTopo + 1) * img.l).some(Boolean)) yTopo++;
  let fimCab = cod.y0 - 60; while (fimCab > yTopo && !img.bits.subarray(fimCab * img.l + meio0, fimCab * img.l + meio1).some(Boolean)) fimCab--;
  const yId = cod.y0 - 130;

  const [topo, dest, rem, fis] = await Promise.all([
    ler(pedaco(img, 20, 800, yId, cod.y0 - 50)),
    ler((() => { // destinatário inteiro, sem o código de barras do CEP
      const p = pedaco(img, 20, 800, yCaixa + 4, lRem.y0 - 2);
      for (let y = Math.max(0, cepB.y0 - 4 - (yCaixa + 4)); y < p.a; y++) p.bits.fill(0, y * p.l + Math.max(0, cepB.x0 - 26), p.l);
      return p;
    })()),
    ler(pedaco(img, 20, 800, lRem.y1 + 3, lFis.y0 - 2)),
    ler(pedaco(img, 0, img.l, lFis.y1 + 3, chaveB.y0 - 2)),
  ]);
  const t = lerTopo(topo), d = lerDestinatario(dest, cepB.texto), r = lerRemetente(rem), f = lerFiscal(fis, chaveB.texto);
  if (!t || !d || !r || !f) return null;

  // pedaços copiados ponto a ponto
  const cab = pedaco(img, 0, img.l, yTopo, fimCab + 1);
  for (let y = Math.max(0, yId - yTopo); y < cab.a; y++) { cab.bits.fill(0, y * cab.l, y * cab.l + meio0 - 10); cab.bits.fill(0, y * cab.l + meio1 + 10, (y + 1) * cab.l); }
  const cabJ = justo(cab);
  const barras = pedaco(img, cod.x0 - 4, cod.x1 + 5, cod.y0, cod.y1 + 1);
  const cepImg = pedaco(img, cepB.x0 - 4, cepB.x1 + 5, cepB.y0, cepB.y1 + 1);
  const chaveImg = pedaco(img, chaveB.x0 - 4, chaveB.x1 + 5, chaveB.y0, chaveB.y1 + 1);
  if (!cabJ || barras.l > L || chaveImg.l > L) return null;
  const U = L - 2 * MX;

  for (const e of ESCALA) {
    const idImg = await texto(`ID pedido: ${t.pedido}`, e.rot, U);
    const ctImg = t.contrato ? await texto(`Contrato: ${t.contrato}`, e.rot, U) : null;
    const tituloDest = await texto('DESTINATÁRIO', e.rot, U);
    const nome = await texto(d.nome, e.nome, U);
    const ends = []; for (const l of d.endereco) ends.push(await texto(l, e.end, U, { linhas: 2 }));
    const colL = U - cepImg.l - 12;
    const col = [d.bairro, d.cidade, d.estado].map((x) => x && x !== '-' ? x : null);
    const colImgs = []; for (const x of col) colImgs.push(x ? await texto(x, e.end, colL, { linhas: 2 }) : null);
    const cep = await texto(d.cep, e.cep, colL);
    const remNome = await texto(`Remetente: ${r.nome}`, e.rem, U);
    const remLs = []; for (const x of r.linhas.slice(0, -1)) remLs.push(await texto(x, e.rem, U, { linhas: 2 }));
    const ult = await texto(r.linhas[r.linhas.length - 1] || '', e.rem, U - 200);
    const remCep = await texto(r.cep, e.rem, 200);
    const fTit = await texto(/DACE/i.test(f.titulo) ? 'DACE RESUMIDA' : 'DANFE SIMPLIFICADO - ETIQUETA', e.fis, U, { centro: true });
    const fInfo = await texto(f.info, e.info, U, { centro: true });
    const fChave = await texto(f.chave.replace(/(\d{4})(?=\d)/g, '$1 '), e.info, U, { centro: true });
    const assina = await blocoAssinatura(e.info, U, e.assin);
    const tudo = [assina, idImg, tituloDest, nome, ...ends, ...colImgs.filter((x, i) => col[i]), cep, remNome, ...remLs, ult, remCep, fTit, fInfo, fChave];
    if (tudo.some((x) => !x) || (t.contrato && !ctImg)) continue;

    // blocos, de cima para baixo (largura útil U, a partir de MX); cada um { img, x }
    const linhaR = linhaRastreio;
    const destBaixo = (() => {
      const esq = pilha([...colImgs.filter(Boolean), cep], 10);
      const alt = Math.max(esq.a, cepImg.a), out = { l: U, a: alt, bits: new Uint8Array(U * alt) };
      colar(out, esq, 0, alt - esq.a, esq.l, esq.a); colar(out, cepImg, U - cepImg.l, alt - cepImg.a, cepImg.l, cepImg.a);
      return out;
    })();
    const blocos = [
      { img: cabJ, x: Math.round((L - cabJ.l) / 2), vao: 1 },
      { img: ctImg ? lado(idImg, ctImg, U) : idImg, x: MX, vao: 1 },
      { img: linhaR, x: Math.round((L - linhaR.l) / 2), vao: 1 },
      { img: barras, x: Math.round((L - barras.l) / 2), vao: 0 },
      { img: assina, x: MX, vao: 1.5 }, // folga maior antes do DESTINATÁRIO
      { img: pilha([regua(U), caixaPreta(tituloDest, 6)], 4), x: MX, vao: 1 },
      { img: pilha([nome, ...ends], 10), x: MX, vao: 0.5 },
      { img: destBaixo, x: MX, vao: 1 },
      { img: pilha([regua(U), remNome, ...remLs, lado(ult, remCep, U)], 9), x: MX, vao: 1 },
      { img: pilha([regua(U), fTit, fInfo, fChave], 8), x: MX, vao: 0.5 },
      { img: chaveImg, x: Math.round((L - chaveImg.l) / 2), vao: 0 },
    ];
    const util = LINHAS_MAX - 2 * MY;
    const soma = blocos.reduce((n, b) => n + b.img.a, 0);
    const pesos = blocos.slice(1).reduce((n, b, i) => n + blocos[i].vao, 0);
    const sobra = util - soma;
    if (sobra < pesos * 6) continue; // sem respiro mínimo: tenta letra menor
    const unid = Math.min(30, sobra / pesos); // folga dividida por igual; o que passar, metade em cima e metade embaixo
    const folha = { l: L, a: des.A, bits: new Uint8Array(L * des.A) };
    let y = MY + Math.max(0, (sobra - unid * pesos) / 2);
    blocos.forEach((b, i) => { colar(folha, b.img, b.x, Math.round(y), b.img.l, b.img.a); y += b.img.a + (i < blocos.length - 1 ? b.vao * unid : 0); });
    // trava final: os três códigos de barras continuam legíveis na etiqueta nova
    const lidos = new Set(lerCodigos(folha).map((c) => c.texto));
    if (![cod.texto, cepB.texto, chaveB.texto].every((c) => lidos.has(c))) return null;
    return { img: folha, escala: e, pedido: t.pedido };
  }
  return null;
}

return { redesenharShopee, lerTopo, lerDestinatario, lerRemetente, lerFiscal };
};
