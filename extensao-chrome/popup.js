'use strict';
const NOMES = { impressora: 'Impressora / ponte', etiqueta: 'Etiqueta com erro', pedido: 'Pedido parado', automacao: 'Automação parou' };
async function desenhar() {
  const { pendencias = [], conferido } = await chrome.storage.local.get(['pendencias', 'conferido']);
  const lista = document.getElementById('lista');
  lista.replaceChildren(...pendencias.map((p) => {
    const li = document.createElement('li');
    const b = document.createElement('b'); b.textContent = NOMES[p.tipo] || p.tipo;
    li.append(b, document.createTextNode(p.texto));
    return li;
  }));
  document.getElementById('vazio').hidden = pendencias.length > 0;
  const selo = document.getElementById('selo');
  selo.textContent = pendencias.length ? `${pendencias.length} pendência(s)` : 'Tudo certo';
  selo.className = 'selo ' + (pendencias.length ? 'erro' : 'ok');
  if (conferido) selo.title = 'Conferido às ' + new Date(conferido).toLocaleTimeString('pt-BR');
}
// Menu da ponte: abre o app (ou reaproveita a aba dele já aberta) direto na tela escolhida.
const APP = 'http://127.0.0.1:9100';
async function abrir(rota) {
  const url = APP + rota;
  try {
    const [aba] = await chrome.tabs.query({ url: APP + '/*' });
    if (aba) { await chrome.tabs.update(aba.id, { url, active: true }); await chrome.windows.update(aba.windowId, { focused: true }); return window.close(); }
  } catch (_) { /* sem permissão de abas: abre nova */ }
  chrome.tabs.create({ url });
  window.close();
}
document.querySelectorAll('[data-ir]').forEach((a) => { a.onclick = () => abrir(a.dataset.ir); });
document.getElementById('painel').onclick = () => abrir('/');
document.getElementById('conferir').onclick = async () => {
  try {
    const r = await fetch('http://127.0.0.1:9100/api/pendencias', { cache: 'no-store' });
    const p = (await r.json()).pendencias || [];
    await chrome.storage.local.set({ pendencias: p, conferido: Date.now() });
  } catch (_) { await chrome.storage.local.set({ pendencias: [{ tipo: 'impressora', texto: 'A ponte da impressora não está respondendo neste computador' }], conferido: Date.now() }); }
  desenhar();
};
desenhar();

// ---------- Impressão automática do TikTok: ligar/desligar daqui também ----------
// O quadrinho com Ligar/Desligar só aparece no TikTok se a extensão tiver acesso ao site. O Chrome
// pode deixar esse acesso "ao clicar" (25/11/2026: o quadrinho sumiu e não havia como ligar/desligar).
const TIKTOK = 'https://seller-br.tiktok.com/*';
const URL_PEDIDOS = 'https://seller-br.tiktok.com/order?order_status[]=1&selected_sort=1&tab=to_ship';
async function desenharTikTok() {
  const sec = document.getElementById('tiktok');
  const est = document.getElementById('ttEstado');
  const bt = document.getElementById('ttBotao');
  let acesso = true;
  try { acesso = await chrome.permissions.contains({ origins: [TIKTOK] }); } catch (_) { /* Chrome antigo */ }
  sec.classList.toggle('sem-acesso', !acesso);
  bt.className = '';
  if (!acesso) {
    est.textContent = 'A extensão está sem acesso ao TikTok Shop, por isso o quadrinho sumiu.';
    bt.textContent = 'Permitir';
    bt.classList.add('prim');
    bt.onclick = async () => {
      let ok = false;
      try { ok = await chrome.permissions.request({ origins: [TIKTOK] }); } catch (_) { /* recusado */ }
      if (ok) { try { for (const t of await chrome.tabs.query({ url: TIKTOK })) chrome.tabs.reload(t.id); } catch (_) { /* nada */ } }
      desenharTikTok();
    };
    return;
  }
  const { ttAuto, ttRobo } = await chrome.storage.local.get(['ttAuto', 'ttRobo']);
  const lig = !!(ttAuto && ttAuto.dono);
  // robô sem aba (robo-tiktok.js): em dia ou o motivo de a aba ter assumido
  const hm = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const robo = !lig || !ttRobo ? '' : ttRobo.saude === 'ok' && Date.now() - (Number(ttRobo.em) || 0) < 3 * 60 * 1000
    ? ` Robô sem aba: em dia (última conferência ${hm(ttRobo.em)}).`
    : ttRobo.saude === 'falhou' ? ` Robô sem aba parado: ${ttRobo.motivo || 'sem resposta do TikTok'}; a aba faz tudo.` : '';
  est.textContent = (lig ? 'Ligada: emite a nota e manda a etiqueta para a impressão, na aba do grupo Automação.' : 'Desligada: não emite nota nem manda etiqueta.') + robo;
  bt.textContent = lig ? 'Desligar' : 'Ligar';
  bt.classList.add(lig ? 'desl' : 'prim');
  bt.onclick = async () => {
    if (lig) { await chrome.storage.local.remove('ttAuto'); return desenharTikTok(); }
    // o background abre a aba própria da automação (no grupo Automação TikTok, em segundo plano); nenhuma outra aba muda
    await chrome.storage.local.set({ ttAuto: { dono: 'icone', quando: Date.now() } });
    desenharTikTok();
  };
}
try { chrome.storage.onChanged.addListener((m, a) => { if (a === 'local' && (m.ttAuto || m.ttRobo)) desenharTikTok(); }); } catch (_) { /* nada */ }
desenharTikTok();

