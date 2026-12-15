// Padrões de impressão (selos e avisos): os modelos que o usuário cria, salva, renomeia, duplica e exclui
// na tela "Padrões de impressão". Ficam neste computador, em <dados>/padroes-impressao.json (nunca no repo).
// "FRÁGIL squishy" vem de fábrica: só a taça + FRÁGIL (sem as setas, pedido do usuário em 09/12/2026),
// ligado por padrão para squishy no Estoque. O selo na etiqueta de envio vem desligado; o usuário liga.
'use strict';
const fs = require('fs');
const path = require('path');
const { PICTOGRAMAS, ROLOS } = require('./selos');

const FABRICA = Object.freeze({
  id: 'fragil-squishy', nome: 'FRÁGIL squishy', fabrica: true, squishy: true,
  rolo: 'estoque3', itens: [{ tipo: 'picto', id: 'fragil' }], texto: 'FRÁGIL', tamanhoMm: 5, negrito: true, posicao: 'cima',
});
const POSICOES = ['esquerda', 'cima', 'texto'];
const FUNDOS = ['branco', 'borda', 'preto'];
// 15/12/2026: modelos prontos "Cuidado Frágil" (pedido do usuário, a partir de etiquetas de mercado, em preto e
// branco). O fundo (preto com letra branca, contorno ou branco) se troca na hora, na tela.
const PRONTOS = Object.freeze([
  { id: 'cuidado-fragil-maos', nome: 'CUIDADO FRÁGIL (mãos)', fabrica: true, rolo: 'etiqueta10x15', itens: [{ tipo: 'picto', id: 'maos' }],
    texto: 'CUIDADO', texto2: 'FRÁGIL', tamanhoMm: 14, negrito: true, posicao: 'cima', molduraIcone: true, fundo: 'preto', orientacao: 'vertical', preencher: true },
  { id: 'fragil-cuidado-letras', nome: 'FRÁGIL CUIDADO (letras)', fabrica: true, rolo: 'etiqueta10x15', itens: [],
    texto: 'FRÁGIL', texto2: 'CUIDADO', tamanhoMm: 20, negrito: true, posicao: 'texto', molduraIcone: false, fundo: 'preto', orientacao: 'horizontal', preencher: true },
]);

// confere e limpa o que veio da tela; erro claro em vez de gravar lixo
function normalizar(p) {
  if (!p || typeof p !== 'object') throw new Error('padrão vazio');
  const nome = String(p.nome || '').trim().slice(0, 60);
  if (!nome) throw new Error('dê um nome ao padrão');
  const itens = (Array.isArray(p.itens) ? p.itens : []).slice(0, 4).map((it) => {
    if (it && it.tipo === 'picto' && PICTOGRAMAS[it.id]) return { tipo: 'picto', id: it.id };
    if (it && it.tipo === 'emoji') {
      const l = Math.floor(Number(it.l)), a = Math.floor(Number(it.a)), b64 = String(it.b64 || '');
      if (!(l > 0 && l <= 256 && a > 0 && a <= 256) || !/^[A-Za-z0-9+/=]+$/.test(b64) || b64.length > 12000) throw new Error('emoji com imagem inválida');
      return { tipo: 'emoji', id: String(it.id || '').slice(0, 40), nome: String(it.nome || '').slice(0, 40), l, a, b64 };
    }
    throw new Error('ícone desconhecido na biblioteca');
  });
  const texto = String(p.texto ?? '').replace(/[\u0000-\u001f\^~\\]/g, '').slice(0, 30);
  const texto2 = String(p.texto2 ?? '').replace(/[\u0000-\u001f\^~\\]/g, '').slice(0, 30);
  const posicao = POSICOES.includes(p.posicao) ? p.posicao : 'cima';
  if (!texto.trim() && !texto2.trim() && (posicao === 'texto' || !itens.length)) throw new Error('o padrão precisa de um texto ou de um ícone');
  return {
    id: String(p.id || ''), nome, rolo: ROLOS[p.rolo] ? p.rolo : 'estoque3', itens, texto,
    tamanhoMm: Math.max(2, Math.min(20, Number(p.tamanhoMm) || 5)), negrito: p.negrito !== false, posicao, squishy: !!p.squishy,
    texto2, molduraIcone: !!p.molduraIcone, fundo: FUNDOS.includes(p.fundo) ? p.fundo : 'branco',
    orientacao: p.orientacao === 'horizontal' || p.orientacao === 'vertical' ? p.orientacao : 'auto', preencher: !!p.preencher,
  };
}

