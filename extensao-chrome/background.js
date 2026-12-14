// Ícone com pendências: consulta a ponte local a cada minuto e mostra quantas há, em vermelho.
// Pendência = impressora/ponte com problema, etiqueta com erro na fila, pedido parado (sem NF-e)
// ou automação que parou (Mercado Livre na ponte; TikTok avisa por mensagem desta extensão).
'use strict';
const PONTE = 'http://127.0.0.1:9100';
try { importScripts('robo-tiktok.js'); } catch (_) { /* ambiente de teste sem importScripts */ }

async function atualizar() {
  let lista;
  try {
    const r = await fetch(`${PONTE}/api/pendencias`, { cache: 'no-store' });
    lista = (await r.json()).pendencias || [];
  } catch (_) {
    lista = [{ tipo: 'impressora', texto: 'A ponte da impressora não está respondendo neste computador' }];
  }
  await chrome.storage.local.set({ pendencias: lista, conferido: Date.now() });
  await chrome.action.setBadgeBackgroundColor({ color: lista.length ? '#DC2626' : '#16A34A' });
  await chrome.action.setBadgeText({ text: lista.length ? String(Math.min(lista.length, 99)) : '' });
  await chrome.action.setTitle({ title: lista.length ? `Etiqueta Térmica: ${lista.length} pendência(s)` : 'Etiqueta Térmica: tudo certo' });
}

// endereços dos pedidos do TikTok (rua, número, complemento...) para a ponte escrever na ordem certa
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.tipo !== 'enderecos' || !Array.isArray(msg.lista)) return;
  fetch(`${PONTE}/api/tiktok/enderecos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lista: msg.lista.slice(0, 50) }) }).catch(() => {});
});

// arquivos de etiqueta do TikTok lidos da página (sem baixar): a ponte imprime; ok=false faz a página baixar
chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  if (!msg || msg.tipo !== 'arquivos' || !Array.isArray(msg.arquivos)) return;
  fetch(`${PONTE}/api/tiktok/arquivos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ arquivos: msg.arquivos.slice(0, 20) }) })
    .then((r) => r.json().then((j) => responder({ ok: r.ok && !j.erro, ...j })))
    .catch(() => responder({ ok: false }));
  return true; // resposta assíncrona
});

// a automação pergunta quais rastreios do TikTok já saíram na térmica (para reimprimir o que faltou)
chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  if (!msg || msg.tipo !== 'impressos') return;
  fetch(`${PONTE}/api/tiktok/impressos`, { cache: 'no-store' }).then((r) => r.json()).then((j) => responder({ ok: true, rastreios: j.rastreios || [] }))
    .catch(() => responder({ ok: false, rastreios: [] }));
  return true; // resposta assíncrona
});

// a automação do Mercado Livre pergunta quais envios já saíram na térmica (nunca imprime duas vezes)
chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  if (!msg || msg.tipo !== 'mlImpressos') return;
  fetch(`${PONTE}/api/ml/impressos`, { cache: 'no-store' }).then((r) => r.json()).then((j) => responder({ ok: true, envios: j.envios || [] }))
    .catch(() => responder({ ok: false, envios: [] }));
  return true; // resposta assíncrona
});
// comprador e apelido de cada envio do Mercado Livre (lidos na lista de vendas): a busca da Fila usa
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.tipo !== 'compradores' || !Array.isArray(msg.compradores)) return;
  fetch(`${PONTE}/api/ml/compradores`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ compradores: msg.compradores.slice(0, 200) }) }).catch(() => {});
});
// peso e medidas do pacote lidos dos pedidos do TikTok: a Separação sugere a embalagem
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.tipo !== 'medidas' || !Array.isArray(msg.produtos)) return;
  fetch(`${PONTE}/api/produtos/medidas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ produtos: msg.produtos.slice(0, 200) }) }).catch(() => {});
});
// pedidos ainda em aberto numa loja: a ponte solta da Separação o que já saiu da fila
chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  if (!msg || msg.tipo !== 'abertos' || !['mercadoLivre', 'tiktok'].includes(msg.loja) || !Array.isArray(msg.pedidos)) return;
  fetch(`${PONTE}/api/automacao/abertos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ loja: msg.loja, pedidos: msg.pedidos.slice(0, 2000), completo: msg.completo === true }) })
    .then((r) => r.json()).then((j) => responder({ ok: true, ...j })).catch(() => responder({ ok: false }));
  return true;
});