// ---------- monitor de status (quadrinho na página do TikTok) ----------
// Fechado ou minimizado no TikTok: volta aberto, em todas as abas (a posição arrastada é mantida).
document.getElementById('ttMonitor').onclick = async () => {
  const { ttQuadro, mlQuadro } = await chrome.storage.local.get(['ttQuadro', 'mlQuadro']);
  await chrome.storage.local.set({ ttQuadro: { ...(ttQuadro || {}), modo: 'aberto' }, mlQuadro: { ...(mlQuadro || {}), modo: 'aberto' } });
  try {
    const [aba] = await chrome.tabs.query({ url: TIKTOK, active: true, currentWindow: true });
    if (!aba) { const { ttAba } = await chrome.storage.session.get('ttAba').catch(() => ({})); const [outra] = (await chrome.tabs.query({ url: TIKTOK, pinned: false })).filter((t) => t.id !== ttAba); if (outra) { await chrome.tabs.update(outra.id, { active: true }); await chrome.windows.update(outra.windowId, { focused: true }); } }
  } catch (_) { /* sem permissão de abas: o quadrinho já volta nas abas abertas */ }
  window.close();
};

// ---------- Mercado Livre: liga e desliga pelo app; aqui só o acesso ao site (03/12/2026) ----------
// Com o acesso da extensão "em sites específicos", o Chrome bloqueia o Mercado Livre e a automação
// não entra na aba. O botão pede o acesso (precisa do clique da pessoa) e recarrega as abas do ML.
const ORIGENS_ML = ['https://vendedores.mercadolivre.com.br/*', 'https://myaccount.mercadolivre.com.br/*'];
async function desenharMl() {
  const { mlAuto } = await chrome.storage.local.get('mlAuto');
  const sec = document.getElementById('ml');
  const lig = !!(mlAuto && mlAuto.dono);
  sec.hidden = !lig;
  if (!lig) return;
  let acesso = true;
  try { acesso = await chrome.permissions.contains({ origins: ORIGENS_ML }); } catch (_) { /* Chrome antigo */ }
  sec.classList.toggle('sem-acesso', !acesso);
  const bt = document.getElementById('mlBotao');
  bt.hidden = acesso;
  document.getElementById('mlEstado').textContent = acesso
    ? 'Ligada: emite a nota e manda as etiquetas prontas para a impressão, na aba do grupo Automação.'
    : 'A extensão está sem acesso ao Mercado Livre: nada é emitido nem impresso.';
  bt.onclick = async () => {
    let ok = false;
    try { ok = await chrome.permissions.request({ origins: ORIGENS_ML }); } catch (_) { /* recusado */ }
    if (ok) { try { for (const t of await chrome.tabs.query({ url: ORIGENS_ML })) chrome.tabs.reload(t.id); } catch (_) { /* nada */ } }
    desenharMl();
  };
}
try { chrome.storage.onChanged.addListener((m, a) => { if (a === 'local' && m.mlAuto) desenharMl(); }); } catch (_) { /* nada */ }
desenharMl();

