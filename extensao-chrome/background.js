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
  fetch(`${PONTE}/api/tiktok/arquivos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ arquivos: msg.arquivos.slice(0, 20), dePagina: true }) })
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
// Shopee (16/12/2026): pacotes já mandados à térmica e o ZIP "Térmica ZPL" baixado na página
chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  if (!msg || msg.tipo !== 'spImpressos') return;
  fetch(`${PONTE}/api/shopee/impressos`, { cache: 'no-store' }).then((r) => r.json()).then((j) => responder({ ok: true, pacotes: j.pacotes || [] }))
    .catch(() => responder({ ok: false, pacotes: [] }));
  return true;
});
chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  if (!msg || msg.tipo !== 'spArquivo' || typeof msg.base64 !== 'string') return;
  fetch(`${PONTE}/api/shopee/arquivo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base64: msg.base64, pacotes: (msg.pacotes || []).slice(0, 50) }) })
    .then((r) => r.json().then((j) => responder({ ok: r.ok && !j.erro, status: r.status, ...j })))
    .catch(() => responder({ ok: false, erro: 'a ponte não respondeu' }));
  return true;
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
const URL_SP = 'https://seller.shopee.com.br/portal/sale/order?type=toship&source=to_process';
const GRUPO = 'Automação';
const GRUPOS_ANTIGOS = ['Automação TikTok'];
const LOJAS_AUTO = {
  tiktok: { chave: 'ttAba', url: URL_PEDIDOS, host: /^https:\/\/seller-br\.tiktok\.com\//, pagina: /^https:\/\/seller-br\.tiktok\.com\/order/, auto: 'ttAuto', sinal: (r) => r.ttAuto && r.ttAuto.quando, recarga: 'ttRecarga', fixadaAntiga: 'https://seller-br.tiktok.com/*' },
  mercadoLivre: { chave: 'mlAba', url: URL_ML, host: /^https:\/\/[a-z]+\.mercadolivre\.com\.br\//, pagina: /\.mercadolivre\.com\.br\/(vendas\/omni\/lista|invoices\/(order|sku))/, auto: 'mlAuto', sinal: (r) => r.mlSinal, recarga: 'mlRecarga' },
  shopee: { chave: 'spAba', url: URL_SP, host: /^https:\/\/seller\.shopee\.com\.br\//, pagina: /^https:\/\/seller\.shopee\.com\.br\/portal\/sale\/order/, auto: 'spAuto', sinal: (r) => r.spSinal, recarga: 'spRecarga' },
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
// ---------- abas da pessoa (15/12/2026) ----------
// Aba que a pessoa tirou de um grupo, ou que abriu pelo aviso da aba da automação ("Abrir nova guia"),
// é dela: a extensão nunca agrupa, move, fecha nem adota essa aba como aba da automação.
const LIVRES = 'abasLivres';
async function livres() { return new Set((await chrome.storage.session.get(LIVRES))[LIVRES] || []); }
async function marcarLivre(ids) {
  const s = await livres();
  for (const i of [].concat(ids)) s.add(i);
  await chrome.storage.session.set({ [LIVRES]: [...s].slice(-200) });
}
const daLoja = (url) => Object.values(LOJAS_AUTO).some((L) => L.host.test(url || ''));
async function abasCandidatas(loja) {
  const L = LOJAS_AUTO[loja];
  const lista = [];
  const daPessoa = await livres();
  try { for (const g of await gruposAuto()) lista.push(...(await chrome.tabs.query({ groupId: g.id }))); } catch (_) { /* nada */ }
  if (L.fixadaAntiga) { try { lista.push(...(await chrome.tabs.query({ url: L.fixadaAntiga, pinned: true }))); } catch (_) { /* nada */ } }
  const vistos = new Set();
  return lista.filter((t) => L.host.test(t.url || t.pendingUrl || '') && !daPessoa.has(t.id) && !vistos.has(t.id) && vistos.add(t.id));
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
  if (guardado && !(await livres()).has(guardado)) { try { const t = await chrome.tabs.get(guardado); id = t && t.id; } catch (_) { id = null; } }
  // adoção: a extensão recarregou e perdeu o número da aba; a que já está no grupo vira a da automação
  const adotou = !id && candidatas.length > 0;
  if (adotou) { id = candidatas[0].id; await chrome.storage.session.set({ [L.chave]: id }); }
  // sobrando no grupo: na adoção, a cópia da página da automação é sobra dela mesma e fecha; fora isso,
  // é aba que a pessoa duplicou ou abriu a partir do grupo (o Chrome põe no mesmo grupo): sai do grupo,
  // vira aba da pessoa e nunca é fechada (15/12/2026)
  const sobrando = candidatas.filter((t) => t.id !== id);
  const copias = adotou ? sobrando.filter((t) => L.pagina.test(t.url || t.pendingUrl || '')).map((t) => t.id) : [];
  const daPessoa = sobrando.filter((t) => !copias.includes(t.id)).map((t) => t.id);
  if (copias.length) { try { await chrome.tabs.remove(copias); } catch (_) { /* já fechadas */ } }
  if (daPessoa.length) { await marcarLivre(daPessoa); try { await chrome.tabs.ungroup(daPessoa); } catch (_) { /* nada */ } }
  if (id) {
    try { const t = await chrome.tabs.get(id); if (t.pinned || t.groupId === -1 || t.groupId === undefined) await agrupar(id); } catch (_) { /* nada */ }
  }
  return id;
}
const abasAuto = async () => ({ tiktok: await abaAuto('tiktok'), mercadoLivre: await abaAuto('mercadoLivre'), shopee: await abaAuto('shopee') });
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
// Login caiu (22/12/2026): a loja troca a página pela de entrada. Recarregar não resolve e só repete o pedido:
// avisa a pessoa uma vez e espera ela entrar. Só olha o endereço, sem os parâmetros (pura, testada).
const paginaDeLogin = (url) => /^https:\/\/accounts\.shopee\.|\/(login|signin|sign-in)(\/|$)|\/jms\//i.test(String(url || '').split(/[?#]/)[0]);
const NOMES = { tiktok: 'TikTok Shop', mercadoLivre: 'Mercado Livre', shopee: 'Shopee' };
async function avisarLogin(loja, caiu) {
  const chave = `loginCaiu_${loja}`;
  // sem queda e nada avisado: nada a fazer. Caído, repete a cada minuto (a ponte pode ter reiniciado)
  if (!caiu && !(await chrome.storage.local.get(chave))[chave]) return;
  await chrome.storage.local.set({ [chave]: caiu });
  const texto = caiu ? `${NOMES[loja]}: o login caiu no Chrome. Abra a aba do grupo Automação e entre de novo; enquanto isso, nada é emitido nem impresso.` : null;
  await fetch(`${PONTE}/api/pendencias/extensao`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fonte: `login-${loja}`, texto }) }).catch(() => {});
}
let abrindo = null;
function garantirAbaAuto() {
  if (abrindo) return abrindo;
  abrindo = (async () => {
    const reg = await chrome.storage.local.get(['ttAuto', 'mlAuto', 'mlSinal', 'spAuto', 'spSinal']);
    for (const loja of Object.keys(LOJAS_AUTO)) {
      const L = LOJAS_AUTO[loja];
      const ligada = !!(reg[L.auto] && reg[L.auto].dono);
      if (!ligada) { await avisarLogin(loja, false); await fecharAbaAuto(loja); continue; }
      const id = await abaAuto(loja);
      // sem acesso ao site do ML o Chrome esconde o endereço das abas e o script não entra: abrir outra
      // aba não adianta (03/12/2026: abria uma nova a cada rodada). Fica só a pendência pedindo o acesso.
      if (!id && loja === 'mercadoLivre' && !(await temAcessoMl())) continue;
      if (id) {
        let url = '';
        try { const t = await chrome.tabs.get(id); url = t.url || t.pendingUrl || ''; } catch (_) { /* fechou agora */ }
        const semLogin = paginaDeLogin(url);
        await avisarLogin(loja, semLogin);
        if (semLogin) continue;
        // a aba existe mas parou de dar sinal (página de erro, loja fora do ar, aba congelada): recarrega
        if (await abaTravada(loja, L.sinal(reg))) await chrome.tabs.update(id, { url: L.url });
        continue;
      }
      const t = await chrome.tabs.create({ url: L.url, active: false });
      await chrome.storage.session.set({ [L.chave]: t.id });
      await agrupar(t.id);
      if (!(await ligadaNoApp(loja))) { await fecharAbaAuto(loja); continue; } // desligou enquanto a aba abria
      if (loja === 'tiktok') await chrome.storage.local.set({ ttAuto: { dono: 'icone', quando: Date.now() } }); // a aba nova assume já
      else await chrome.storage.local.set({ [loja === 'shopee' ? 'spSinal' : 'mlSinal']: Date.now() });
    }
  })().catch(() => {}).finally(() => { abrindo = null; });
  return abrindo;
}
chrome.runtime.onMessage.addListener((msg, de, responder) => {
  if (!msg || msg.tipo !== 'souAuto') return;
  const loja = LOJAS_AUTO[msg.loja] ? msg.loja : 'tiktok';
  abaAuto(loja).then((id) => responder({ sou: !!id && !!de.tab && de.tab.id === id }));
  return true;
});
// aviso da aba da automação (aviso-automacao.js, 15/12/2026)
// "Abrir nova guia": a mesma página numa guia da pessoa, fora de grupo, sem automação
chrome.runtime.onMessage.addListener((msg, de, responder) => {
  if (!msg || msg.tipo !== 'abrirLivre') return;
  const url = String(msg.url || '');
  if (!/^https:\/\//.test(url) || !daLoja(url)) { responder({ ok: false }); return; }
  (async () => {
    const t = await chrome.tabs.create({ url, active: true, ...(de.tab ? { windowId: de.tab.windowId } : {}) });
    await marcarLivre(t.id);
    if (t.groupId !== undefined && t.groupId !== -1) { try { await chrome.tabs.ungroup(t.id); } catch (_) { /* nada */ } }
    return { ok: true, id: t.id };
  })().then(responder, () => responder({ ok: false }));
  return true;
});
// "Interromper a automação": desmarca a loja no app (a ponte manda) e fecha a aba dela
chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  if (!msg || msg.tipo !== 'interromper' || !LOJAS_AUTO[msg.loja]) return;
  (async () => {
    const r = await fetch(`${PONTE}/api/automacao/interromper`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ loja: msg.loja }) });
    const j = await r.json();
    if (!r.ok || j.erro) return { ok: false };
    await chrome.storage.local.set({ [LOJAS_AUTO[msg.loja].auto]: { dono: null, quando: Date.now() } });
    return { ok: true };
  })().then(responder, () => responder({ ok: false }));
  return true;
});
// relógio para a aba da automação: em segundo plano o Chrome freia o relógio da página
chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  if (!msg || msg.tipo !== 'dormir') return;
  setTimeout(() => responder(true), Math.max(0, Math.min(Number(msg.ms) || 0, 120000)));
  return true;
});
chrome.storage.onChanged.addListener((m, area) => { if (area === 'local' && (m.ttAuto || m.mlAuto || m.spAuto)) garantirAbaAuto(); });