// a automação do TikTok (página) avisa quando para ou volta a funcionar
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.tipo !== 'pendencia') return;
  fetch(`${PONTE}/api/pendencias/extensao`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fonte: msg.fonte, texto: msg.texto || null }) })
    .catch(() => {}).finally(atualizar);
});

// ---------- abas próprias da automação (TikTok e Mercado Livre) ----------
// A automação troca de página a cada minuto. Para nunca levar a aba onde a pessoa trabalha, cada loja
// roda numa aba aberta aqui, as duas no grupo "Automação" (recolhido, em segundo plano). Uma aba por loja
// (02/12/2026: abriram 4 fixadas do TikTok): o id em storage.session some quando a extensão é recarregada,
// mas a aba continua lá; sem id, adota a que já está no grupo em vez de abrir outra e fecha as sobrando.
const URL_PEDIDOS = 'https://seller-br.tiktok.com/order?selected_sort=1&tab=to_ship';
const URL_ML = 'https://vendedores.mercadolivre.com.br/vendas/omni/lista?filters=TAB_TODAY&subFilters=&search=&limit=50&offset=0&startPeriod=';
const GRUPO = 'Automação';
const GRUPOS_ANTIGOS = ['Automação TikTok'];
const LOJAS_AUTO = {
  tiktok: { chave: 'ttAba', url: URL_PEDIDOS, host: /^https:\/\/seller-br\.tiktok\.com\//, pagina: /^https:\/\/seller-br\.tiktok\.com\/order/, auto: 'ttAuto', sinal: (r) => r.ttAuto && r.ttAuto.quando, recarga: 'ttRecarga', fixadaAntiga: 'https://seller-br.tiktok.com/*' },
  mercadoLivre: { chave: 'mlAba', url: URL_ML, host: /^https:\/\/[a-z]+\.mercadolivre\.com\.br\//, pagina: /\.mercadolivre\.com\.br\/(vendas\/omni\/lista|invoices\/order)/, auto: 'mlAuto', sinal: (r) => r.mlSinal, recarga: 'mlRecarga' },
};
async function gruposAuto() {
  const gs = [];
  try {
    for (const titulo of [GRUPO, ...GRUPOS_ANTIGOS]) gs.push(...(await chrome.tabGroups.query({ title: titulo })));
    // grupo antigo "Automação TikTok" vira "Automação"
    for (const g of gs) if (g.title !== GRUPO) { await chrome.tabGroups.update(g.id, { title: GRUPO }); g.title = GRUPO; }
  } catch (_) { /* sem tabGroups */ }
  return gs;
}
async function abasCandidatas(loja) {
  const L = LOJAS_AUTO[loja];
  const lista = [];
  try { for (const g of await gruposAuto()) lista.push(...(await chrome.tabs.query({ groupId: g.id }))); } catch (_) { /* nada */ }
  if (L.fixadaAntiga) { try { lista.push(...(await chrome.tabs.query({ url: L.fixadaAntiga, pinned: true }))); } catch (_) { /* nada */ } }
  const vistos = new Set();
  return lista.filter((t) => L.host.test(t.url || t.pendingUrl || '') && !vistos.has(t.id) && vistos.add(t.id));
}
async function agrupar(id) {
  try {
    const t = await chrome.tabs.get(id);
    if (t.pinned) await chrome.tabs.update(id, { pinned: false }); // aba fixada não entra em grupo
    const [g] = (await gruposAuto()).filter((x) => x.windowId === t.windowId);
    const gid = await chrome.tabs.group(g ? { groupId: g.id, tabIds: [id] } : { tabIds: [id] });
    if (!g) await chrome.tabGroups.update(gid, { title: GRUPO, color: 'red', collapsed: true });
  } catch (_) { /* sem tabGroups: segue sem grupo */ }
}
// loja desligada em Configurações: nenhuma aba, nenhum grupo
const ligadaNoApp = async (loja) => { const k = LOJAS_AUTO[loja].auto; const r = (await chrome.storage.local.get(k))[k]; return !!(r && r.dono); };
// desligou: fecha só a aba que a própria automação abriu (a guardada, ou a página dela no grupo Automação)
async function fecharAbaAuto(loja) {
  const L = LOJAS_AUTO[loja];
  const guardado = (await chrome.storage.session.get(L.chave))[L.chave];
  const noGrupo = [];
  try { for (const titulo of [GRUPO, ...GRUPOS_ANTIGOS]) for (const g of await chrome.tabGroups.query({ title: titulo })) noGrupo.push(...(await chrome.tabs.query({ groupId: g.id }))); } catch (_) { /* sem tabGroups */ }
  const fechar = noGrupo.filter((t) => L.host.test(t.url || t.pendingUrl || '') && (t.id === guardado || L.pagina.test(t.url || t.pendingUrl || ''))).map((t) => t.id);
  if (fechar.length) { try { await chrome.tabs.remove(fechar); } catch (_) { /* já fechadas */ } }
  if (guardado) await chrome.storage.session.remove(L.chave);
}
async function abaAuto(loja = 'tiktok') {
  const L = LOJAS_AUTO[loja];
  if (!(await ligadaNoApp(loja))) return null;
  const guardado = (await chrome.storage.session.get(L.chave))[L.chave];
  const candidatas = await abasCandidatas(loja);
  let id = null;
  if (guardado) { try { const t = await chrome.tabs.get(guardado); id = t && t.id; } catch (_) { id = null; } }
  if (!id && candidatas.length) { id = candidatas[0].id; await chrome.storage.session.set({ [L.chave]: id }); }
  // sobrando: fecha só cópia da própria automação; aba que a pessoa abriu a partir do grupo (o Chrome põe
  // no mesmo grupo) sai do grupo, nunca é fechada
  const sobrando = candidatas.filter((t) => t.id !== id);
  const copias = sobrando.filter((t) => L.pagina.test(t.url || t.pendingUrl || '')).map((t) => t.id);
  const daPessoa = sobrando.filter((t) => !copias.includes(t.id)).map((t) => t.id);
  if (copias.length) { try { await chrome.tabs.remove(copias); } catch (_) { /* já fechadas */ } }
  if (daPessoa.length) { try { await chrome.tabs.ungroup(daPessoa); } catch (_) { /* nada */ } }
  if (id) {
    try { const t = await chrome.tabs.get(id); if (t.pinned || t.groupId === -1 || t.groupId === undefined) await agrupar(id); } catch (_) { /* nada */ }
  }
  return id;
}
const abasAuto = async () => ({ tiktok: await abaAuto('tiktok'), mercadoLivre: await abaAuto('mercadoLivre') });
// sinal da página velho há mais de 3 min (ela grava a cada 30-60 s); recarrega no máximo a cada 3 min
const SEM_SINAL = 3 * 60 * 1000;
async function abaTravada(loja, sinal, agora = Date.now()) {
  if (!sinal || agora - (Number(sinal) || 0) <= SEM_SINAL) return false;
  const chave = LOJAS_AUTO[loja].recarga;
  const ultima = (await chrome.storage.session.get(chave))[chave];
  if (agora - (Number(ultima) || 0) <= SEM_SINAL) return false;
  await chrome.storage.session.set({ [chave]: agora });
  return true;
}
let abrindo = null;
function garantirAbaAuto() {
  if (abrindo) return abrindo;
  abrindo = (async () => {
    const reg = await chrome.storage.local.get(['ttAuto', 'mlAuto', 'mlSinal']);
    for (const loja of Object.keys(LOJAS_AUTO)) {
      const L = LOJAS_AUTO[loja];
      const ligada = !!(reg[L.auto] && reg[L.auto].dono);
      if (!ligada) { await fecharAbaAuto(loja); continue; }
      const id = await abaAuto(loja);
      // sem acesso ao site do ML o Chrome esconde o endereço das abas e o script não entra: abrir outra
      // aba não adianta (03/12/2026: abria uma nova a cada rodada). Fica só a pendência pedindo o acesso.
      if (!id && loja === 'mercadoLivre' && !(await temAcessoMl())) continue;
      if (id) {
        // a aba existe mas parou de dar sinal (página de erro, loja fora do ar, aba congelada): recarrega
        if (await abaTravada(loja, L.sinal(reg))) await chrome.tabs.update(id, { url: L.url });
        continue;
      }
      const t = await chrome.tabs.create({ url: L.url, active: false });
      await chrome.storage.session.set({ [L.chave]: t.id });
      await agrupar(t.id);
      if (!(await ligadaNoApp(loja))) { await fecharAbaAuto(loja); continue; } // desligou enquanto a aba abria
      if (loja === 'tiktok') await chrome.storage.local.set({ ttAuto: { dono: 'icone', quando: Date.now() } }); // a aba nova assume já
      else await chrome.storage.local.set({ mlSinal: Date.now() });
    }
  })().catch(() => {}).finally(() => { abrindo = null; });
  return abrindo;
}
chrome.runtime.onMessage.addListener((msg, de, responder) => {
  if (!msg || msg.tipo !== 'souAuto') return;
  const loja = msg.loja === 'mercadoLivre' ? 'mercadoLivre' : 'tiktok';
  abaAuto(loja).then((id) => responder({ sou: !!id && !!de.tab && de.tab.id === id }));
  return true;
});
// relógio para a aba da automação: em segundo plano o Chrome freia o relógio da página
chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  if (!msg || msg.tipo !== 'dormir') return;
  setTimeout(() => responder(true), Math.max(0, Math.min(Number(msg.ms) || 0, 120000)));
  return true;
});
chrome.storage.onChanged.addListener((m, area) => { if (area === 'local' && (m.ttAuto || m.mlAuto)) garantirAbaAuto(); });

