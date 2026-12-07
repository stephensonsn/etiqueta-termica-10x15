// Pedidos cancelados DEPOIS de a etiqueta sair na térmica (07/12/2026): a etiqueta está na mesa e não pode
// ir para a transportadora. O robô do TikTok avisa; aqui fica guardado 3 dias, vira pendência vermelha
// no painel e no ícone da extensão, e a bancada mostra "CANCELADO: não embale" ao ler a etiqueta.
// Arquivo: <dados>/logs/cancelados-impressos.json. Avisar de novo o mesmo rastreio não duplica.
'use strict';
const fs = require('fs');
const path = require('path');

const PRAZO = 3 * 864e5;
const limpo = (s, n) => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').slice(0, n);

function criar({ dados, log = () => {}, agora = Date.now }) {
  const arq = path.join(dados, 'logs', 'cancelados-impressos.json');
  let lista = {};
  try { lista = JSON.parse(fs.readFileSync(arq, 'utf8')) || {}; } catch (_) { lista = {}; }
  const gravar = () => {
    try { fs.mkdirSync(path.dirname(arq), { recursive: true }); const tmp = `${arq}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(lista)); fs.renameSync(tmp, arq); }
    catch (e) { log(`ERRO ao gravar cancelados: ${e.message}`); }
  };
  const vencer = () => { for (const [k, v] of Object.entries(lista)) if (agora() - v.quando > PRAZO) delete lista[k]; };

  // itens: [{ rastreio, pedido, canal, comprador, motivo, impressoEm }]; devolve quantos eram novos
  function registrar(itens) {
    vencer();
    let novos = 0;
    for (const i of (Array.isArray(itens) ? itens : []).slice(0, 50)) {
      const r = limpo(i && i.rastreio, 40).toUpperCase();
      if (!/^[0-9A-Z]{8,40}$/.test(r) || lista[r]) continue;
      lista[r] = { rastreio: r, pedido: limpo(i.pedido, 30), canal: limpo(i.canal || 'TikTok', 20), comprador: limpo(i.comprador, 80),
        motivo: limpo(i.motivo, 160), impressoEm: Number(i.impressoEm) || 0, quando: agora() };
      novos += 1;
      log(`CANCELADO depois de impresso: ${lista[r].canal} ${r} (${lista[r].comprador || 'sem nome'}): ${lista[r].motivo || 'sem motivo'}. Tirar a etiqueta, não enviar.`);
    }
    if (novos) gravar();
    return novos;
  }
  function todos() { vencer(); return Object.values(lista); }
  const tem = (rastreio) => !!lista[String(rastreio || '').toUpperCase()];
  function pendencias() {
    return todos().map((c) => ({ tipo: 'cancelado', texto: `CANCELADO depois de impresso: ${c.comprador || 'pedido ' + c.pedido} (${c.canal}, final ${c.rastreio.slice(-4)}). Não envie: tire a etiqueta do pacote.${c.motivo ? ' Motivo: ' + c.motivo : ''}` }));
  }
  return { registrar, todos, tem, pendencias };
}

module.exports = { criar, PRAZO };
