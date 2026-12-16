// Número do pedido de cada envio. A etiqueta só traz o envio; o pedido vem da planilha de vendas
// (Separação) ou da API do Mercado Livre. Fica neste computador, para a busca da Fila.
'use strict';
const fs = require('fs');
const path = require('path');
const DIAS = 60;
const MAX = 20000;

let arq = '', dados = {};
const texto = (v) => String(v ?? '').trim();

function gravar() {
  if (!arq) return;
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  fs.writeFileSync(`${arq}.tmp`, JSON.stringify(dados), { mode: 0o600 });
  fs.renameSync(`${arq}.tmp`, arq); // troca atômica: nunca fica meio arquivo
}
function iniciar(pasta) {
  arq = path.join(pasta, 'logs', 'vendas.json');
  dados = {};
  try { const d = JSON.parse(fs.readFileSync(arq, 'utf8')); if (d && typeof d === 'object' && !Array.isArray(d)) dados = d; } catch (_) { /* primeira vez */ }
  if (Object.keys(dados).length) return;
  // primeira vez: aproveita o lote que a Separação já tem guardado
  try {
    const l = JSON.parse(fs.readFileSync(path.join(pasta, 'logs', 'separacao-lote.json'), 'utf8'));
    ligar([...l.state.items, ...l.pendentes]);
  } catch (_) { /* sem lote guardado */ }
}
// itens: { code, order, package, tracking, comprador, nick, produtos }. Repetir é inofensivo: cada número entra uma vez
// só; comprador e apelido (03/12/2026) ficam com o último valor não vazio.
function ligar(itens) {
  const agora = Date.now();
  for (const i of itens || []) {
    const envio = texto(i.code);
    if (!envio) continue;
    const v = dados[envio] || (dados[envio] = { pedidos: [], outros: [] });
    v.quando = agora;
    if (texto(i.order) && !v.pedidos.includes(texto(i.order))) v.pedidos.push(texto(i.order));
    for (const o of [texto(i.package), texto(i.tracking)]) if (o && o !== envio && !v.outros.includes(o)) v.outros.push(o);
    if (texto(i.comprador)) v.comprador = texto(i.comprador).slice(0, 80);
    if (texto(i.nick)) v.nick = texto(i.nick).slice(0, 40);
    if (Array.isArray(i.produtos) && i.produtos.length) v.produtos = i.produtos.slice(0, 20);
  }
  const ordem = Object.entries(dados).filter(([, v]) => agora - v.quando < DIAS * 864e5).sort((a, b) => b[1].quando - a[1].quando);
  dados = Object.fromEntries(ordem.slice(0, MAX));
  gravar();
}
// { vendas: números do pedido, chaves: pacote e rastreio, comprador, nick } ou nada, quando o envio não é conhecido
function doEnvio(p) {
  const v = dados[p.rastreio] || dados[p.id];
  if (!v) return {};
  const r = { vendas: v.pedidos, chaves: v.outros };
  if (v.comprador) r.comprador = v.comprador;
  if (v.nick) r.nick = v.nick;
  if (v.produtos) r.produtos = v.produtos;
  return r;
}
module.exports = { iniciar, ligar, doEnvio };