// ---------- pulso para a ponte (watchdog, doc/WATCHDOG.md) ----------
// A cada minuto prova que o caminho Chrome -> ponte funciona (com preflight, como os envios de verdade)
// e leva o estado da automação do TikTok, a última conferência e os pedidos parados por dado fiscal.
// A resposta traz o que a pessoa escolheu em Configurações > Impressão automática: só o app liga e desliga.
const ORIGENS_ML = ['https://vendedores.mercadolivre.com.br/*', 'https://myaccount.mercadolivre.com.br/*'];
async function temAcessoMl() { try { return await chrome.permissions.contains({ origins: ORIGENS_ML }); } catch (_) { return true; } }
async function pulso() {
  const { ttAuto, ttConferencia, ttFiscais: fiscaisAba, ttRobo, mlAuto, mlFiscais, spAuto } = await chrome.storage.local.get(['ttAuto', 'ttConferencia', 'ttFiscais', 'ttRobo', 'mlAuto', 'mlFiscais', 'spAuto']);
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
  if (j && j.pausa && typeof j.pausa === 'object') await chrome.storage.local.set({ pausaCanais: j.pausa });
  if (quer && typeof quer.mercadoLivre === 'boolean' && quer.mercadoLivre !== !!(mlAuto && mlAuto.dono)) {
    await chrome.storage.local.set({ mlAuto: { dono: quer.mercadoLivre ? 'app' : null, quando: Date.now() } });
  }
  if (quer && typeof quer.shopee === 'boolean' && quer.shopee !== !!(spAuto && spAuto.dono)) {
    await chrome.storage.local.set({ spAuto: { dono: quer.shopee ? 'app' : null, quando: Date.now() } });
  }
  if (!quer || typeof quer.tiktok !== 'boolean' || quer.tiktok === corpo.automacao) return;
  await chrome.storage.local.set({ ttAuto: { dono: quer.tiktok ? 'icone' : null, quando: Date.now() } });
}
// pausou ou retomou no quadrinho: aplica na hora, sem esperar o pulso do minuto
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.tipo !== 'pausaMudou') return;
  pulso().catch(() => {}).then(garantirAbaAuto);
});
// produto corrigido na aba de edição (produto.js): a automação tenta a NF-e de novo na hora
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.tipo !== 'fiscalAjustado') return;
  chrome.storage.local.set({ ttTentarJa: Date.now() });
});

