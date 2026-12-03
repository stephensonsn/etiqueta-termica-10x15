// Ícone com pendências: consulta a ponte local a cada minuto e mostra quantas há, em vermelho.
// Pendência = impressora/ponte com problema, etiqueta com erro na fila, pedido parado (sem NF-e)
// ou automação que parou (Mercado Livre na ponte; TikTok avisa por mensagem desta extensão).
'use strict';
const PONTE = 'http://127.0.0.1:9100';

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

// a automação do TikTok (página) avisa quando para ou volta a funcionar
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.tipo !== 'pendencia') return;
  fetch(`${PONTE}/api/pendencias/extensao`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fonte: msg.fonte, texto: msg.texto || null }) })
    .catch(() => {}).finally(atualizar);
});

// ---------- aba própria da automação do TikTok ----------
// A automação troca de página (Pedidos, Aguardando coleta) a cada minuto. Para nunca levar a aba
// onde a pessoa trabalha (produtos, pedidos à mão), ela roda só numa aba aberta aqui: no grupo
// "Automação TikTok", recolhido, em segundo plano. O id fica no storage.session (some quando o Chrome fecha; id velho não vale).
const URL_PEDIDOS = 'https://seller-br.tiktok.com/order?selected_sort=1&tab=to_ship';
// Uma aba só, dentro do grupo "Automação TikTok" (02/12/2026: abriram 4 fixadas). O id em
// storage.session some quando a extensão é recarregada ou o Chrome reinicia, mas a aba continua lá:
// sem id, adota a aba que já está no grupo (ou a fixada antiga) em vez de abrir outra, e fecha as
// sobrando. Só abre uma nova quando não existe nenhuma.
const GRUPO = 'Automação TikTok';
async function abasCandidatas() {
  const lista = [];
  try {
    for (const g of await chrome.tabGroups.query({ title: GRUPO })) lista.push(...(await chrome.tabs.query({ groupId: g.id })));
  } catch (_) { /* sem tabGroups */ }
  try { lista.push(...(await chrome.tabs.query({ url: 'https://seller-br.tiktok.com/*', pinned: true }))); } catch (_) { /* nada */ }
  const vistos = new Set();
  return lista.filter((t) => !vistos.has(t.id) && vistos.add(t.id));
}
async function agrupar(id) {
  try {
    const t = await chrome.tabs.get(id);
    if (t.pinned) await chrome.tabs.update(id, { pinned: false }); // aba fixada não entra em grupo
    const [g] = await chrome.tabGroups.query({ title: GRUPO, windowId: t.windowId });
    const gid = await chrome.tabs.group(g ? { groupId: g.id, tabIds: [id] } : { tabIds: [id] });
    if (!g) await chrome.tabGroups.update(gid, { title: GRUPO, color: 'red', collapsed: true });
  } catch (_) { /* sem tabGroups: segue sem grupo */ }
}
async function abaAuto() {
  const { ttAba } = await chrome.storage.session.get('ttAba');
  const candidatas = await abasCandidatas();
  let id = null;
  if (ttAba) { try { const t = await chrome.tabs.get(ttAba); id = t && t.id; } catch (_) { id = null; } }
  if (!id && candidatas.length) { id = candidatas[0].id; await chrome.storage.session.set({ ttAba: id }); }
  const sobrando = candidatas.filter((t) => t.id !== id).map((t) => t.id);
  if (sobrando.length) { try { await chrome.tabs.remove(sobrando); } catch (_) { /* já fechadas */ } }
  if (id) {
    try { const t = await chrome.tabs.get(id); if (t.pinned || t.groupId === -1 || t.groupId === undefined) await agrupar(id); } catch (_) { /* nada */ }
  }
  return id;
}
// sinal da dona velho há mais de 3 min (a página grava a cada 30 s); recarrega no máximo a cada 3 min
const SEM_SINAL = 3 * 60 * 1000;
async function abaTravada(reg, agora = Date.now()) {
  if (!reg || agora - (Number(reg.quando) || 0) <= SEM_SINAL) return false;
  const { ttRecarga } = await chrome.storage.session.get('ttRecarga');
  if (agora - (Number(ttRecarga) || 0) <= SEM_SINAL) return false;
  await chrome.storage.session.set({ ttRecarga: agora });
  return true;
}
let abrindo = null;
function garantirAbaAuto() {
  if (abrindo) return abrindo;
  abrindo = (async () => {
    const { ttAuto } = await chrome.storage.local.get('ttAuto');
    if (!ttAuto || !ttAuto.dono) return;
    const id = await abaAuto();
    if (id) {
      // a aba existe mas parou de dar sinal (página de erro do Chrome, TikTok fora do ar, aba
      // congelada): sem a página do TikTok o script não roda e não se recupera sozinho. Recarrega.
      if (await abaTravada(ttAuto)) await chrome.tabs.update(id, { url: URL_PEDIDOS });
      return;
    }
    const t = await chrome.tabs.create({ url: URL_PEDIDOS, active: false });
    await chrome.storage.session.set({ ttAba: t.id });
    await agrupar(t.id);
    await chrome.storage.local.set({ ttAuto: { dono: 'icone', quando: Date.now() } }); // a aba nova assume já
  })().catch(() => {}).finally(() => { abrindo = null; });
  return abrindo;
}
chrome.runtime.onMessage.addListener((msg, de, responder) => {
  if (!msg || msg.tipo !== 'souAuto') return;
  abaAuto().then((id) => responder({ sou: !!id && !!de.tab && de.tab.id === id }));
  return true;
});
// relógio para a aba da automação: em segundo plano o Chrome freia o relógio da página
chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  if (!msg || msg.tipo !== 'dormir') return;
  setTimeout(() => responder(true), Math.max(0, Math.min(Number(msg.ms) || 0, 120000)));
  return true;
});
chrome.storage.onChanged.addListener((m, area) => { if (area === 'local' && m.ttAuto && m.ttAuto.newValue && m.ttAuto.newValue.dono) garantirAbaAuto(); });