// ---------- pulso para a ponte (watchdog, doc/WATCHDOG.md) ----------
// A cada minuto prova que o caminho Chrome -> ponte funciona (com preflight, como os envios de verdade)
// e leva o estado da automação do TikTok, a última conferência e os pedidos parados por dado fiscal.
// A resposta traz o que a pessoa escolheu em Configurações > Impressão automática: só o app liga e desliga.
const ORIGENS_ML = ['https://vendedores.mercadolivre.com.br/*', 'https://myaccount.mercadolivre.com.br/*'];
async function temAcessoMl() { try { return await chrome.permissions.contains({ origins: ORIGENS_ML }); } catch (_) { return true; } }
async function pulso() {
  const { ttAuto, ttConferencia, ttFiscais: fiscaisAba, ttRobo, mlAuto, mlFiscais } = await chrome.storage.local.get(['ttAuto', 'ttConferencia', 'ttFiscais', 'ttRobo', 'mlAuto', 'mlFiscais']);
  // pedidos travados por cadastro: os da aba e os do robô sem aba (um pedido só uma vez)
  const roboFiscais = Object.entries((ttRobo && ttRobo.travados) || {}).map(([pedido, t]) => ({ pedido, motivo: t.motivo || '', quando: t.quando || 0, produtos: [] }));
  const ttFiscais = [...(Array.isArray(fiscaisAba) ? fiscaisAba : []), ...roboFiscais.filter((r) => !(fiscaisAba || []).some((f) => f.pedido === r.pedido))];
  const corpo = {
    automacao: !!(ttAuto && ttAuto.dono), sinalAba: (ttAuto && Number(ttAuto.quando)) || 0,
    conferencia: (ttConferencia && ttConferencia.res) || '', fiscais: Array.isArray(ttFiscais) ? ttFiscais.slice(0, 50) : [],
    fiscaisMl: mlAuto && mlAuto.dono && Array.isArray(mlFiscais) ? mlFiscais.slice(0, 50) : [],
    versao: chrome.runtime.getManifest().version,
    // Chrome com acesso "em sites específicos": o script do ML não entra na aba e nada acontece (03/12/2026)
    semAcessoMl: !!(mlAuto && mlAuto.dono) && !(await temAcessoMl()),
  };
  const r = await fetch(`${PONTE}/api/pulso`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  const j = await r.json();
  const quer = j && j.automacao;
  if (quer && typeof quer.mercadoLivre === 'boolean' && quer.mercadoLivre !== !!(mlAuto && mlAuto.dono)) {
    await chrome.storage.local.set({ mlAuto: { dono: quer.mercadoLivre ? 'app' : null, quando: Date.now() } });
  }
  if (!quer || typeof quer.tiktok !== 'boolean' || quer.tiktok === corpo.automacao) return;
  await chrome.storage.local.set({ ttAuto: { dono: quer.tiktok ? 'icone' : null, quando: Date.now() } });
}
// produto corrigido na aba de edição (produto.js): a automação tenta a NF-e de novo na hora
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.tipo !== 'fiscalAjustado') return;
  chrome.storage.local.set({ ttTentarJa: Date.now() });
});