// ---------- um grupo só (15/12/2026) ----------
// Com a automação ligada em Configurações, existe só o grupo "Automação", com uma aba por loja ligada.
// Os grupos "Mercado Livre" e "TikTok Shop" (02/12) deixaram o Chrome pesado e puxavam de volta a aba
// que a pessoa tirava do grupo: saíram. Grupos que já existem ficam como estão; nenhuma aba solta é agrupada.
// aba nova ou que mudou de endereço: confere a aba da automação assim que carrega
chrome.tabs.onUpdated.addListener((id, mud, aba) => {
  if (mud.status === 'complete') abasAuto();
  // a pessoa tirou a aba de um grupo: passa a ser dela. Se era a aba da automação, a automação para
  // nela (o script recebe o aviso) e abre outra no grupo.
  if (mud.groupId === -1 && daLoja((aba && (aba.url || aba.pendingUrl)) || '')) soltou(id);
});
chrome.tabs.onRemoved.addListener(async (id) => {
  const s = await livres();
  if (s.delete(id)) await chrome.storage.session.set({ [LIVRES]: [...s] });
});
async function soltou(id) {
  if ((await livres()).has(id)) return;
  await marcarLivre(id);
  for (const L of Object.values(LOJAS_AUTO)) {
    if ((await chrome.storage.session.get(L.chave))[L.chave] !== id) continue;
    await chrome.storage.session.remove(L.chave);
    try { await chrome.tabs.sendMessage(id, { tipo: 'naoSouAuto' }); } catch (_) { /* script fora */ }
  }
  garantirAbaAuto();
}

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
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'pendencias') { versaoNova().then((nova) => { if (nova) return; atualizar(); pulso().catch(() => {}).then(garantirAbaAuto); }); } });
chrome.runtime.onStartup.addListener(() => { atualizar(); pulso().catch(() => {}).then(garantirAbaAuto); });
chrome.runtime.onInstalled.addListener(atualizar);
atualizar();