// ---------- pulso para a ponte (watchdog, doc/WATCHDOG.md) ----------
// A cada minuto prova que o caminho Chrome -> ponte funciona (com preflight, como os envios de verdade)
// e leva o estado da automação do TikTok, a última conferência e os pedidos parados por dado fiscal.
// A resposta traz o que a pessoa escolheu em Configurações > Impressão automática: o mais recente vence.
// a sincronização grava ttAuto e ttAutoEm juntos; mudança sem ttAutoEm é escolha da pessoa
chrome.storage.onChanged.addListener((m, area) => {
  if (area !== 'local' || !m.ttAuto || m.ttAutoEm) return;
  const antes = !!(m.ttAuto.oldValue && m.ttAuto.oldValue.dono);
  const depois = !!(m.ttAuto.newValue && m.ttAuto.newValue.dono);
  if (antes !== depois) chrome.storage.local.set({ ttAutoEm: Date.now() });
});
async function pulso() {
  const { ttAuto, ttAutoEm, ttConferencia, ttFiscais } = await chrome.storage.local.get(['ttAuto', 'ttAutoEm', 'ttConferencia', 'ttFiscais']);
  const corpo = {
    automacao: !!(ttAuto && ttAuto.dono), automacaoEm: Number(ttAutoEm) || 0, sinalAba: (ttAuto && Number(ttAuto.quando)) || 0,
    conferencia: (ttConferencia && ttConferencia.res) || '', fiscais: Array.isArray(ttFiscais) ? ttFiscais.slice(0, 50) : [],
    versao: chrome.runtime.getManifest().version,
  };
  const r = await fetch(`${PONTE}/api/pulso`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  const j = await r.json();
  const quer = j && j.automacao;
  if (!quer || typeof quer.tiktok !== 'boolean' || !(Number(quer.em) > corpo.automacaoEm) || quer.tiktok === corpo.automacao) return;
  await chrome.storage.local.set({ ttAuto: { dono: quer.tiktok ? 'icone' : null, quando: Date.now() }, ttAutoEm: Number(quer.em) });
}
// produto corrigido na aba de edição (produto.js): a automação tenta a NF-e de novo na hora
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.tipo !== 'fiscalAjustado') return;
  chrome.storage.local.set({ ttTentarJa: Date.now() });
});

// ---------- grupos das lojas (02/12/2026) ----------
// Abas do Mercado Livre (vendedor) e do TikTok Shop ficam cada uma no seu grupo, recolhível. Só mexe
// em aba solta (fora de grupo e não fixada): grupo montado pela pessoa fica como está, e nenhuma aba é
// fechada. A aba da automação do TikTok continua no grupo próprio "Automação TikTok".
const GRUPOS_LOJA = [
  { titulo: 'Mercado Livre', cor: 'yellow', url: ['https://*.mercadolivre.com.br/*', 'https://*.mercadolibre.com/*'] },
  { titulo: 'TikTok Shop', cor: 'grey', url: ['https://seller-br.tiktok.com/*'] },
];
let agrupando = null;
function agruparLojas() {
  if (agrupando) return agrupando;
  agrupando = (async () => {
    const { ttAba } = await chrome.storage.session.get('ttAba');
    for (const g of GRUPOS_LOJA) {
      const soltas = (await chrome.tabs.query({ url: g.url })).filter((t) => !t.pinned && (t.groupId === -1 || t.groupId === undefined) && t.id !== ttAba);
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
chrome.tabs.onUpdated.addListener((_id, mud) => { if (mud.status === 'complete') abaAuto().then(agruparLojas); });

chrome.alarms.create('pendencias', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'pendencias') { atualizar(); garantirAbaAuto().then(agruparLojas); pulso().catch(() => {}); } });
chrome.runtime.onStartup.addListener(() => { atualizar(); garantirAbaAuto(); pulso().catch(() => {}); });
chrome.runtime.onInstalled.addListener(atualizar);
atualizar();