function criar({ dados, log = () => {} }) {
  const ARQ = path.join(dados, 'padroes-impressao.json');
  let estado = { padroes: [{ ...FABRICA }], envio: { ligado: false } };
  try {
    const lido = JSON.parse(fs.readFileSync(ARQ, 'utf8'));
    if (Array.isArray(lido.padroes)) estado.padroes = lido.padroes;
    if (lido.envio) estado.envio = { ligado: !!lido.envio.ligado };
  } catch (_) { /* primeira vez: fica o de fábrica */ }
  if (!estado.padroes.some((p) => p.id === FABRICA.id)) estado.padroes.unshift({ ...FABRICA });
  for (const pr of PRONTOS) if (!estado.padroes.some((p) => p.id === pr.id)) estado.padroes.push(JSON.parse(JSON.stringify(pr)));
  if (!estado.padroes.some((p) => p.squishy)) estado.padroes.find((p) => p.id === FABRICA.id).squishy = true;

  function gravar() {
    const tmp = `${ARQ}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(estado, null, 2));
    fs.renameSync(tmp, ARQ); // troca de uma vez: nunca fica um arquivo pela metade
  }
  const novoId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const achar = (id) => estado.padroes.find((p) => p.id === id);
  // só um padrão vale para squishy (Estoque e envio); marcar um desmarca os outros
  const marcarSquishy = (id) => { for (const p of estado.padroes) p.squishy = p.id === id; };

  return {
    ARQ,
    listar: () => ({ padroes: estado.padroes, envio: estado.envio, rolos: ROLOS, pictogramas: Object.entries(PICTOGRAMAS).map(([id, p]) => ({ id, nome: p.nome, norma: p.norma, busca: p.busca })) }),
    ler: (id) => achar(id) || null,
    doSquishy: () => estado.padroes.find((p) => p.squishy) || achar(FABRICA.id),
    salvar(p) {
      const n = normalizar(p);
      const agora = new Date().toISOString();
      const antigo = n.id && achar(n.id);
      if (antigo) Object.assign(antigo, n, { alteradoEm: agora });
      else { n.id = novoId(); n.criadoEm = agora; estado.padroes.push(n); }
      const salvo = antigo || n;
      if (salvo.squishy) marcarSquishy(salvo.id);
      else if (!estado.padroes.some((x) => x.squishy)) achar(FABRICA.id).squishy = true;
      gravar();
      log(`padrões de impressão: "${salvo.nome}" ${antigo ? 'alterado' : 'criado'}`);
      return salvo;
    },
    duplicar(id) {
      const o = achar(id);
      if (!o) throw new Error('padrão não encontrado');
      const c = { ...JSON.parse(JSON.stringify(o)), id: novoId(), nome: `${o.nome} (cópia)`.slice(0, 60), fabrica: false, squishy: false, criadoEm: new Date().toISOString() };
      delete c.alteradoEm;
      estado.padroes.push(c);
      gravar();
      return c;
    },
    excluir(id) {
      const o = achar(id);
      if (!o) throw new Error('padrão não encontrado');
      if (o.fabrica) throw new Error('o padrão de fábrica não pode ser excluído; duplique e mude a cópia');
      estado.padroes = estado.padroes.filter((p) => p.id !== id);
      if (o.squishy) achar(FABRICA.id).squishy = true;
      gravar();
      log(`padrões de impressão: "${o.nome}" excluído`);
      return { ok: true };
    },
    envio(ligado) {
      estado.envio = { ligado: !!ligado };
      gravar();
      log(`selo na etiqueta de envio dos pedidos com squishy: ${ligado ? 'ligado' : 'desligado'}`);
      return estado.envio;
    },
    envioLigado: () => !!estado.envio.ligado,
  };
}

module.exports = { criar, normalizar, FABRICA, PRONTOS, FUNDOS };