// ---------- grupos das lojas (02/12/2026) ----------
// Abas do Mercado Livre (vendedor) e do TikTok Shop ficam cada uma no seu grupo, recolhível. Só mexe
// em aba solta (fora de grupo e não fixada): grupo montado pela pessoa fica como está, e nenhuma aba é
// fechada. As abas da automação (TikTok e Mercado Livre) ficam no grupo próprio "Automação".
const GRUPOS_LOJA = [
  { loja: 'mercadoLivre', titulo: 'Mercado Livre', cor: 'yellow', url: ['https://*.mercadolivre.com.br/*', 'https://*.mercadolibre.com/*'] },
  { loja: 'tiktok', titulo: 'TikTok Shop', cor: 'grey', url: ['https://seller-br.tiktok.com/*'] },
];
let agrupando = null;
function agruparLojas() {
  if (agrupando) return agrupando;
  agrupando = (async () => {
    const { ttAba, mlAba } = await chrome.storage.session.get(['ttAba', 'mlAba']);
    for (const g of GRUPOS_LOJA) {
      if (!(await ligadaNoApp(g.loja))) continue; // loja desligada no app: não mexe nas abas dela
      const soltas = (await chrome.tabs.query({ url: g.url })).filter((t) => !t.pinned && (t.groupId === -1 || t.groupId === undefined) && t.id !== ttAba && t.id !== mlAba);
      const porJanela = new Map();
      for (const t of soltas) { if (!porJanela.has(t.windowId)) porJanela.set(t.windowId, []); porJanela.get(t.windowId).push(t.id); }
      for (const [windowId, ids] of porJanela) {
        const [existe] = await chrome.tabGroups.query({ title: g.titulo, windowId });
        const gid = await chrome.tabs.group(existe ? { groupId: existe.id, tabIds: ids } : { tabIds: ids, createProperties: { windowId } });
        if (!existe) await chrome.tabGroups.update(gid, { title: g.titulo, color: g.cor });
      }
    }
  })().catch(() => {}).finally(() => { agrupando = null; });
  return agrupando;
}
// aba nova ou que mudou de endereço: agrupa assim que carrega (a da automação é agrupada antes, em abaAuto)
chrome.tabs.onUpdated.addListener((_id, mud) => { if (mud.status === 'complete') abasAuto().then(agruparLojas); });

