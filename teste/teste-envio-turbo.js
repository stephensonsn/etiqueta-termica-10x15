// Envio Turbo do Mercado Livre (04/12/2026): o ZPL vem numa linha só e o ajuste do rótulo "CEP:"
// pegava o primeiro texto da etiqueta (nome do vendedor, no topo) e o desenhava em cima do CEP.
// Confere na imagem: o nome continua no topo e a faixa do CEP não recebe texto de fora.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { montar } = require('../src/etiqueta');
const MARGEM = 36;

const tinta = (img, x0, x1, y0, y1) => {
  let n = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (img.bits[y * img.l + x]) n++;
  return n;
};
// linhas com tinta entre x0 e x1, agrupadas em faixas contínuas
const faixas = (img, x0, x1, y0, y1) => {
  const out = [];
  let ini = -1;
  for (let y = y0; y <= y1 + 1; y++) {
    const tem = y <= y1 && tinta(img, x0, x1, y, y) > 0;
    if (tem && ini < 0) ini = y;
    if (!tem && ini >= 0) { out.push([ini, y - 1]); ini = -1; }
  }
  return out;
};

(async () => {
  const zpl = fs.readFileSync(path.join(__dirname, '..', 'exemplos', 'mercado-livre-turbo.txt'), 'utf8');
  const [et] = await montar(zpl, 'junto');
  const img = et.img;

  // topo: quatro linhas à direita do logotipo (vendedor, rua, cidade, "Envio:"), antes da caixa preta
  const topo = faixas(img, 140, 700, 30, 175);
  assert.strictEqual(topo.length, 4, `o topo deveria ter 4 linhas (vendedor, rua, cidade, Envio); tem ${topo.length}: ${JSON.stringify(topo)}`);

  // CEP: abaixo do QR, a faixa do número tem uma altura só (nada encavalado em cima ou embaixo)
  const qrFim = faixas(img, 250, 520, 340, 640).pop()[1];
  const cep = faixas(img, 100, 700, qrFim + 1, qrFim + 120)[0];
  const altura = cep[1] - cep[0] + 1;
  assert.ok(altura <= 60, `a faixa do CEP tem ${altura} linhas: tem texto encavalado nela`);
  // o rótulo "CEP:" começa perto do centro; à esquerda dele não pode haver texto (era o nome do vendedor)
  const esquerda = tinta(img, MARGEM, 240, cep[0], cep[1]);
  assert.strictEqual(esquerda, 0, `há texto à esquerda do "CEP:" (${esquerda} pontos): o nome do vendedor caiu em cima do CEP`);
  assert.strictEqual(et.nome, 'Maria Exemplo da Silva', `nome do destinatário errado: ${et.nome} (não pode ser COMERCIAL/RESIDENCIAL)`);
  assert.strictEqual(et.tipo, 'envio Turbo', `tipo deveria dizer Turbo: ${et.tipo}`);
  console.log(`Envio Turbo: vendedor no topo (${topo.length} linhas) e CEP limpo (${altura} linhas)`);
  console.log('teste-envio-turbo: ok');
})().catch((e) => { console.error(e.message || e); process.exit(1); });