// ---------- Impressão automática por canal (07/12/2026) ----------
// Pausar = só a impressão: a etiqueta chega (e a nota é emitida), mas espera na Fila de impressão.
// Retomar não imprime as que esperaram: o botão "Imprimir as N" faz isso quando a pessoa quiser.
const CANAIS = [['mercadoLivre', 'Mercado Livre'], ['tiktok', 'TikTok'], ['shopee', 'Shopee']];
let impEstado = null, impOcupado = false;
async function impApi(metodo, rota, corpo) {
  const r = await fetch(APP + rota, { method: metodo, cache: 'no-store', headers: corpo ? { 'content-type': 'application/json' } : {}, body: corpo ? JSON.stringify(corpo) : undefined });
  if (!r.ok) throw new Error(`a ponte respondeu ${r.status}`);
  return r.json();
}
function desenharImpressao() {
  const sec = document.getElementById('impressao'), ul = document.getElementById('canais');
  const resumo = document.getElementById('impResumo'), tudo = document.getElementById('impTudo');
  sec.classList.toggle('fora', !impEstado);
  if (!impEstado) {
    resumo.textContent = 'A ponte não respondeu: não dá para pausar daqui agora.';
    tudo.disabled = true;
    ul.replaceChildren(...CANAIS.map(([, nome]) => linhaCanal(nome, null, 0)));
    return;
  }
  const { pausa, esperando, conferirTudo } = impEstado;
  const nPaus = CANAIS.filter(([c]) => pausa[c]).length;
  const nEsp = CANAIS.reduce((a, [c]) => a + (esperando[c] || 0), 0);
  resumo.textContent = conferirTudo ? 'A Fila está em "Conferir antes": nada sai sozinho.'
    : nPaus === 0 ? 'Imprimindo sozinha nos 3 canais.'
    : nPaus === 3 ? `Pausada nos 3 canais${nEsp ? ` · ${nEsp} esperando` : ''}.`
    : `Parcial: ${nPaus} de 3 pausado(s)${nEsp ? ` · ${nEsp} esperando` : ''}.`;
  tudo.disabled = impOcupado;
  tudo.textContent = nPaus === 3 ? 'Retomar tudo' : 'Pausar tudo';
  tudo.className = nPaus === 3 ? 'retomar' : 'pausar';
  tudo.onclick = () => mudarPausa(Object.fromEntries(CANAIS.map(([c]) => [c, nPaus !== 3])));
  ul.replaceChildren(...CANAIS.map(([c, nome]) => linhaCanal(nome, c, esperando[c] || 0)));
}
function linhaCanal(nome, canal, esperam) {
  const li = document.createElement('li');
  const pausado = !!(canal && impEstado && impEstado.pausa[canal]);
  li.className = 'canal' + (pausado ? ' pausado' : '');
  const n = document.createElement('span'); n.className = 'canal-nome'; n.textContent = nome;
  const est = document.createElement('span'); est.className = 'canal-est';
  est.textContent = !canal ? 'Sem resposta da ponte' : pausado ? `Pausado${esperam ? ` · ${esperam} esperando na fila` : ': guarda na fila'}` : `Imprime sozinho${esperam ? ` · ${esperam} na fila` : ''}`;
  const chave = document.createElement('button');
  chave.type = 'button'; chave.className = 'chave'; chave.setAttribute('role', 'switch');
  chave.setAttribute('aria-checked', String(!!canal && !pausado));
  chave.setAttribute('aria-label', `Impressão automática do ${nome}: ${pausado ? 'pausada' : 'ligada'}`);
  chave.disabled = !canal || impOcupado;
  chave.onclick = () => mudarPausa({ [canal]: !pausado });
  li.append(n, chave, est);
  if (canal && esperam > 0) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'imprimir-n'; b.disabled = impOcupado;
    b.textContent = `Imprimir as ${esperam} que esperam`;
    b.onclick = async () => {
      if (!confirm(`Imprimir agora as ${esperam} etiqueta(s) do ${nome} que estão esperando?`)) return;
      impOcupado = true; desenharImpressao();
      try { impEstado = await impApi('POST', '/api/impressao/imprimir-esperando', { canal }); } catch (_) { /* mostra o que a ponte disser na próxima volta */ }
      impOcupado = false; desenharImpressao();
    };
    li.append(b);
  }
  return li;
}
async function mudarPausa(pausa) {
  impOcupado = true; desenharImpressao();
  try { impEstado = await impApi('POST', '/api/impressao', { pausa }); } catch (_) { impEstado = null; }
  impOcupado = false; desenharImpressao();
}
async function lerImpressao() {
  if (impOcupado) return;
  try { impEstado = await impApi('GET', '/api/impressao'); } catch (_) { impEstado = null; }
  desenharImpressao();
}
lerImpressao();
setInterval(lerImpressao, 5000);
