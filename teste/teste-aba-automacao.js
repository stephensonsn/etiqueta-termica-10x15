// A aba fixada da automação do TikTok caiu numa página de erro do Chrome (02/12, pedido das 09:44
// sem NF-e nem etiqueta): o script some e a aba não se recupera. O background precisa recarregá-la
// quando o sinal da dona passa de 3 min, sem recarregar em loop. Roda background.js com Chrome falso.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const codigo = fs.readFileSync(path.join(__dirname, '..', 'extensao-chrome', 'background.js'), 'utf8');

function montar({ agora, ttAuto, abaExiste = true }) {
  const local = { ttAuto };
  const sessao = { ttAba: 7 };
  const chamadas = { update: [], create: [] };
  const ouvintes = { alarme: [] };
  const evento = (lista) => ({ addListener: (f) => lista && lista.push(f) });
  const area = (m) => ({
    get: async (k) => (typeof k === 'string' ? { [k]: m[k] } : { ...m }),
    set: async (o) => Object.assign(m, o),
    remove: async (k) => { delete m[k]; },
  });
  const chrome = {
    storage: { local: area(local), session: area(sessao), onChanged: evento() },
    tabs: {
      get: async (id) => { if (!abaExiste) throw new Error('sem aba'); return { id }; },
      update: async (id, o) => { chamadas.update.push([id, o.url]); },
      create: async (o) => { chamadas.create.push(o.url); return { id: 99 }; },
    },
    alarms: { create() {}, onAlarm: evento(ouvintes.alarme) },
    runtime: { onMessage: evento(), onStartup: evento(), onInstalled: evento() },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {}, setTitle() {} },
  };
  const DataFalsa = class extends Date { static now() { return agora.t; } };
  const ctx = { chrome, fetch: async () => ({ ok: true, json: async () => ({}) }), Date: DataFalsa, console, setTimeout, Promise };
  vm.runInNewContext(codigo, ctx);
  const tique = async () => { for (const f of ouvintes.alarme) f({ name: 'pendencias' }); await new Promise((r) => setTimeout(r, 20)); };
  return { chamadas, tique, sessao };
}

(async () => {
  const agora = { t: 1_800_000_000_000 };

  // sinal recente: não mexe na aba
  let m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t - 60_000 } });
  await m.tique();
  assert.deepStrictEqual(m.chamadas.update, [], 'sinal recente não recarrega');

  // sem sinal há 10 min: recarrega a aba fixada na lista de pedidos, uma vez
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t - 600_000 } });
  await m.tique();
  assert.strictEqual(m.chamadas.update.length, 1, 'aba travada é recarregada');
  assert.ok(m.chamadas.update[0][1].includes('seller-br.tiktok.com/order'));
  assert.strictEqual(m.chamadas.create.length, 0, 'não abre outra aba');
  // no minuto seguinte, ainda sem sinal: espera os 3 min antes de tentar de novo
  agora.t += 60_000; await m.tique();
  assert.strictEqual(m.chamadas.update.length, 1, 'não recarrega em loop');
  agora.t += 180_000; await m.tique();
  assert.strictEqual(m.chamadas.update.length, 2, 'tenta de novo depois de 3 min');

  // ligada pelo ícone e a aba nunca assumiu (abriu já em erro): também recarrega
  m = montar({ agora, ttAuto: { dono: 'icone', quando: agora.t - 600_000 } });
  await m.tique();
  assert.strictEqual(m.chamadas.update.length, 1, 'aba nova que não assumiu é recarregada');

  // aba fechada: abre outra (comportamento antigo mantido)
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t - 600_000 }, abaExiste: false });
  await m.tique();
  assert.strictEqual(m.chamadas.create.length, 1, 'aba fechada é reaberta');

  // desligada: não faz nada
  m = montar({ agora, ttAuto: undefined });
  await m.tique();
  assert.deepStrictEqual([m.chamadas.update.length, m.chamadas.create.length], [0, 0], 'desligada não mexe');

  console.log('ok aba da automação: recarrega quando trava, sem loop');
})().catch((e) => { console.error(e); process.exit(1); });
