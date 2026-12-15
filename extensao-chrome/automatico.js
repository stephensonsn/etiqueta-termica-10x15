// TikTok Shop: impressão automática dos pedidos novos.
// Roda SÓ na aba própria da automação: a extensão abre Pedidos numa aba do grupo "Automação", em segundo plano, e
// só ela troca de página. A aba onde a pessoa trabalha (produtos, pedidos à mão) nunca é levada para
// Pedidos (26/11/2026: a aba de gerenciar produtos ia para Pedidos a cada minuto). A cada 1 minuto
// (15 s enquanto a NF-e está saindo, para imprimir assim que ela fica pronta):
//   1) abre Pedidos > Para enviar, sem filtro (Aguardando envio e Aguardando coleta);
//   2) nos pedidos "Sem NF-e": abre a NF-e, escolhe "Emitir" e emite pelo emissor do TikTok;
//   3) nos pedidos com NF-e emitida: marca e clica em "Criar e imprimir etiqueta";
//      a janela de arquivos é baixada pelo tiktok.js e a ponte local imprime na térmica.
// Segurança: nunca clica no escuro. Se um botão esperado não aparecer, para a rodada e mostra o
// motivo no quadrinho. No máximo 10 pedidos por rodada. Desligado por padrão.
(() => {
  'use strict';
  // Para enviar, SEM filtro de status (02/12/2026): mostra "Aguardando envio" e "Aguardando coleta"
  // juntos. O TikTok guarda o último filtro no navegador (localStorage filter_settings_storage_key) e
  // o reaplica em TODAS as abas; com o filtro "Aguardando envio" da automação, a pessoa abria Pedidos
  // e não via o que estava aguardando coleta. Antes de ir para a lista, a automação limpa essa memória.
  const URL_PEDIDOS = 'https://seller-br.tiktok.com/order?selected_sort=1&tab=to_ship';
  const FILTRO_TT = 'filter_settings_storage_key';
  const irPedidos = () => { try { localStorage.setItem(FILTRO_TT, '?selected_sort=1&tab=to_ship'); } catch (_) { /* nada */ } irPara(URL_PEDIDOS); };
  // linha do pedido pelo status: só "Aguardando envio" recebe NF-e e etiqueta nova
  const aguardandoColeta = (linha) => /Aguardando coleta/i.test(texto(linha));
  const recente = (linha) => /\b(Hoje|Ontem)\b/i.test(texto(linha)); // pedido de hoje ou ontem
  const URL_COLETA = 'https://seller-br.tiktok.com/order?order_status[]=2&selected_sort=1&tab=to_ship'; // Aguardando coleta
  const INTERVALO = 60 * 1000;        // pedido novo: confere a cada 1 minuto
  const RAPIDO = 15 * 1000;           // NF-e pedida ou "Processando NF-e": confere a cada 15 s e imprime assim que sair
  const RAPIDO_MAX = 16;              // no máximo 4 minutos no ritmo rápido; depois volta para 1 minuto
  const CHAVE = 'etiqueta-termica-auto';
  const CH_RAPIDO = CHAVE + '-rapido';
  const MAX_POR_RODADA = 10;
  // Liga/desliga vale para o Chrome todo (chrome.storage), não só para esta aba: desligar em qualquer
  // aba ou no quadrinho para a automação em todas. Só UMA aba roda (a "dona", que ligou por último).
  const GLOBAL = 'ttAuto';
  let dono = null; // id da aba que está rodando, ou null = desligada
  const meuId = (() => { try { let v = sessionStorage.getItem(CHAVE + '-id'); if (!v) { v = Math.random().toString(36).slice(2) + Date.now().toString(36); sessionStorage.setItem(CHAVE + '-id', v); } return v; } catch (_) { return 'x'; } })();
  // esta é a aba própria da automação? Quem diz é o background (ele abriu a aba e guarda o id)
  let souAuto = false;
  // só a aba da automação navega sozinha; a pessoa tirou a aba do grupo: para aqui (15/12/2026)
  const irPara = (u) => { if (souAuto) location.href = u; };
  try { chrome.runtime.onMessage.addListener((m) => { if (m && m.tipo === 'naoSouAuto') { souAuto = false; try { desenhar(); } catch (_) { /* antes de montar */ } } }); } catch (_) { /* fora da extensão */ }
  const pedir = (msg) => new Promise((ok) => { try { chrome.runtime.sendMessage(msg, (r) => { void (chrome.runtime && chrome.runtime.lastError); ok(r); }); } catch (_) { ok(undefined); } });
  const ligado = () => souAuto && dono !== null && dono === meuId;
  const ligadoOutra = () => dono !== null && !ligado();
  const gravarDono = (v) => { try { return v ? chrome.storage.local.set({ [GLOBAL]: { dono: v, quando: Date.now() } }) : chrome.storage.local.remove(GLOBAL); } catch (_) { return Promise.resolve(); } };
  // pulso: a aba dona regrava a hora a cada 30 s. Se a dona foi fechada (ou o Chrome reiniciou), a
  // marca fica velha; passados 3 min sem pulso, qualquer aba do TikTok aberta assume sozinha.
  // Antes disso o quadrinho mostrava "Ligada em outra aba" para sempre, sem aba nenhuma rodando.
  const PULSO = 30 * 1000;
  const ORFA = 3 * 60 * 1000;
  const PELO_ICONE = 'icone'; // o ícone da extensão liga sem ser aba: grava esta marca e uma aba do TikTok assume
  const donaSumiu = (reg, agora = Date.now()) => !!(reg && reg.dono) && (reg.dono === PELO_ICONE || agora - (Number(reg.quando) || 0) > ORFA);
  try { sessionStorage.removeItem(CHAVE); } catch (_) { /* marca antiga, por aba */ }
  // espera: na aba da automação (em segundo plano) o relógio da página é freado pelo Chrome; quem conta
  // o tempo é o background. Sem resposta dele, usa o relógio da página mesmo.
  const esperar = async (ms) => { if (souAuto && (await pedir({ tipo: 'dormir', ms })) === true) return; await new Promise((ok) => setTimeout(ok, ms)); };
  const texto = (el) => (el && (el.innerText || el.textContent) || '').trim();
  const visivel = (el) => !!el && el.getClientRects().length > 0;
  // pedidos já enviados para a térmica (guardados nesta aba por 2 dias): nunca imprime duas vezes
  const FEITOS = CHAVE + '-feitos';
  const feitos = () => { try { const m = JSON.parse(localStorage.getItem(FEITOS) || '{}'); const lim = Date.now() - 2 * 864e5; for (const k of Object.keys(m)) if (m[k] < lim) delete m[k]; return m; } catch (_) { return {}; } };
  // pedidos cuja NF-e não emitiu (cadastro fiscal incompleto): não tenta de novo sozinho.
  // Só volta a tentar quando a pessoa clica "Corrigi, tentar de novo" no quadrinho.
  // Se a NF-e for emitida à mão (ou o pedido sair da lista), a trava some sozinha.
  const TRAVADOS = CHAVE + '-travados';
  const travados = () => { try { return JSON.parse(localStorage.getItem(TRAVADOS) || '{}'); } catch (_) { return {}; } };
  const gravarTravados = (m) => { try { localStorage.setItem(TRAVADOS, JSON.stringify(m)); } catch (_) { /* sem armazenamento */ } };
  // Conferência: etiqueta criada pela automação tem que aparecer na ponte (rastreio impresso).
  // Se em 3 minutos não apareceu (TikTok lento, arquivo não baixou), reimprime pela lista
  // "Aguardando coleta" (até 3 vezes). Guardado por 2 dias.
  const CONFERIR = CHAVE + '-conferir';
  const lerConferir = () => { try { return JSON.parse(localStorage.getItem(CONFERIR) || '{}'); } catch (_) { return {}; } };
  const gravarConferir = (m) => { try { localStorage.setItem(CONFERIR, JSON.stringify(m)); } catch (_) { /* sem armazenamento */ } };
  const aConferir = (ids) => { const m = lerConferir(); for (const id of ids) if (!m[id]) m[id] = { quando: Date.now(), tentativas: 0 }; gravarConferir(m); };
  const impressosNaPonte = () => new Promise((ok) => { try { chrome.runtime.sendMessage({ tipo: 'impressos' }, (r) => ok(r && r.ok ? new Set(r.rastreios) : null)); } catch (_) { ok(null); } });
  async function rastreiosDe(ids) {
    const r = await fetch('/api/fulfillment/order/get?aid=4068&locale=pt-BR', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ main_order_id: ids }) });
    const j = await r.json();
    const m = {};
    for (const o of (j && j.data && j.data.main_order) || []) { const t = ((o.delivery_module || [])[0] || {}).tracking_no; if (t) m[String(o.main_order_id)] = t; }
    return m;
  }
  // pedidos criados que ainda não saíram na térmica (null = não deu para conferir agora)
  async function faltandoImprimir(minIdadeMs) {
    const m = lerConferir();
    const lim = Date.now() - 2 * 864e5;
    for (const k of Object.keys(m)) if (m[k].quando < lim) delete m[k];
    const ids = Object.keys(m).filter((id) => Date.now() - m[id].quando >= minIdadeMs);
    if (!ids.length) { gravarConferir(m); return []; }
    const ponte = await impressosNaPonte();
    if (!ponte) return null;
    let rast; try { rast = await rastreiosDe(ids); } catch (_) { return null; }
    const falta = [];
    for (const id of ids) {
      if (rast[id] && ponte.has(rast[id])) { delete m[id]; continue; } // saiu na térmica
      if (m[id].tentativas >= 3) { log(`Pedido …${id.slice(-6)}: a etiqueta não saiu depois de 3 tentativas. Imprima à mão.`); delete m[id]; continue; }
      falta.push(id);
    }
    gravarConferir(m);
    return falta;
  }
  // produtos de cada pedido (para a lista "Resolver" abrir a página certa): mesma API dos rastreios
  const URL_PRODUTO = (id) => `https://seller-br.tiktok.com/product/edit/${id}?shop_region=BR#etiqueta-fiscal`;
  async function produtosDe(ids) {
    const m = {};
    try {
      const r = await fetch('/api/fulfillment/order/get?aid=4068&locale=pt-BR', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ main_order_id: ids }) });
      const j = await r.json();
      for (const o of (j && j.data && j.data.main_order) || []) {
        const lista = [];
        for (const s of o.sku_module || o.fulfill_line_module || []) {
          if (!s.product_id || lista.some((x) => x.id === String(s.product_id))) continue;
          const img = ((s.product_image || {}).thumb_url_list || [])[0] || '';
          lista.push({ id: String(s.product_id), nome: s.product_name || '', variacao: s.sku_name || '', imagem: img, url: URL_PRODUTO(s.product_id) });
        }
        m[String(o.main_order_id)] = lista;
      }
    } catch (_) { /* sem produtos: a linha mostra só o pedido */ }
    return m;
  }
  // Peso e medidas do pacote de cada pedido (delivery_module.pkg_attr, os do anúncio): a Separação usa
  // para sugerir a embalagem. Só pedido de um produto vira medida do produto (por unidade); cada pedido
  // é lido uma vez por dia (04/12/2026).
  const MEDIDOS = CHAVE + '-medidos';
  function medidasDoPedido(o) {
    const pk = ((o.delivery_module || [])[0] || {}).pkg_attr || {};
    const linhas = o.sku_module || [];
    if (linhas.length !== 1 || !linhas[0].sku_id) return null;
    const q = Math.max(1, Number(linhas[0].quantity) || 1);
    const w = pk.weight || {}, d = pk.dimension || {};
    const gramas = Number(w.weight) > 0 ? Number(w.weight) * (Number(w.unit) === 2 ? 1000 : 1) : 0;
    const dims = [d.length, d.width, d.height].map(Number);
    const medidas = q === 1 && Number(d.unit || 1) === 1 && dims.every((x) => x > 0) ? dims : null;
    if (!gramas && !medidas) return null;
    return { chave: `skuid:${linhas[0].sku_id}`, peso: gramas ? +(gramas / 1000 / q).toFixed(3) : null, medidas, nome: linhas[0].product_name || '' };
  }
  async function enviarMedidas(ids) {
    let feitos = {}; try { feitos = JSON.parse(localStorage.getItem(MEDIDOS) || '{}'); } catch (_) { /* vazio */ }
    const hoje = new Date().toISOString().slice(0, 10);
    for (const k of Object.keys(feitos)) if (feitos[k] !== hoje) delete feitos[k];
    const novos = ids.filter((id) => !feitos[id]).slice(0, 50);
    if (!novos.length) return;
    try {
      const r = await fetch('/api/fulfillment/order/get?aid=4068&locale=pt-BR', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ main_order_id: novos }) });
      const j = await r.json();
      const produtos = ((j && j.data && j.data.main_order) || []).map(medidasDoPedido).filter(Boolean);
      if (produtos.length) pedir({ tipo: 'medidas', produtos });
      for (const id of novos) feitos[id] = hoje;
      localStorage.setItem(MEDIDOS, JSON.stringify(feitos));
    } catch (_) { /* tenta na próxima rodada */ }
  }
  // o background manda isto à ponte a cada minuto (pulso): pendências fiscais e se a conferência funciona
  function publicar(extra) {
    const m = travados();
    const fiscais = Object.entries(m).map(([pedido, t]) => ({ pedido, motivo: t.motivo || '', quando: t.quando || 0, produtos: t.produtos || [] }));
    try { chrome.storage.local.set({ ttFiscais: fiscais, ...(extra || {}) }); } catch (_) { /* extensão recarregada */ }
  }
  // resultado da emissão pela API sobre os travados: o que emitiu sai da lista (a etiqueta imprime na
  // rodada seguinte); o que segue sem cadastro fica, com nova hora de tentativa. Devolve as linhas do log.
  function atualizarTravados(trav, api, prods, agora) {
    const linhas = [];
    for (const id of api.ok) if (trav[id]) { delete trav[id]; linhas.push(`Pedido …${id.slice(-6)}: cadastro corrigido; nota fiscal pedida, a etiqueta sai em seguida`); }
    for (const [id, m] of Object.entries(api.cadastro)) {
      if (trav[id]) { trav[id].tentativa = agora; trav[id].motivo = m; continue; }
      trav[id] = { quando: agora, tentativa: agora, motivo: m, produtos: (prods && prods[id]) || [] };
      linhas.push(`Pedido …${id.slice(-6)}: falta dado fiscal no cadastro do produto. Clique em Resolver.`);
    }
    return linhas;
  }
  // frase do quadrinho no fim da rodada: nunca diz "Tudo em dia" sem ter conferido com a ponte
  const fraseRodada = (emitiu, conf, hora) => (emitiu ? 'Esperando a nota fiscal sair para imprimir.'
    : conf !== 'ok' ? `Não consegui conferir com a ponte às ${hora}: as etiquetas podem não ter saído. Confira a ponte e a extensão.`
      : `Tudo em dia. Conferido às ${hora}.`);
  const REPETIR_TRAVADO = 5 * 60 * 1000; // pedido travado por cadastro: tenta de novo sozinho a cada 5 min
  const marcarFeito = (ids) => { const m = feitos(); for (const id of ids) m[id] = Date.now(); try { localStorage.setItem(FEITOS, JSON.stringify(m)); } catch (_) { /* sem armazenamento */ } };

  // ---------- quadrinho ----------
  const caixa = document.createElement('div');
  caixa.setAttribute('data-etiqueta-ui', ''); // quadro da extensão: clicável mesmo na aba da automação
  caixa.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;width:300px;background:#fff;border:1px solid #E2E8F0;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.12);font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;color:#0F172A;padding:12px';
  const BT_CAB = 'border:0;background:transparent;color:#64748B;width:28px;height:28px;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0';
  caixa.innerHTML = '<div data-arrastar title="Arraste para mover" style="display:flex;align-items:center;gap:8px;justify-content:space-between;cursor:move;user-select:none"><strong>Impressão automática</strong><span style="display:flex;gap:2px;align-items:center"><button type="button" data-ligar style="border:0;border-radius:8px;padding:6px 12px;font-weight:600;cursor:pointer;margin-right:4px"></button><button type="button" data-minimizar title="Minimizar (vira um ícone)" aria-label="Minimizar" style="' + BT_CAB + '"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg></button><button type="button" data-fechar title="Fechar (abre de novo pelo ícone da extensão)" aria-label="Fechar" style="' + BT_CAB + '"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></span></div><div data-estado style="margin-top:6px;color:#64748B"></div><div data-travados style="margin-top:8px"></div><div data-log style="margin-top:6px;max-height:110px;overflow:auto;font-size:12px;color:#334155"></div>';
  const botao = caixa.querySelector('[data-ligar]');
  // Três jeitos de ver, iguais em todas as abas (chrome.storage): aberto, ícone (bolinha de 36 px com
  // a cor da situação; clique abre, arraste move, X ao passar o mouse fecha) e fechado (some; volta pelo
  // "Abrir monitor de status" no ícone da extensão). A posição arrastada também vale para todas as abas.
  const VISTA = 'ttQuadro';
  let vista = { modo: 'aberto', x: null, y: null };
  try { if (localStorage.getItem(CHAVE + '-recolhido') === '1') vista.modo = 'icone'; } catch (_) { /* versão antiga: pílula */ }
  const pilula = document.createElement('div');
  pilula.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;display:none;width:36px;height:36px;cursor:grab;user-select:none';
  pilula.innerHTML = '<button type="button" data-abrir aria-label="Abrir impressão automática" style="width:36px;height:36px;border-radius:50%;border:1px solid #E2E8F0;background:#fff;box-shadow:0 4px 14px rgba(0,0,0,.16);cursor:inherit;display:flex;align-items:center;justify-content:center;padding:0;color:#0F172A"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/></svg></button><span data-ponto style="position:absolute;right:0;bottom:0;width:11px;height:11px;border-radius:50%;border:2px solid #fff;pointer-events:none"></span><button type="button" data-fechar-icone title="Fechar (abre de novo pelo ícone da extensão)" aria-label="Fechar" style="position:absolute;top:-8px;right:-8px;width:18px;height:18px;border-radius:50%;border:0;background:#334155;color:#fff;cursor:pointer;display:none;align-items:center;justify-content:center;padding:0"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>';
  const xIcone = pilula.querySelector('[data-fechar-icone]');
  pilula.className = 'etiqueta-termica-icone';
  pilula.setAttribute('data-etiqueta-ui', '');
  xIcone.classList.add('etiqueta-termica-x');
  const estiloIcone = document.createElement('style');
  estiloIcone.textContent = '.etiqueta-termica-icone:hover .etiqueta-termica-x,.etiqueta-termica-icone:focus-within .etiqueta-termica-x{display:flex!important}';
  pilula.appendChild(estiloIcone);
  // posição: canto inferior esquerdo até a pessoa arrastar; sempre dentro da tela
  function posicionar(el) {
    if (vista.x == null || vista.y == null) { el.style.left = '16px'; el.style.bottom = '16px'; el.style.top = 'auto'; return; }
    const w = el.offsetWidth || 36, h = el.offsetHeight || 36;
    el.style.left = Math.max(4, Math.min(vista.x, innerWidth - w - 4)) + 'px';
    el.style.top = Math.max(4, Math.min(vista.y, innerHeight - h - 4)) + 'px';
    el.style.bottom = 'auto';
  }
  function mostrar() {
    caixa.style.display = vista.modo === 'aberto' ? '' : 'none';
    pilula.style.display = vista.modo === 'icone' ? 'block' : 'none';
    posicionar(vista.modo === 'icone' ? pilula : caixa);
    const lig = dono !== null;
    const temTrava = Object.keys(travados()).length > 0;
    pilula.querySelector('[data-ponto]').style.background = temTrava ? '#DC2626' : lig ? '#16A34A' : '#94A3B8';
    pilula.querySelector('[data-abrir]').title = `Impressão automática: ${temTrava ? 'pedido travado' : lig ? 'ligada' : 'desligada'}. Clique para abrir; arraste para mover.`;
  }
  const gravarVista = (mud) => { vista = { ...vista, ...mud }; mostrar(); try { chrome.storage.local.set({ [VISTA]: vista }); } catch (_) { /* extensão recarregada */ } };
  try {
    chrome.storage.local.get(VISTA).then((r) => { if (r[VISTA]) { vista = { ...vista, ...r[VISTA] }; mostrar(); } });
    chrome.storage.onChanged.addListener((m, area) => { if (area === 'local' && m[VISTA] && m[VISTA].newValue) { vista = { ...vista, ...m[VISTA].newValue }; mostrar(); } });
  } catch (_) { /* extensão recarregada */ }
  addEventListener('resize', () => mostrar());
  // arrastar (cabeçalho da caixa ou o ícone); mexeu menos de 4 px = clique
  function arrastavel(alca, el, aoClicar) {
    alca.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target.closest('button') && e.target.closest('button') !== alca.querySelector('[data-abrir]'))) return;
      const r = el.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top, x0 = e.clientX, y0 = e.clientY;
      let moveu = false;
      const mover = (ev) => {
        if (!moveu && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
        moveu = true; el.style.cursor = 'grabbing';
        vista.x = ev.clientX - dx; vista.y = ev.clientY - dy; posicionar(el);
      };
      const soltar = () => {
        removeEventListener('pointermove', mover); removeEventListener('pointerup', soltar);
        el.style.cursor = '';
        if (moveu) gravarVista({ x: parseInt(el.style.left, 10), y: parseInt(el.style.top, 10) });
        else if (aoClicar) aoClicar();
      };
      addEventListener('pointermove', mover); addEventListener('pointerup', soltar);
      e.preventDefault();
    });
  }
  arrastavel(caixa.querySelector('[data-arrastar]'), caixa, null);
  arrastavel(pilula, pilula, () => gravarVista({ modo: 'aberto' }));
  caixa.querySelector('[data-minimizar]').onclick = () => gravarVista({ modo: 'icone' });
  caixa.querySelector('[data-fechar]').onclick = () => gravarVista({ modo: 'fechado' });
  xIcone.onclick = (e) => { e.stopPropagation(); gravarVista({ modo: 'fechado' }); };
  xIcone.onpointerdown = (e) => e.stopPropagation();
  const estado = caixa.querySelector('[data-estado]');
  const registro = caixa.querySelector('[data-log]');
  const areaTravados = caixa.querySelector('[data-travados]');
  function desenharTravados() {
    const m = travados();
    const ids = Object.keys(m);
    areaTravados.innerHTML = '';
    try { mostrar(); } catch (_) { /* ainda montando */ }
    publicar();
    if (!ids.length) return;
    // uma linha por produto (o mesmo produto pode travar vários pedidos)
    const porProduto = new Map();
    for (const id of ids) {
      const prods = (m[id].produtos && m[id].produtos.length) ? m[id].produtos : [{ id: 'p' + id, nome: 'Pedido …' + id.slice(-6), url: '' }];
      for (const p of prods) { const g = porProduto.get(p.id) || { p, pedidos: [] }; g.pedidos.push(id); porProduto.set(p.id, g); }
    }
    const box = document.createElement('div');
    box.style.cssText = 'border:1px solid #FECACA;background:#FEF2F2;border-radius:8px;padding:8px;color:#991B1B';
    const tit = document.createElement('div');
    tit.style.cssText = 'font-weight:600;margin-bottom:2px';
    tit.textContent = `Falta dado fiscal (${porProduto.size} produto${porProduto.size > 1 ? 's' : ''})`;
    const sub = document.createElement('div');
    sub.style.cssText = 'font-size:12px;color:#7F1D1D;margin-bottom:4px';
    sub.textContent = 'Resolver abre o produto. Depois de salvar, a nota sai e a etiqueta imprime sozinha.';
    box.append(tit, sub);
    for (const { p, pedidos } of porProduto.values()) {
      const linha = document.createElement('div');
      linha.style.cssText = 'display:grid;grid-template-columns:32px 1fr auto;align-items:center;gap:8px;margin-top:6px;font-size:12px';
      const img = document.createElement(p.imagem ? 'img' : 'div');
      if (p.imagem) { img.src = p.imagem; img.alt = ''; }
      img.style.cssText = 'width:32px;height:32px;border-radius:6px;object-fit:cover;background:#fff;border:1px solid #FECACA';
      const t = document.createElement('div');
      t.style.cssText = 'min-width:0';
      const nome = document.createElement('div');
      nome.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#0F172A';
      nome.textContent = p.nome + (p.variacao ? ` (${p.variacao})` : '');
      nome.title = p.nome;
      const det = document.createElement('div');
      det.style.cssText = 'color:#7F1D1D';
      det.textContent = pedidos.length > 1 ? `${pedidos.length} pedidos parados` : `Pedido …${pedidos[0].slice(-6)}`;
      det.title = (m[pedidos[0]] || {}).motivo || '';
      t.append(nome, det);
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Resolver';
      b.style.cssText = 'border:0;border-radius:6px;padding:5px 10px;background:#B91C1C;color:#fff;font-weight:600;cursor:pointer';
      b.onclick = () => {
        if (p.url) { window.open(p.url, '_blank', 'noopener'); log(`Abrindo o produto para corrigir: ${p.nome.slice(0, 40)}`); return; }
        const mm = travados(); for (const id of pedidos) delete mm[id]; gravarTravados(mm); desenharTravados(); avisarTravados(); if (ligado()) rodada();
      };
      linha.append(img, t, b);
      box.appendChild(linha);
    }
    areaTravados.appendChild(box);
  }
  function avisarTravados(extra) {
    const m = travados();
    const msgs = Object.keys(m).map((id) => `pedido ${id}: falta dado fiscal do produto; clique em Resolver no quadrinho do TikTok ou em Pendências no painel`);
    if (extra) msgs.push(...extra);
    try { chrome.runtime.sendMessage({ tipo: 'pendencia', fonte: 'TikTok', texto: msgs.length ? msgs.join(' | ') : null }); } catch (_) { /* extensão recarregada */ }
  }
  // Pedido impresso: some do histórico o que já se resolveu (avisos daquele pedido e as paradas
  // passageiras, como "Parei", "tentando de novo", "esta assumiu"). Fica só "Etiqueta impressa".
  const PASSAGEIRO = /Parei: |esta assumiu|tentando de novo|imprimindo de novo|Reimprimindo|janela com os arquivos|não ficou disponível|o TikTok recusou a nota agora/;
  function semResolvidos(linhas, msg) {
    if (!/^(Etiqueta impressa|Impresso de novo)/.test(msg)) return linhas;
    const ids = [...msg.matchAll(/…(\d{6})/g)].map((m) => m[1]);
    return linhas.filter((l) => !PASSAGEIRO.test(l) && !ids.some((id) => l.includes('…' + id)));
  }
  let ultimaLinha = '';
  function log(msg) {
    if (msg === ultimaLinha) return; // a mesma frase seguida não repete
    ultimaLinha = msg;
    for (const d of [...registro.children]) if (!semResolvidos([d.textContent], msg).length) d.remove();
    try { sessionStorage.setItem(CHAVE + '-log', JSON.stringify(semResolvidos(JSON.parse(sessionStorage.getItem(CHAVE + '-log') || '[]'), msg))); } catch (_) { /* sem armazenamento */ }
    const linha = document.createElement('div');
    linha.textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ' ' + msg;
    registro.prepend(linha);
    while (registro.children.length > 30) registro.lastChild.remove();
    try { const h = JSON.parse(sessionStorage.getItem(CHAVE + '-log') || '[]'); h.unshift(linha.textContent); sessionStorage.setItem(CHAVE + '-log', JSON.stringify(h.slice(0, 30))); } catch (_) { /* sem armazenamento */ }
  }
  function desenhar(msg) {
    const lig = dono !== null;
    botao.textContent = lig ? 'Desligar no app' : 'Ligar no app';
    botao.style.background = lig ? '#FEE2E2' : '#2563EB';
    botao.style.color = lig ? '#B91C1C' : '#fff';
    estado.textContent = msg || (ligado() ? 'Esta é a aba da automação. Fica no grupo Automação; use outras abas para trabalhar.'
      : ligadoOutra() ? 'Ligada. Roda na aba do grupo Automação; esta aba fica livre para você.'
        : 'Desligada: não emite nota nem imprime.');
    mostrar();
  }
  botao.onclick = () => {
    window.open('http://127.0.0.1:9100/configuracoes', '_blank', 'noopener'); // só o app liga e desliga
  };
  try { const h = JSON.parse(sessionStorage.getItem(CHAVE + '-log') || '[]').filter((l) => !/nenhum pedido novo/.test(l)); sessionStorage.setItem(CHAVE + '-log', JSON.stringify(h)); } catch (_) { /* nada */ }
  try { for (const l of JSON.parse(sessionStorage.getItem(CHAVE + '-log') || '[]').reverse()) { const d = document.createElement('div'); d.textContent = l; registro.prepend(d); } } catch (_) { /* nada */ }
  document.body.appendChild(caixa);
  document.body.appendChild(pilula);
  desenhar();
  desenharTravados();

  // ---------- endereço do destinatário ----------
  // Depois de criar as etiquetas, lê no próprio TikTok o endereço em campos (rua, número, complemento,
  // bairro, cidade, UF, CEP) com o rastreio da iMile e manda só isso para a ponte local, que escreve
  // rua e número antes do complemento na etiqueta. Telefone e e-mail não saem daqui.
  async function capturarEnderecos(ids) {
    const falta = new Set(ids);
    const fim = Date.now() + 45000;
    while (falta.size && Date.now() < fim) {
      try {
        const r = await fetch('/api/fulfillment/order/get?aid=4068&locale=pt-BR', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ main_order_id: [...falta] }) });
        const j = await r.json();
        const lista = [];
        for (const o of (j && j.data && j.data.main_order) || []) {
          const rastreio = ((o.delivery_module || [])[0] || {}).tracking_no;
          if (!rastreio) continue;
          const c = Object.fromEntries((((o.buyer_info_module || {}).shipping_address || {}).items || []).map((i) => [i.key, i.value]));
          lista.push({ rastreio, nome: (o.buyer_info_module || {}).cpf_name || c.name, nick: (o.buyer_info_module || {}).actual_buyer_nickname, usuario: (o.buyer_info_module || {}).buyer_nickname, rua: c.street_name, numero: c.street_number, complemento: c.address_detail, bairro: c.neighborhood, cidade: c.geo_l2, uf: c.geo_l1, cep: c.zipcode });
          falta.delete(String(o.main_order_id));
        }
        if (lista.length) chrome.runtime.sendMessage({ tipo: 'enderecos', lista });
      } catch (_) { /* tenta de novo */ }
      if (falta.size) await esperar(2500);
    }
    if (falta.size) log(`Endereço de ${falta.size} pedido(s) sai como o TikTok manda`);
  }

  // ---------- utilidades da página ----------
  async function achar(fn, ms = 20000) {
    const fim = Date.now() + ms;
    while (Date.now() < fim) { const r = fn(); if (r) return r; await esperar(400); }
    return null;
  }
  const botaoPorTexto = (re, raiz = document) => [...raiz.querySelectorAll('button')].find((b) => visivel(b) && !b.disabled && re.test(texto(b)));
  // linhas de pedido: o elemento mais próximo do número do pedido (18 dígitos) que tem a caixa de seleção
  function linhasDePedido() {
    const out = [];
    const vistos = new Set();
    for (const el of document.querySelectorAll('a, span, div')) {
      const t = texto(el);
      if (!/^\d{18}$/.test(t) || vistos.has(t)) continue;
      let linha = el;
      for (let i = 0; i < 12 && linha && !linha.querySelector('input[type="checkbox"]'); i++) linha = linha.parentElement;
      if (!linha) continue;
      vistos.add(t);
      out.push({ pedido: t, linha });
    }
    return out;
  }
  // lista carregada de verdade: o contador "N pedidos encontrados" apareceu e as linhas na tela
  // batem com ele. Lista vazia só vale se continuar vazia depois de mais 8 s (o TikTok lento mostra
  // a tela sem linhas enquanto carrega e a rodada dizia "nenhum pedido novo" com pedido esperando).
  const contador = () => { const t = texto(document.body); const m = t.match(/(\d+)\s*pedidos? encontrados?/i); return m ? Number(m[1]) : /Nenhum pedido/i.test(t) ? 0 : null; };
  async function listaCarregada() {
    const ok = await achar(() => { const n = contador(); if (n === null) return false; return n === 0 || linhasDePedido().length >= Math.min(n, 20); }, 60000);
    if (!ok) return false;
    if (contador() === 0 && !linhasDePedido().length) {
      await esperar(8000);
      // 03/12/2026: fila vazia, o TikTok redesenha a lista e por um instante some o contador ("Parei: a
      // lista de pedidos não carregou" a cada rodada com 0 pedidos). Espera ele voltar antes de desistir.
      const n = await achar(() => { const c = contador(); return c === null ? null : { c }; }, 20000).then((r) => (r ? r.c : null));
      if (n === null) return false;
      if (n > 0 && !(await achar(() => linhasDePedido().length >= Math.min(n, 20), 30000))) return false;
    }
    await esperar(1500);
    return true;
  }
  const statusNfe = (linha) => {
    const t = texto(linha);
    if (/Sem NF-e/i.test(t)) return 'sem';
    if (/Processando NF-e/i.test(t)) return 'processando';
    if (/estornad/i.test(t)) return 'estornada';
    if (/\b\d+\s*NF-e\b/.test(t)) return 'emitida';
    return '?';
  };

  // fecha gaveta/janela aberta (botão de fechar ou Esc)
  async function fecharGaveta() {
    const x = [...document.querySelectorAll('[aria-label="Close"], [class*="close-icon"], [class*="drawer-close"], [class*="modal-close"]')].find(visivel);
    if (x) x.click(); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await esperar(800);
  }

  // ---------- emitir NF-e de um pedido ----------
  // mensagens rápidas (toast) do TikTok: some em poucos segundos, então lê enquanto espera
  const avisosNaTela = () => [...document.querySelectorAll('[class*="message"], [class*="toast"], [class*="notification"], [role="alert"]')].filter(visivel).map(texto).filter(Boolean);
  const ERRO_CADASTRO = /33009007|informa[çc][õo]es (fiscais|obrigat[óo]rias)/i;
  // erro de cadastro trava o pedido; qualquer outro erro (lentidão, falha de rede) tenta na próxima rodada
  const erro = (msg, cadastro = false) => Object.assign(new Error(msg), { cadastro });
  // Emissão pela API do próprio Seller Center (a mesma que o botão "Emitir NF-e" chama, mapeada
  // no código público da página): todos os pedidos numa chamada só, em segundos. Devolve
  // { ok:[ids], cadastro:{id:msg}, outro:{id:msg} } ou null quando a API não respondeu como
  // esperado (aí a rodada usa o caminho por cliques).
  async function emitirNfeApi(ids) {
    try {
      const q = '?aid=4068&locale=pt-BR';
      const r1 = await fetch('/api/fulfillment/order/get' + q, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ main_order_id: ids }) });
      const j1 = await r1.json();
      if (!j1 || j1.code !== 0) return null;
      const lista = [];
      for (const o of (j1.data && j1.data.main_order) || []) {
        const id = String(o.main_order_id);
        const uni = ((o.fulfill_unit_id_mapper || [])[0] || {}).fulfill_unit_id;
        if (ids.includes(id) && uni) lista.push({ fulfill_unit_id: String(uni), order_ids: [id] });
      }
      if (!lista.length) return null;
      const r2 = await fetch('/api/fulfillment/invoice/create_by_platform' + q, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ platform_invoice_list: lista }) });
      const j2 = await r2.json();
      if (!j2 || j2.code !== 0) { /* recusa da API: segue pelos cliques, sem avisar */ void 0; return null; }
      const res = { ok: [], cadastro: {}, outro: {} };
      const falhas = {};
      for (const f of (j2.data && j2.data.platform_invoice_list) || []) {
        const fr = f.fail_reason;
        if (!fr || (!fr.reason_code && !fr.reason_message)) continue;
        for (const id of f.order_ids || []) falhas[String(id)] = `${fr.reason_message || ''} (${fr.reason_code || ''})`.trim();
      }
      for (const { order_ids: [id] } of lista) {
        const m = falhas[id];
        if (!m) res.ok.push(id);
        else if (ERRO_CADASTRO.test(m)) res.cadastro[id] = m;
        else res.outro[id] = m;
      }
      return res;
    } catch (e) { /* falha da API: segue pelos cliques, sem avisar */ void 0; return null; }
  }

  async function emitirNfe(item) {
    const link = [...item.linha.querySelectorAll('*')].find((e) => /^Sem NF-e/i.test(texto(e)) && e.children.length <= 1);
    if (!link) throw erro(`pedido ${item.pedido}: não achei "Sem NF-e"`);
    link.click();
    // a gaveta "Detalhes da NF-e" carrega em partes: espera o botão "Emitir NF-e" aparecer (até 30 s)
    const emitir = await achar(() => /Adicionar NF-e/.test(texto(document.body)) && botaoPorTexto(/^Emitir NF-e$/i), 30000);
    if (!emitir) { await fecharGaveta(); throw erro(`pedido ${item.pedido}: a janela da NF-e não carregou; tento na próxima rodada`); }
    const opcao = [...document.querySelectorAll('label, [role="radio"]')].find((e) => visivel(e) && /^Emitir (uma )?NF-e$/i.test(texto(e)));
    if (opcao && !opcao.querySelector('input:checked')) { opcao.click(); await esperar(600); }
    const antes = new Set(avisosNaTela()); // ignora avisos que já estavam na tela
    emitir.click();
    // resultado: erro de cadastro (33009007), outro erro, ou a NF-e entra em processamento
    let resultado = null;
    const fim = Date.now() + 15000;
    while (Date.now() < fim && !resultado) {
      await esperar(250);
      const confirmar = botaoPorTexto(/^(Confirmar|Emitir)$/i);
      if (confirmar) { confirmar.click(); continue; }
      for (const a of avisosNaTela().filter((x) => !antes.has(x))) {
        if (ERRO_CADASTRO.test(a)) { resultado = { cadastro: a }; break; }
        if (/n[ãa]o foi poss[íi]vel|erro|falh/i.test(a)) { resultado = { outro: a }; break; }
        if (/sucesso|emitid|processando/i.test(a)) { resultado = { ok: a }; break; }
      }
      // o botão vira um "carregando" sem texto enquanto envia: só conta como fechada sem "Adicionar NF-e" na tela
      if (!resultado && !/Adicionar NF-e/.test(texto(document.body))) resultado = { ok: 'gaveta fechou' };
    }
    if (botaoPorTexto(/^Emitir NF-e$/i)) await fecharGaveta();
    await esperar(800);
    if (resultado && resultado.cadastro) throw erro(`pedido ${item.pedido}: faltam dados fiscais do produto no cadastro do TikTok (erro 33009007)`, true);
    if (resultado && resultado.outro) throw erro(`pedido ${item.pedido}: o TikTok recusou agora (${resultado.outro.slice(0, 120)}); tento na próxima rodada`);
    if (!resultado) throw erro(`pedido ${item.pedido}: o TikTok não respondeu ao emitir; confiro na próxima rodada`);
    log(`Nota fiscal pedida: pedido …${item.pedido.slice(-6)}`);
  }

  // ---------- criar e imprimir etiquetas ----------
  async function criarEtiquetas(itens) {
    for (const it of itens) {
      const cb = it.linha.querySelector('input[type="checkbox"]');
      if (cb && !cb.checked) { (cb.closest('label') || cb).click(); await esperar(300); }
    }
    const criar = await achar(() => botaoPorTexto(/^Criar e imprimir etiqueta/i), 8000);
    if (!criar) throw new Error('o botão "Criar e imprimir etiqueta" não ficou disponível');
    criar.click();
    aConferir(itens.map((i) => i.pedido)); // a conferência reimprime se o arquivo não chegar na térmica
    capturarEnderecos(itens.map((i) => i.pedido)); // em paralelo: a ponte espera o endereço até 20 s
    // primeira vez o TikTok pergunta como imprimir: confirma o padrão já configurado
    const padrao = await achar(() => botaoPorTexto(/Imprimir etiquetas no momento do envio/i), 5000);
    if (padrao) padrao.click();
    // "Etiqueta(s) de envio já impressas": não reimprime sozinho; cancela e registra
    const jaImpressa = await achar(() => botaoPorTexto(/^Continuar imprimindo$/i), 4000);
    if (jaImpressa) {
      const cancelar = botaoPorTexto(/^Cancelar$/i);
      if (cancelar) cancelar.click();
      marcarFeito(itens.map((i) => i.pedido));
      throw new Error('o TikTok avisou que a etiqueta já foi impressa; não reimprimi');
    }
    // às vezes o TikTok mostra antes a gaveta "Resultado de envio" (etiqueta criada, falta imprimir)
    const janelaArquivos = () => [...document.querySelectorAll('div')].find((d) => visivel(d) && /Imprimir resultado/.test(texto(d)) && /\.txt/.test(texto(d)));
    // a janela "Imprimir resultado" é baixada pelo tiktok.js; aqui só espera ela aparecer.
    // Se só ficou a gaveta "Resultado de envio" (etiqueta criada, sem a janela), pede a impressão nela.
    let pronto = await achar(janelaArquivos, 90000); // TikTok lento: espera até 1,5 min
    if (!pronto) {
      const imprimir = botaoPorTexto(/^Imprimir etiqueta de envio$/i);
      if (imprimir) { imprimir.click(); pronto = await achar(janelaArquivos, 60000); }
    }
    marcarFeito(itens.map((i) => i.pedido)); // a etiqueta foi criada: não cria de novo (a conferência reimprime se faltar)
    if (!pronto) throw new Error('a janela com os arquivos das etiquetas não apareceu; a conferência reimprime em 3 minutos');
    await esperar(4000);
    const fechar = botaoPorTexto(/^Fechar$/i);
    if (fechar) fechar.click();
    await esperar(800);
    if (botaoPorTexto(/^Imprimir etiqueta de envio$/i)) await fecharGaveta(); // fecha "Resultado de envio"
    log(`Etiqueta impressa: ${itens.map((i) => 'pedido …' + i.pedido.slice(-6)).join(', ')}`);
  }

  // ---------- reimprimir o que não chegou na térmica (lista "Aguardando coleta") ----------
  const REIMPRIMIR = CHAVE + '-reimprimir';
  async function reimprimir(ids) {
    if (!(await listaCarregada())) throw new Error('a lista "Aguardando coleta" não carregou');
    const linhas = linhasDePedido().filter((i) => ids.includes(i.pedido));
    const m = lerConferir();
    for (const id of ids) if (m[id]) m[id].tentativas = (m[id].tentativas || 0) + 1;
    gravarConferir(m);
    if (!linhas.length) { log('Não achei os pedidos em "Aguardando coleta" para imprimir de novo'); return; }
    for (const it of linhas) { const cb = it.linha.querySelector('input[type="checkbox"]'); if (cb && !cb.checked) { (cb.closest('label') || cb).click(); await esperar(300); } }
    const doc = await achar(() => botaoPorTexto(/^Imprimir documentos?$/i), 8000);
    if (!doc) throw new Error('o botão "Imprimir documento" não apareceu');
    doc.click();
    // janela "Imprimir documento" (etiqueta de envio + NF-e, ZPL): botão Imprimir
    const imp = await achar(() => { const d = [...document.querySelectorAll('[role="dialog"], [class*="modal"]')].find((x) => visivel(x) && /Imprimir documento/.test(texto(x))); return d && botaoPorTexto(/^Imprimir$/i, d); }, 15000);
    if (!imp) throw new Error('a janela "Imprimir documento" não abriu');
    imp.click();
    // já impressa no TikTok, mas a ponte confirmou que NÃO saiu na térmica: continua
    const cont = await achar(() => botaoPorTexto(/^Continuar imprimindo$/i), 15000);
    if (cont) cont.click();
    const janela = await achar(() => [...document.querySelectorAll('div')].find((d) => visivel(d) && /Imprimir resultado/.test(texto(d)) && /\.txt/.test(texto(d))), 90000);
    if (!janela) throw new Error('a janela com os arquivos não apareceu na reimpressão');
    await esperar(4000); // o tiktok.js baixa os arquivos; a ponte imprime
    const fechar = botaoPorTexto(/^Fechar$/i); if (fechar) fechar.click();
    log(`Impresso de novo (não tinha saído na térmica): ${linhas.map((i) => 'pedido …' + i.pedido.slice(-6)).join(', ')}`);
  }

  // robô do TikTok sem aba (background, robo-tiktok.js) rodou com sucesso nos últimos 3 min?
  async function roboEmDia(agora = Date.now()) {
    try { const est = (await chrome.storage.local.get('ttRobo')).ttRobo; return !!est && est.saude === 'ok' && agora - (Number(est.em) || 0) < 3 * 60 * 1000; } catch (_) { return false; }
  }

  // ---------- vigia leve (05/12/2026) ----------
  // Recarregar Pedidos a cada minuto baixa ~250 arquivos; com Wi-Fi instável o TikTok dava "falha ao
  // carregar". Entre as rodadas a página fica parada e a automação consulta só a lista "Para enviar"
  // pela API (1 chamada por minuto). Recarrega e roda a rodada completa só quando a lista mudou
  // (pedido novo, saiu, NF-e ou etiqueta mudou), quando uma etiqueta não saiu na térmica, a cada
  // 15 min por garantia, ou quando a API falhou 3 vezes seguidas (volta ao jeito antigo, nunca fica cega).
  const VIGIA_TETO = 30 * 60 * 1000; // 15/12/2026: era 15 min; a API já avisa qualquer mudança na lista
  const VIGIA_FALHAS = 3;
  const TAB_PARA_ENVIAR = '101';
  // impressão digital da lista: id + status + ações (ordenadas: o TikTok embaralha) + etiqueta
  async function digitalDaLista() {
    try {
      const corpo = { search_condition: { condition_list: { search_tab: { value: [TAB_PARA_ENVIAR] } } }, offset: 0, count: 50, sort_info: '1', search_cursor: '', pagination_type: 0 };
      const r = await fetch('/api/fulfillment/order/list?aid=4068&locale=pt-BR', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
      const j = await r.json();
      if (!j || j.code !== 0 || !j.data) return null;
      const linhas = (j.data.main_orders || []).map((o) => [String(o.main_order_id), JSON.stringify(o.order_status_module || null),
        JSON.stringify(((o.action_module || {}).action_list || []).slice().sort((a, b) => a - b)), JSON.stringify(o.print_label_module || null)].join('|')).sort();
      return `${Number(j.data.total_count) || 0}\n${linhas.join('\n')}`;
    } catch (_) { return null; }
  }
  // devolve o motivo de voltar a recarregar: mudou, reimprimir, teto, falhou ou desligada
  async function vigiar(base, inicio, ativo = ligado) {
    let falhas = 0;
    for (;;) {
      await esperar(INTERVALO);
      if (!ativo()) return 'desligada';
      if (Date.now() - inicio >= VIGIA_TETO) return 'teto';
      const falta = (await roboEmDia()) ? [] : await faltandoImprimir(3 * 60 * 1000); // robô em dia reimprime sozinho
      if (falta && falta.length) return 'reimprimir';
      const d = await digitalDaLista();
      if (d === null) { if (++falhas >= VIGIA_FALHAS) return 'falhou'; continue; }
      falhas = 0;
      if (base === null) base = d;
      else if (d !== base) return 'mudou';
      desenhar(`Tudo em dia. Vigiando pela API, sem recarregar (última conferência ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}).`);
    }
  }

  // ---------- rodada ----------
  let rodando = false;
  let emitiuAgora = false;
  let conferencia = 'ok';
  async function rodada() {
    if (!ligado() || rodando) return;
    // reimpressão pendente: esta página é a lista "Aguardando coleta"
    let pend = null; try { pend = JSON.parse(sessionStorage.getItem(REIMPRIMIR) || 'null'); } catch (_) { /* nada */ }
    if (pend && pend.length) {
      if (!/order_status(%5B%5D|\[\])=2/.test(location.href)) { irPara(URL_COLETA); return; }
      rodando = true;
      try { sessionStorage.removeItem(REIMPRIMIR); desenhar('Reimprimindo o que não chegou na térmica…'); await reimprimir(pend); } catch (e) { log(e.message); }
      finally { rodando = false; esperar(3000).then(() => { if (ligado()) irPedidos(); }); }
      return;
    }
    if (!location.href.startsWith('https://seller-br.tiktok.com/order') || !/tab=to_ship/.test(location.href) || /order_status(%5B%5D|\[\])=/.test(location.href)) {
      desenhar('Indo para Pedidos > Para enviar…');
      irPedidos();
      return;
    }
    rodando = true;
    let rodadaOk = false;
    try {
      desenhar('Conferindo pedidos…');
      // 0) etiqueta criada há 3 min ou mais e que não saiu na térmica: vai reimprimir
      // robô sem aba em dia (robo-tiktok.js): ele emite a NF-e e reimprime; esta aba só cria a etiqueta
      const robo = await roboEmDia();
      const falta = robo ? [] : await faltandoImprimir(3 * 60 * 1000);
      conferencia = falta === null ? 'sem-ponte' : 'ok';
      publicar({ ttConferencia: { res: conferencia, quando: Date.now() } });
      if (falta && falta.length) {
        log(`A etiqueta não saiu na térmica; imprimindo de novo: ${falta.map((i) => 'pedido …' + i.slice(-6)).join(', ')}`);
        try { sessionStorage.setItem(REIMPRIMIR, JSON.stringify(falta.slice(0, MAX_POR_RODADA))); } catch (_) { /* nada */ }
        irPara(URL_COLETA);
        return;
      }
      if (!(await listaCarregada())) throw new Error('a lista de pedidos não carregou');
      // pedidos ainda em Para enviar: com a lista inteira na tela, a ponte solta da Separação o que já saiu
      { const n = contador(), todos = linhasDePedido().map((i) => i.pedido); if (n !== null && todos.length === n) pedir({ tipo: 'abertos', loja: 'tiktok', pedidos: todos, completo: true }); enviarMedidas(todos); }
      // 0b) "Aguardando coleta" de hoje/ontem que não saiu na térmica (etiqueta criada à mão ou por
      //     outro caminho): entra na conferência e é impresso na próxima rodada (até 3 tentativas)
      let conferirLogo = false;
      const coleta = linhasDePedido().filter((i) => aguardandoColeta(i.linha) && recente(i.linha) && !lerConferir()[i.pedido]).map((i) => i.pedido);
      if (coleta.length && !robo) {
        const ponte = await impressosNaPonte();
        let rast = null; try { rast = ponte ? await rastreiosDe(coleta) : null; } catch (_) { rast = null; }
        if (ponte && rast) {
          const naoSaiu = coleta.filter((id) => rast[id] && !ponte.has(rast[id]));
          if (naoSaiu.length) {
            const m = lerConferir();
            for (const id of naoSaiu) m[id] = { quando: Date.now() - 3 * 60 * 1000, tentativas: 0 };
            gravarConferir(m);
            log(`Aguardando coleta sem etiqueta na térmica: ${naoSaiu.map((i) => 'pedido …' + i.slice(-6)).join(', ')}; imprimindo`);
            conferirLogo = true;
          }
        }
      }
      // 1) primeiro imprime o que já tem NF-e: um pedido com problema nunca segura os outros
      const ja = feitos();
      const prontos = linhasDePedido().filter((i) => !aguardandoColeta(i.linha) && statusNfe(i.linha) === 'emitida' && !ja[i.pedido]).slice(0, MAX_POR_RODADA);
      if (!ligado()) throw new Error('desligada no meio da rodada; nada foi feito');
      if (prontos.length) await criarEtiquetas(prontos);
      // 2) depois tenta emitir a NF-e dos pedidos "Sem NF-e", um por um; o que falhar vira pendência
      //    pedido travado por cadastro vai para a lista "Resolver" e é tentado de novo sozinho a cada 5 min
      const trav = travados();
      const linhas = linhasDePedido().filter((i) => !aguardandoColeta(i.linha));
      for (const id of Object.keys(trav)) {
        const l = linhas.find((i) => i.pedido === id);
        if (!l || statusNfe(l.linha) !== 'sem') delete trav[id]; // NF-e emitida à mão ou pedido saiu da lista
      }
      // travado de versão anterior, sem os produtos: busca para a lista "Resolver" abrir a página certa
      const semProduto = Object.keys(trav).filter((id) => !(trav[id].produtos && trav[id].produtos.length));
      if (semProduto.length) { const pr = await produtosDe(semProduto); for (const id of semProduto) if (pr[id]) trav[id].produtos = pr[id]; }
      // travado há 5 min ou mais (ou o produto acabou de ser salvo): tenta de novo pela API
      const repetir = linhas.filter((i) => statusNfe(i.linha) === 'sem' && trav[i.pedido] && Date.now() - (trav[i.pedido].tentativa || trav[i.pedido].quando || 0) >= REPETIR_TRAVADO).map((i) => i.pedido);
      const semNota = robo ? [] : linhas.filter((i) => statusNfe(i.linha) === 'sem' && (!trav[i.pedido] || repetir.includes(i.pedido))).slice(0, MAX_POR_RODADA);
      let emitidas = 0;
      const avisos = [];
      // primeiro pela API (rápido, todos de uma vez); o que ela não resolver vai pelos cliques
      let viaCliques = semNota;
      if (semNota.length && ligado()) {
        const api = await emitirNfeApi(semNota.map((i) => i.pedido));
        if (api) {
          emitidas += api.ok.length;
          if (api.ok.length) log(`Nota fiscal pedida: ${api.ok.map((i) => 'pedido …' + i.slice(-6)).join(', ')}`);
          const novos = Object.keys(api.cadastro).filter((id) => !trav[id]);
          const prods = novos.length ? await produtosDe(novos) : {};
          for (const linha of atualizarTravados(trav, api, prods, Date.now())) log(linha);
          for (const [id, m] of Object.entries(api.outro)) { avisos.push(m); log(`Pedido …${id.slice(-6)}: o TikTok recusou a nota agora; tento de novo em 1 minuto`); }
          const resolvidos = new Set([...api.ok, ...Object.keys(api.cadastro), ...Object.keys(api.outro)]);
          viaCliques = semNota.filter((i) => !resolvidos.has(i.pedido));
        }
      }
      // a repetição de travado é só pela API (os cliques abririam a gaveta à toa)
      viaCliques = viaCliques.filter((i) => !trav[i.pedido]);
      for (const it of viaCliques) {
        if (!ligado()) { log('Desligada antes de terminar; o resto fica para quando ligar'); break; }
        try { await emitirNfe(it); emitidas++; } catch (e) {
          if (e.cadastro) {
            trav[it.pedido] = { quando: Date.now(), tentativa: Date.now(), motivo: e.message, produtos: (await produtosDe([it.pedido]))[it.pedido] || [] };
            log(e.message + '. Clique em Resolver.');
          } else { avisos.push(e.message); log(e.message); }
        }
      }
      gravarTravados(trav);
      desenharTravados();
      // NF-e acabou de ser pedida ou ainda está processando: próxima conferência em 15 s
      const processando = linhasDePedido().filter((i) => statusNfe(i.linha) === 'processando').length;
      let n = 0; try { n = Number(sessionStorage.getItem(CH_RAPIDO) || 0); } catch (_) { /* nada */ }
      emitiuAgora = ((emitidas > 0 || processando > 0) && n < RAPIDO_MAX) || conferirLogo;
      try { sessionStorage.setItem(CH_RAPIDO, emitidas > 0 ? '1' : emitiuAgora ? String(n + 1) : '0'); } catch (_) { /* nada */ }
      // nada novo não vira linha no histórico (só a frase de estado abaixo): o histórico é só do que aconteceu
      avisarTravados(avisos.length >= 3 ? avisos : null); // lentidão isolada não acende o vermelho
      desenhar(fraseRodada(emitiuAgora, conferencia, new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })));
      rodadaOk = conferencia === 'ok';
    } catch (e) {
      log('Parei: ' + e.message);
      avisarTravados([e.message]);
      desenhar('Parou nesta rodada: ' + e.message + '. Tenta de novo em 1 minuto.');
    } finally {
      rodando = false;
      // NF-e saindo ou rodada com problema: recarrega como antes; tudo em dia: vigia leve pela API
      if (emitiuAgora || !rodadaOk) esperar(emitiuAgora ? RAPIDO : INTERVALO).then(() => { if (ligado()) irPedidos(); });
      else {
        const inicio = Date.now();
        digitalDaLista().then((base) => vigiar(base, inicio)).then((motivo) => { if (ligado() && motivo !== 'desligada') irPedidos(); });
      }
    }
  }
  // estado global: carrega e acompanha (desligar em outra aba ou no ícone para esta na hora)
  try {
    chrome.storage.onChanged.addListener((mud, area) => {
      if (area === 'local' && mud.ttTentarJa && ligado()) {
        const mm = travados(); for (const id of Object.keys(mm)) mm[id].tentativa = 0; gravarTravados(mm);
        log('Produto salvo: tentando a nota fiscal de novo'); if (!rodando) rodada(); return;
      }
      if (area !== 'local' || !mud[GLOBAL]) return;
      const antes = ligado();
      dono = (mud[GLOBAL].newValue || {}).dono || null;
      if (antes && !ligado()) log(dono ? 'Ligada em outra aba; esta parou' : 'Desligada');
      desenhar();
      if (dono === PELO_ICONE) conferirDona(); // ligada pelo ícone da extensão: uma aba do TikTok assume
    });
    // o pulso relê antes de gravar: se desligaram no app agora mesmo, não religa (14/12/2026)
    const pulsar = async () => { const r = (await chrome.storage.local.get(GLOBAL))[GLOBAL]; if (r && r.dono === meuId) await gravarDono(meuId); };
    Promise.all([pedir({ tipo: 'souAuto' }), chrome.storage.local.get(GLOBAL)]).then(([r0, r]) => {
      souAuto = !!(r0 && r0.sou);
      dono = (r[GLOBAL] || {}).dono || null;
      // versão antiga: a dona era esta aba comum; passa para a aba própria na hora
      if (!souAuto && dono === meuId) { dono = PELO_ICONE; gravarDono(PELO_ICONE); }
      desenhar();
      if (ligado()) { pulsar().catch(() => {}); esperar(3000).then(rodada); } else conferirDona();
    });
    setInterval(() => { if (ligado()) pulsar().catch(() => {}); else if (dono !== null) conferirDona(); }, PULSO);
  } catch (_) { /* extensão recarregada: fica desligada */ }
  // a dona parou de dar sinal: esta aba assume (espera um tempo aleatório e confere de novo para
  // duas abas abertas não assumirem juntas; se outra assumiu antes, o pulso dela já está novo)
  async function conferirDona() {
    try {
      if (!souAuto) return; // só a aba própria da automação assume
      if (!donaSumiu((await chrome.storage.local.get(GLOBAL))[GLOBAL])) return;
      await esperar(1000 + Math.floor(Math.random() * 4000));
      const reg = (await chrome.storage.local.get(GLOBAL))[GLOBAL];
      if (!donaSumiu(reg) || ligado()) return;
      dono = meuId; await gravarDono(meuId);
      log(reg.dono === PELO_ICONE ? 'Ligada' : 'A aba que estava ligada foi fechada; esta assumiu');
      desenhar(); rodada();
    } catch (_) { /* extensão recarregada */ }
  }
  // testes automáticos (teste/ambiente-extensao.js): expõe as funções puras; no Chrome não existe __TESTE__
  if (globalThis.__TESTE__) globalThis.__teste = { semResolvidos, PELO_ICONE, donaSumiu, ORFA, meuId, listaCarregada, contador, linhasDePedido, statusNfe, emitirNfeApi, faltandoImprimir, produtosDe, publicar, URL_PRODUTO, atualizarTravados, fraseRodada, aConferir, lerConferir, travados, feitos, URL_PEDIDOS, URL_COLETA, aguardandoColeta, recente, digitalDaLista, vigiar, VIGIA_TETO, roboEmDia };
})();
