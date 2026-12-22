// A aba fixada da automação do TikTok caiu numa página de erro do Chrome (02/12, pedido das 09:44
// sem NF-e nem etiqueta): o script some e a aba não se recupera. O background precisa recarregá-la
// quando o sinal da dona passa de 3 min, sem recarregar em loop. Roda background.js com Chrome falso.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const codigo = fs.readFileSync(path.join(__dirname, '..', 'extensao-chrome', 'background.js'), 'utf8');

function montar({ agora, ttAuto, mlAuto, versaoDisco = '1.0.0', acessoMl = true, abaExiste = true, sessao: sess = { ttAba: 7 }, abas: abasIni, app }) {
  const local = { ttAuto, mlAuto };
  const sessao = { ...sess };
  const chamadas = { update: [], create: [], remove: [], group: [], ungroup: [], reload: 0, avisos: [] };
  let proxId = 99;
  // abas abertas: por padrão a 7 (dona) já no grupo
  const abas = new Map((abasIni || (abaExiste ? [{ id: 7, groupId: 1 }] : [])).map((a) => [a.id, { url: 'https://seller-br.tiktok.com/order', pinned: false, groupId: -1, windowId: 1, ...a }]));
  const grupos = new Map([[1, { id: 1, title: 'Automação TikTok', windowId: 1 }]]);
  const ouvintes = { alarme: [], atualizou: [], removeu: [], msg: [] };
  const evento = (lista) => ({ addListener: (f) => lista && lista.push(f) });
  const area = (m) => ({
    get: async (k) => (typeof k === 'string' ? { [k]: m[k] } : { ...m }),
    set: async (o) => Object.assign(m, o),
    remove: async (k) => { delete m[k]; },
  });
  const chrome = {
    storage: { local: area(local), session: area(sessao), onChanged: evento() },
    tabs: {
      get: async (id) => { const t = abas.get(id); if (!t) throw new Error('sem aba'); return { ...t }; },
      update: async (id, o) => { if (o.url) chamadas.update.push([id, o.url]); Object.assign(abas.get(id), o); },
      create: async (o) => { chamadas.create.push(o.url); const t = { id: proxId++, url: o.url, pinned: !!o.pinned, groupId: -1, windowId: 1 }; abas.set(t.id, t); return { ...t }; },
      ungroup: async (ids) => { for (const i of [].concat(ids)) { chamadas.ungroup.push(i); abas.get(i).groupId = -1; } },
      sendMessage: async (id, m) => { chamadas.avisos.push([id, m.tipo]); },
      onRemoved: evento(ouvintes.removeu),
      query: async (q) => {
        const casa = (u) => [].concat(q.url).some((p) => new RegExp('^' + p.replace(/[.?]/g, '\\$&').replace(/\*/g, '.*') + '$').test(u));
        return [...abas.values()].filter((t) => (q.groupId === undefined || t.groupId === q.groupId) && (q.pinned === undefined || t.pinned === q.pinned) && (!q.url || casa(t.url))).map((t) => ({ ...t }));
      },
      onUpdated: evento(ouvintes.atualizou),
      remove: async (ids) => { for (const i of [].concat(ids)) { chamadas.remove.push(i); abas.delete(i); } },
      group: async (o) => { const gid = o.groupId || (Math.max(...grupos.keys()) + 1); if (!grupos.has(gid)) grupos.set(gid, { id: gid, title: '', windowId: 1 }); for (const i of o.tabIds) abas.get(i).groupId = gid; chamadas.group.push([gid, o.tabIds]); return gid; },
    },
    tabGroups: {
      query: async (q) => [...grupos.values()].filter((g) => (!q.title || g.title === q.title) && (q.windowId === undefined || g.windowId === q.windowId)),
      update: async (id, o) => Object.assign(grupos.get(id), o),
    },
    permissions: { contains: async () => acessoMl },
    alarms: { create() {}, onAlarm: evento(ouvintes.alarme) },
    runtime: { onMessage: evento(ouvintes.msg), onStartup: evento(), onInstalled: evento(), getManifest: () => ({ version: '1.0.0' }), getURL: (f) => 'chrome-extension://x/' + f, reload: () => { chamadas.reload++; } },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {}, setTitle() {} },
  };
  const DataFalsa = class extends Date { static now() { return agora.t; } };
  const ctx = { chrome, fetch: async (u) => ({ ok: true, json: async () => (String(u).endsWith('manifest.json') ? { version: versaoDisco } : String(u).endsWith('/api/pulso') && app ? { automacao: app } : {}) }), Date: DataFalsa, console, setTimeout, Promise };
  vm.runInNewContext(codigo, ctx);
  const tique = async () => { for (const f of ouvintes.alarme) f({ name: 'pendencias' }); await new Promise((r) => setTimeout(r, 20)); };
  // a pessoa arrasta a aba para fora do grupo (o Chrome avisa groupId -1)
  const soltar = async (id) => { const t = abas.get(id); t.groupId = -1; for (const f of ouvintes.atualizou) f(id, { groupId: -1 }, { ...t }); await new Promise((r) => setTimeout(r, 20)); };
  const mensagem = (msg, de = {}) => new Promise((ok) => { let r; for (const f of ouvintes.msg) { if (f(msg, de, ok) === true) r = true; } if (!r) setTimeout(() => ok(undefined), 20); });
  return { chamadas, tique, sessao, abas, grupos, local, soltar, mensagem };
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

  // 02/12: extensão recarregada (sessão zerada) com 4 abas fixadas do TikTok abertas: adota uma,
  // fecha as outras 3, põe no grupo e NÃO abre outra
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t - 30_000 }, sessao: {}, abas: [1, 2, 3, 4].map((id) => ({ id, pinned: true })) });
  await m.tique();
  assert.strictEqual(m.chamadas.create.length, 0, 'não abre aba nova quando já existe uma');
  assert.deepStrictEqual(m.chamadas.remove.sort(), [2, 3, 4], 'fecha as fixadas sobrando');
  assert.strictEqual(m.sessao.ttAba, 1, 'adota a que já existe');
  assert.ok(!m.abas.get(1).pinned && m.abas.get(1).groupId === 1, 'aba vai para o grupo da automação');
  assert.strictEqual(m.grupos.get(1).title, 'Automação', 'grupo antigo "Automação TikTok" renomeado');
  // de novo, várias rodadas: continua uma só
  for (let i = 0; i < 5; i++) { agora.t += 60_000; await m.tique(); }
  assert.deepStrictEqual([m.abas.size, m.chamadas.create.length], [1, 0], 'continua uma aba só');

  // nenhuma aba: abre uma e cria o grupo
  m = montar({ agora, ttAuto: { dono: 'icone', quando: agora.t }, sessao: {}, abas: [] });
  await m.tique();
  assert.strictEqual(m.chamadas.create.length, 1, 'sem aba nenhuma abre uma');
  assert.ok(m.abas.get(99).groupId !== -1 && !m.abas.get(99).pinned, 'aba nova nasce no grupo, sem fixar');

  // aba do TikTok da pessoa (sem fixar, fora do grupo) nunca é fechada nem adotada
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t }, abas: [{ id: 7, groupId: 1 }, { id: 50 }] });
  await m.tique();
  assert.deepStrictEqual([m.chamadas.remove, m.abas.has(50)], [[], true], 'aba de trabalho intacta');

  // 15/12: um grupo só. Abas soltas do Mercado Livre e do TikTok ficam soltas; nenhum grupo
  // "Mercado Livre" ou "TikTok Shop" é criado; grupo da pessoa fica como está; nada é fechado
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t }, mlAuto: { dono: 'app', quando: agora.t }, sessao: { ttAba: 7, mlAba: 8 }, abas: [
    { id: 7, groupId: 1 },
    { id: 8, groupId: 1, url: 'https://vendedores.mercadolivre.com.br/vendas/omni/lista?filters=TAB_TODAY' },
    { id: 20, url: 'https://vendedores.mercadolivre.com.br/vendas/omni/lista' },
    { id: 21, url: 'https://www.mercadolivre.com.br/anuncios/MLB1/modificar' },
    { id: 22, url: 'https://seller-br.tiktok.com/product/manage' },
    { id: 23, url: 'https://vendedores.mercadolivre.com.br/publicidade', groupId: 50 },
  ] });
  m.grupos.set(50, { id: 50, title: 'Meu grupo', windowId: 1 });
  for (let i = 0; i < 3; i++) { agora.t += 60_000; await m.tique(); }
  const titulo = (id) => (m.grupos.get(m.abas.get(id).groupId) || {}).title;
  assert.deepStrictEqual([m.abas.get(20).groupId, m.abas.get(21).groupId, m.abas.get(22).groupId, titulo(23), titulo(7), titulo(8)], [-1, -1, -1, 'Meu grupo', 'Automação', 'Automação'], 'só o grupo Automação; abas soltas ficam soltas');
  assert.deepStrictEqual([m.chamadas.remove, [...m.grupos.values()].map((g) => g.title).sort()], [[], ['Automação', 'Meu grupo']], 'nenhum grupo novo, nada fechado');

  // 02/12: Mercado Livre ligado no app: abre a aba dele no MESMO grupo da do TikTok
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t }, mlAuto: { dono: 'app', quando: agora.t } });
  await m.tique();
  assert.strictEqual(m.chamadas.create.length, 1, 'abre a aba do Mercado Livre');
  assert.ok(/vendedores\.mercadolivre\.com\.br\/vendas\/omni\/lista/.test(m.chamadas.create[0]));
  assert.strictEqual(m.abas.get(99).groupId, 1, 'aba do ML no grupo Automação, junto com a do TikTok');
  assert.strictEqual(m.sessao.mlAba, 99);
  // rodadas seguintes: continua uma aba de cada loja
  for (let i = 0; i < 3; i++) { agora.t += 60_000; await m.tique(); }
  assert.deepStrictEqual([m.abas.size, m.chamadas.create.length], [2, 1], 'uma aba de cada loja');
  // aba que a pessoa abriu a partir do grupo (o Chrome põe no mesmo grupo): sai do grupo, nunca é fechada
  m.abas.set(60, { id: 60, url: 'https://www.mercadolivre.com.br/anuncios/MLB1/modificar', pinned: false, groupId: 1, windowId: 1 });
  agora.t += 60_000; await m.tique();
  assert.deepStrictEqual([m.abas.has(60), m.chamadas.ungroup, m.abas.get(60).groupId, m.chamadas.remove], [true, [60], -1, []], 'aba da pessoa sai da Automação, fica solta e nunca é fechada');
  // 15/12: a pessoa duplica a lista de vendas dentro do grupo: a cópia é dela, não fecha nem é usada
  m.abas.set(61, { id: 61, url: 'https://vendedores.mercadolivre.com.br/vendas/omni/lista?filters=TAB_NEXT_DAYS', pinned: false, groupId: 1, windowId: 1 });
  for (let i = 0; i < 3; i++) { agora.t += 60_000; await m.tique(); }
  assert.deepStrictEqual([m.chamadas.remove, m.abas.get(61).groupId, m.sessao.mlAba], [[], -1, 99], 'cópia da pessoa fica aberta, solta, e a automação segue na dela');
  assert.ok(m.sessao.abasLivres.includes(61) && m.sessao.abasLivres.includes(60), 'cópias viram abas da pessoa');
  // a pessoa tira a própria aba da automação do grupo: a aba fica com ela (sem automação) e outra abre no grupo
  await m.soltar(99);
  agora.t += 60_000; await m.tique();
  assert.deepStrictEqual([m.abas.get(99).groupId, m.chamadas.avisos.some(([id, t]) => id === 99 && t === 'naoSouAuto'), m.chamadas.remove.includes(99)], [-1, true, false], 'aba tirada do grupo vira da pessoa e não fecha');
  assert.ok(m.sessao.mlAba && m.sessao.mlAba !== 99 && m.abas.get(m.sessao.mlAba).groupId === 1, 'automação abre outra aba no grupo');
  const abertas = m.chamadas.create.length;
  for (let i = 0; i < 3; i++) { agora.t += 60_000; await m.tique(); }
  assert.deepStrictEqual([m.chamadas.create.length, m.abas.get(99).groupId, m.abas.get(60).groupId], [abertas, -1, -1], 'abas da pessoa nunca voltam para grupo');
  // fechou a aba da pessoa: sai da lista
  m.abas.delete(60); m.abas.delete(61);
  agora.t += 60_000; await m.tique();
  // aviso: "Abrir nova guia" abre a página numa guia da pessoa, fora de grupo
  const r = await m.mensagem({ tipo: 'abrirLivre', url: 'https://vendedores.mercadolivre.com.br/vendas/omni/lista?filters=TAB_TODAY' }, { tab: { id: m.sessao.mlAba, windowId: 1 } });
  assert.ok(r && r.ok && m.abas.get(r.id).groupId === -1 && m.sessao.abasLivres.includes(r.id), 'guia nova é da pessoa');
  agora.t += 60_000; await m.tique();
  assert.strictEqual(m.abas.get(r.id).groupId, -1, 'guia nova nunca é agrupada');
  const r2 = await m.mensagem({ tipo: 'abrirLivre', url: 'https://exemplo.com/' }, {});
  assert.ok(r2 && !r2.ok, 'só abre página das lojas');
  // aviso: "Interromper a automação" desliga a loja (pela ponte) e fecha só a aba dela
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t }, mlAuto: { dono: 'app', quando: agora.t }, sessao: { ttAba: 7, mlAba: 8 },
    abas: [{ id: 7, groupId: 1 }, { id: 8, groupId: 1, url: 'https://vendedores.mercadolivre.com.br/vendas/omni/lista?filters=TAB_TODAY' }] });
  const ri = await m.mensagem({ tipo: 'interromper', loja: 'mercadoLivre' }, { tab: { id: 8, windowId: 1 } });
  agora.t += 60_000; await m.tique();
  assert.deepStrictEqual([ri && ri.ok, m.local.mlAuto.dono, m.chamadas.remove, m.abas.has(7)], [true, null, [8], true], 'interromper desliga o ML e fecha só a aba dele');
  // ML desligado no app: fecha só a aba dele; a do TikTok continua
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t }, mlAuto: { dono: null }, sessao: { ttAba: 7, mlAba: 8 },
    abas: [{ id: 7, groupId: 1 }, { id: 8, groupId: 1, url: 'https://vendedores.mercadolivre.com.br/vendas/omni/lista?filters=TAB_TODAY' }] });
  await m.tique();
  assert.deepStrictEqual([m.chamadas.remove, m.abas.has(7), m.chamadas.create.length], [[8], true, 0], 'ML desligado fecha só a aba dele');

  // 14/12: TikTok desligado em Configurações: nada abre, nada é agrupado, e o que a extensão tinha ligado se desliga
  const semTt = { tiktok: false, mercadoLivre: false };
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t }, app: semTt, abas: [{ id: 7, groupId: 1 }, { id: 50 }, { id: 51, pinned: true }] });
  for (let i = 0; i < 3; i++) { agora.t += 60_000; await m.tique(); }
  assert.deepStrictEqual([m.local.ttAuto.dono, m.chamadas.create, m.chamadas.group, m.chamadas.remove], [null, [], [], [7]], 'desligado no app: fecha só a aba da automação');
  assert.ok(m.abas.get(50).groupId === -1 && m.abas.get(51).pinned, 'abas da pessoa intactas, sem grupo');
  // ligado no app: abre
  m = montar({ agora, app: { tiktok: true, mercadoLivre: false }, sessao: {}, abas: [] });
  await m.tique();
  assert.strictEqual(m.chamadas.create.length, 1, 'ligado no app abre a aba');

  // 03/12: extensão recarregada (sessão vazia) com as duas abas já no grupo: adota, não abre outra
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t }, mlAuto: { dono: 'app', quando: agora.t }, sessao: {},
    abas: [{ id: 7, groupId: 1 }, { id: 8, groupId: 1, url: 'https://vendedores.mercadolivre.com.br/vendas/omni/lista?filters=TAB_TODAY' }] });
  for (let i = 0; i < 3; i++) { agora.t += 60_000; await m.tique(); }
  assert.deepStrictEqual([m.chamadas.create, m.chamadas.remove, m.sessao.ttAba, m.sessao.mlAba], [[], [], 7, 8], 'já aberto no grupo: não abre de novo');
  // 03/12: sem acesso ao site do ML (Chrome "em sites específicos"): não abre aba nova a cada rodada
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t }, mlAuto: { dono: 'app', quando: agora.t }, acessoMl: false });
  for (let i = 0; i < 3; i++) { agora.t += 60_000; await m.tique(); }
  assert.strictEqual(m.chamadas.create.length, 0, 'sem acesso ao ML não abre aba (só a pendência)');

  // 03/12: versão nova na pasta (a velha seguia abrindo abas repetidas): recarrega sozinha, sem loop e sem mexer em aba
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t }, versaoDisco: '1.0.1', abaExiste: false, sessao: {} });
  await m.tique();
  assert.deepStrictEqual([m.chamadas.reload, m.chamadas.create.length], [1, 0], 'versão nova recarrega antes de abrir aba');
  agora.t += 60_000; await m.tique();
  assert.strictEqual(m.chamadas.reload, 1, 'não recarrega em loop');
  m = montar({ agora, ttAuto: { dono: 'aba-1', quando: agora.t } });
  await m.tique();
  assert.strictEqual(m.chamadas.reload, 0, 'mesma versão não recarrega');

  // 22/12/2026: login caiu (página de entrada): não recarrega sem parar; de volta à loja, volta ao normal
  const relogio = { t: 5e9 };
  m = montar({ agora: relogio, ttAuto: { dono: 'icone', quando: 5e9 - 600000 }, abas: [{ id: 7, groupId: 1, url: 'https://seller-br.tiktok.com/account/login?redirect=x' }] });
  await m.tique();
  assert.deepStrictEqual([m.chamadas.update.length, m.local.loginCaiu_tiktok], [0, true], 'login caído avisa e não recarrega');
  m.abas.get(7).url = 'https://seller-br.tiktok.com/order';
  await m.tique();
  assert.deepStrictEqual([m.chamadas.update.length, m.local.loginCaiu_tiktok], [1, false], 'entrou de novo: volta a cuidar da aba');

  console.log('ok aba da automação: recarrega quando trava, sem loop, uma aba por loja no grupo Automação');
})().catch((e) => { console.error(e); process.exit(1); });
