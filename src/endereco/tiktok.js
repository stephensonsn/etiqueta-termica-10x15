// Endereço do destinatário na etiqueta do TikTok (iMile): redesenha o bloco no padrão do Mercado Livre
// (padrao.js). De onde vêm os dados, nesta ordem:
//   1) extensão do Chrome: campos do próprio TikTok, pelo rastreio (nome da NF-e e usuário inclusos);
//   2) a própria etiqueta, lida no computador (leitor.js): vale mesmo sem a extensão.
// Travas: rastreio lido no código de barras; caixa no lugar em que a iMile põe; na leitura, 3 de 4
// leituras iguais e CEP do endereço igual ao CEP grande da etiqueta. Falhou alguma: sai como veio.
'use strict';
const { nomeProprio, limpo, linhasEndereco, linhaNome, juntarLinhas, separarTextoImile } = require('./padrao');
const { lerTexto } = require('./leitor');
const { lerCodigos } = require('../code128');

// "des": as ferramentas de desenho da etiqueta.js (passadas por ela para não haver dependência em círculo)
module.exports = (des) => {
const { bloco, ultimaLinha, recortar, limites, colar, codificarFH, linhasLongas, chaveValida } = des;

const enderecosTikTok = new Map(); // rastreio -> { campos, quando }; só na memória, por 1 h
function registrarEnderecosTikTok(lista) {
  const agora = Date.now();
  for (const [k, v] of enderecosTikTok) if (agora - v.quando > 3600e3) enderecosTikTok.delete(k); // guarda só 1 h, só na memória
  let n = 0;
  for (const e of [].concat(lista || [])) {
    const rastreio = limpo(e && e.rastreio, 40).replace(/\D/g, '');
    if (rastreio.length < 8) continue;
    const c = { nome: limpo(e.nome, 60), nick: limpo(e.nick, 40), usuario: limpo(e.usuario, 40).replace(/^@/, ''), rua: limpo(e.rua), numero: limpo(e.numero, 20), complemento: limpo(e.complemento), bairro: limpo(e.bairro, 60), cidade: limpo(e.cidade, 60), uf: limpo(e.uf, 30), cep: limpo(e.cep, 12).replace(/\D/g, '') };
    if (!c.rua || !c.cidade || c.cep.length !== 8) continue;
    enderecosTikTok.set(rastreio, { campos: c, quando: agora });
    n++;
  }
  return n;
}
// Caixa do endereço: coluna do texto entre a bolinha "TO" e a linha vertical do QR, do fim do nome
// até o começo da linha "TikTok Shop <CEP>". Devolve null se a etiqueta não tiver esse desenho.
function caixaEnderecoTikTok(folha) {
  const temPreto = (x0, x1, y) => { for (let x = x0; x <= x1; x++) if (folha.bits[y * folha.l + x]) return true; return false; };
  const horiz = linhasLongas(folha, 400);
  // a caixa do destinatário: entre duas linhas longas com 200 a 300 pontos de distância, na metade de cima
  let topo = -1, base = -1;
  for (let i = 0; i < horiz.length && topo < 0; i++) {
    for (let j = i + 1; j < horiz.length; j++) {
      const d = horiz[j] - horiz[i];
      if (d >= 200 && d <= 300 && horiz[i] > 300 && horiz[j] < folha.a * 0.7) { topo = horiz[i]; base = horiz[j]; break; }
    }
  }
  if (topo < 0) return null;
  // linha vertical que separa o endereço do QR: preto em quase toda a altura da caixa
  let sep = -1;
  for (let x = Math.round(folha.l * 0.55); x < Math.round(folha.l * 0.75) && sep < 0; x++) {
    let n = 0; for (let y = topo + 2; y < base - 2; y++) if (folha.bits[y * folha.l + x]) n++;
    if (n > (base - topo) * 0.9) sep = x;
  }
  if (sep < 0) return null;
  const x0 = 150, x1 = sep - 6;
  const fx = [];
  let ini = -1;
  for (let y = topo + 3; y < base - 2; y++) {
    const t = temPreto(x0, x1, y);
    if (t && ini < 0) ini = y;
    if (!t && ini >= 0) { fx.push([ini, y - 1]); ini = -1; }
  }
  if (ini >= 0) fx.push([ini, base - 3]);
  // nome (1ª faixa), endereço (do meio) e "TikTok Shop <CEP>" (última, mais alta)
  if (fx.length < 3) return null;
  const ultima = fx[fx.length - 1];
  if (ultima[1] - ultima[0] < 28) return null;
  const y0 = fx[0][1] + 8, y1 = ultima[0] - 6;
  if (y1 - y0 < 90) return null;
  // yNome: começo da linha do nome (para trocar o apelido do usuário pelo nome do destinatário)
  return { x0, x1, y0, y1, yNome: Math.max(topo + 4, fx[0][0] - 3), base };
}

// A iMile quebra o endereço nesta coluna (medido em etiquetas reais de 26 a 29/11/2026), antes do fim da caixa
const FIM_DA_LINHA = 514;
// Etiqueta -> campos, lendo o texto da caixa. Devolve null quando não dá para confiar na leitura.
async function lerEndereco(folha, cx, ler = lerTexto) {
  const pedaco = (x0, x1, y0, y1) => {
    const r = { l: x1 - x0, a: y1 - y0, bits: new Uint8Array((x1 - x0) * (y1 - y0)) };
    for (let y = 0; y < r.a; y++) r.bits.set(folha.bits.subarray((y0 + y) * folha.l + x0, (y0 + y) * folha.l + x1), y * r.l);
    return r;
  };
  const x0 = Math.max(0, cx.x0 - 12);
  const linhas = await ler(pedaco(x0, cx.x1 + 2, cx.yNome - 4, cx.base));
  if (!linhas || linhas.length < 3) return null;
  const rodape = linhas.findIndex((l) => /shop/i.test(l.t) && /\d{5}/.test(l.t));
  if (rodape < 2) return null;
  const cepGrande = (linhas[rodape].t.replace(/\s/g, '').match(/(\d{8})$/) || [])[1];
  const [nome, ...corpo] = linhas.slice(0, rodape);
  const limite = FIM_DA_LINHA - x0;
  const campos = separarTextoImile(juntarLinhas(corpo, limite));
  if (!campos || !cepGrande || campos.cep !== cepGrande) return null;
  return { nome: limpo(nome.t, 60), nick: '', usuario: '', ...campos };
}

// Tamanhos de letra (203 dpi = 8 pontos/mm), do maior para o menor; usa o primeiro em que tudo cabe.
// Hierarquia do Mercado Livre: nome e CEP maiores; endereço, cidade e complemento menores; respiro
// antes do complemento. Primeiro tenta cada linha do endereço sem quebrar a cidade.
const ESCALA = [{ nome: 30, end: 22, cep: 28, vao: 6 }, { nome: 28, end: 20, cep: 26, vao: 6 }, { nome: 26, end: 20, cep: 24, vao: 4 }, { nome: 24, end: 20, cep: 22, vao: 4 }, { nome: 22, end: 18, cep: 20, vao: 3 }];

async function desenharBloco(folha, cx, campos) {
  const larg = cx.x1 - cx.x0 - 10, alt = cx.y1 - cx.yNome;
  // ^FB quebra a linha só entre palavras; cada linha do padrão é um bloco, com um respiro entre elas
  const linha = async (txt, t) => {
    const img = await bloco(`^FO0,0^A0N,${t},${Math.round(t * 0.92)}^FB${larg},5,2,L^FH^FD${codificarFH(txt)}^FS`, 260);
    const fim = ultimaLinha(img);
    if (fim < 0 || limites(img).x1 >= larg) return null;
    return recortar(img, fim + 1);
  };
  // 1ª volta: só aceita com a cidade numa linha; 2ª: aceita quebrar (entre palavras)
  for (const cidadeInteira of [true, false]) for (const esc of ESCALA) for (const comUsuario of [true, false]) {
    const partes = [campos.nome ? await linha(linhaNome({ ...campos, nome: nomeProprio(campos.nome) }, comUsuario), esc.nome) : null];
    const textos = linhasEndereco(campos);
    for (const l of textos) partes.push(await linha(l, l.startsWith('CEP') ? esc.cep : esc.end));
    if (partes.some((p) => !p)) continue;
    const iCidade = 1 + textos.findIndex((l) => l.startsWith('Cidade'));
    if (cidadeInteira && partes[iCidade].a > esc.end + 6) continue;
    const vao = (i) => (i === 0 ? 0 : i > iCidade ? esc.vao * 2 : esc.vao);
    const total = partes.reduce((t, p, i) => t + p.a + vao(i), 0);
    if (total > alt) continue;
    const out = { l: folha.l, a: folha.a, bits: folha.bits.slice() };
    for (let y = cx.yNome; y < cx.y1; y++) out.bits.fill(0, y * out.l + cx.x0, y * out.l + cx.x1 + 1);
    let y = cx.yNome;
    partes.forEach((p, i) => { y += vao(i); colar(out, p, cx.x0 + 4, y, larg, p.a); y += p.a; });
    return { img: out, escala: esc };
  }
  return null;
}

async function reescreverEnderecoTikTok(folha, { esperarMs = 0, ler = lerTexto } = {}) {
  const rastreio = (lerCodigos(folha).find((c) => /^\d{10,20}$/.test(c.texto) && !chaveValida(c.texto)) || {}).texto;
  if (!rastreio) return { img: null, motivo: 'rastreio não lido na etiqueta' };
  const cx = caixaEnderecoTikTok(folha);
  if (!cx) return { img: null, rastreio, motivo: 'caixa do destinatário fora do padrão da iMile' };
  let e = enderecosTikTok.get(rastreio);
  for (const fim = Date.now() + esperarMs; !e && Date.now() < fim;) { await new Promise((ok) => setTimeout(ok, 500)); e = enderecosTikTok.get(rastreio); }
  const campos = e ? e.campos : await lerEndereco(folha, cx, ler);
  if (!campos) return { img: null, rastreio, motivo: `endereço do rastreio ${rastreio} não chegou da extensão e a leitura da etiqueta não foi segura` };
  if (!campos.nome) { const lido = await lerEndereco(folha, cx, ler); campos.nome = lido ? lido.nome : ''; }
  if (!campos.nome) return { img: null, rastreio, motivo: 'nome do destinatário não lido' };
  const r = await desenharBloco(folha, cx, campos);
  if (!r) return { img: null, rastreio, nome: campos.nome, motivo: 'endereço não coube na caixa' };
  return { ...r, rastreio, nome: campos.nome, fonte: e ? 'extensão' : 'leitura da etiqueta' };
}

return { registrarEnderecosTikTok, caixaEnderecoTikTok, reescreverEnderecoTikTok, lerEndereco };
};