// ---------- versão nova na pasta: recarrega sozinha (03/12/2026) ----------
// A extensão é carregada da pasta do projeto. O Chrome só lê os arquivos novos quando alguém clica em
// recarregar em chrome://extensions; até lá a versão velha continuava abrindo abas repetidas. A cada
// minuto compara a versão da pasta com a que está rodando e, se mudou, recarrega (no máximo 1 vez a cada 10 min).
async function versaoNova(agora = Date.now()) {
  try {
    const r = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
    const noDisco = String((await r.json()).version || '');
    if (!noDisco || noDisco === chrome.runtime.getManifest().version) return false;
    const { extRecarga } = await chrome.storage.local.get('extRecarga');
    if (agora - (Number(extRecarga) || 0) < 10 * 60000) return false;
    await chrome.storage.local.set({ extRecarga: agora });
    chrome.runtime.reload();
    return true;
  } catch (_) { return false; }
}

// ---------- robô do TikTok sem aba (06/12/2026, robo-tiktok.js) ----------
// Com a impressão automática do TikTok ligada, a cada minuto emite a NF-e e imprime pela API, sem aba.
// Pedidos de impressão à mão (painel da ponte) chegam por /api/tiktok/robo-imprimir.
const roboTT = globalThis.RoboTikTok ? globalThis.RoboTikTok.criarRobo({
  fetch: (...a) => fetch(...a),
  ler: async (k) => (await chrome.storage.local.get(k))[k],
  gravar: (o) => chrome.storage.local.set(o),
  agora: () => Date.now(),
  esperar: (ms) => new Promise((ok) => setTimeout(ok, ms)),
}) : null;
async function rodadaRobo() {
  if (!roboTT) return;
  const { ttAuto } = await chrome.storage.local.get('ttAuto');
  if (!(ttAuto && ttAuto.dono)) return; // desligada: o robô também para
  let imprimir = [];
  try { const r = await fetch(`${PONTE}/api/tiktok/robo-imprimir`, { cache: 'no-store' }); imprimir = ((await r.json()) || {}).rastreios || []; } catch (_) { /* ponte fora */ }
  await roboTT.rodada({ imprimir, forcar: imprimir.length > 0 }).catch(() => {});
}
chrome.alarms.create('roboTiktok', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'roboTiktok') rodadaRobo(); });
// gravador passivo (captura.js): chamadas de criação de etiqueta feitas pela aba, para o robô aprender
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.tipo !== 'roboCaptura' || !Array.isArray(msg.linhas)) return;
  fetch(`${PONTE}/api/tiktok/robo-log`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ captura: msg.linhas.slice(0, 10) }) }).catch(() => {});
});

chrome.alarms.create('pendencias', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'pendencias') { versaoNova().then((nova) => { if (nova) return; atualizar(); pulso().catch(() => {}).then(garantirAbaAuto).then(agruparLojas); }); } });
chrome.runtime.onStartup.addListener(() => { atualizar(); pulso().catch(() => {}).then(garantirAbaAuto); });
chrome.runtime.onInstalled.addListener(atualizar);
atualizar();
