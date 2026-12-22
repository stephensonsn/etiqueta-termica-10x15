// Mercado Livre: impressão automática pela extensão, como o TikTok (02/12/2026). Roda só na aba própria
// da automação (grupo "Automação", aberta pelo background) e na conta que estiver logada nela.
//
// A cada rodada lê "Envios de hoje" e "Próximos dias" (Vendas > lista) e, cartão por cartão:
//   - "Pronta para emitir NF-e"  -> abre a revisão da nota e clica "Emitir NF-e" (emissor do próprio ML);
//   - "Etiqueta pronta para impressão" ainda não impressa na ponte -> "Imprimir etiqueta" -> "Imprimir"
//     na janela "Termica 10x15 (ponte local)" (a ponte responde como Zebra Browser Print);
//   - "Anúncio sem dados fiscais" -> pendência com "Resolver" (link do próprio cartão);
//   - "Para enviar no dia X" -> espera.
// Depois manda à ponte os pedidos que continuam em aberto (a Separação solta o que já saiu).
// Só age quando a quantidade de cartões lidos bate com o número da aba: se o ML mudar a tela, para e avisa.
(() => {
  'use strict';
  const NA_LISTA = /\/vendas\/omni\/lista/.test(location.pathname);
  // 22/12/2026: depois de emitir, o ML termina em /invoices/sku/invoice/<n>/status; sem entrar nela, a aba só voltava 3 min depois
  const NA_NOTA = /\/invoices\/(order|sku)\//.test(location.pathname);
  if (!globalThis.__TESTE__ && !NA_LISTA && !NA_NOTA) return;

  const ABAS = ['TAB_TODAY', 'TAB_NEXT_DAYS'];
  const urlAba = (aba) => `https://vendedores.mercadolivre.com.br/vendas/omni/lista?filters=${aba}&subFilters=&search=&limit=50&offset=0&startPeriod=`;
  const INTERVALO = 60 * 1000;
  // 15/12/2026: recarregar a lista inteira a cada minuto (duas abas, página pesada) deixava o Chrome lento.
  // Entre as leituras completas, a aba confere as duas listas pelo HTML (fetch, sem desenhar nem rodar os
  // scripts do ML) e só recarrega quando há nota para emitir, etiqueta nova ou a cada 10 minutos.
  const LEITURA_CHEIA = 10 * 60 * 1000;
  const MAX_IMPRIMIR = 10;
  const TRAVA_NFE = 15 * 60 * 1000;   // nota pedida: não clica de novo na mesma venda por 15 min
  const MAX_TENTATIVAS_NFE = 3;       // depois disso vira pendência e espera a pessoa
  const CH = 'etiqueta-termica-ml';

  const texto = (el) => (el && (el.innerText || el.textContent) || '').trim();
  const pedir = (msg) => new Promise((ok) => { try { chrome.runtime.sendMessage(msg, (r) => { void (chrome.runtime && chrome.runtime.lastError); ok(r); }); } catch (_) { ok(undefined); } });
  const esperar = async (ms) => { if ((await pedir({ tipo: 'dormir', ms })) === true) return; await new Promise((ok) => setTimeout(ok, ms)); };
  const ler = (k, d) => { try { return JSON.parse(sessionStorage.getItem(CH + k) || 'null') ?? d; } catch (_) { return d; } };
  const gravar = (k, v) => { try { sessionStorage.setItem(CH + k, JSON.stringify(v)); } catch (_) { /* nada */ } };
  const lerL = (k, d) => { try { return JSON.parse(localStorage.getItem(CH + k) || 'null') ?? d; } catch (_) { return d; } };
  const gravarL = (k, v) => { try { localStorage.setItem(CH + k, JSON.stringify(v)); } catch (_) { /* nada */ } };
  const digitos = (s) => String(s || '').replace(/\D/g, '');
  // só a aba da automação navega sozinha; a pessoa tirou a aba do grupo: para aqui (15/12/2026)
  let parado = false;
  try { chrome.runtime.onMessage.addListener((m) => { if (m && m.tipo === 'naoSouAuto') { parado = true; etapa('parou: a aba virou da pessoa'); } }); } catch (_) { /* fora da extensão */ }
  const irPara = (u) => { if (!parado) location.href = u; };
  // etapa em que a automação está, gravada na página (data-etiqueta-ml) e no storage: dá para ver de fora
  // por que ela não agiu, sem abrir o console da extensão
  const etapa = (t) => { try { document.documentElement.setAttribute('data-etiqueta-ml', `${new Date().toTimeString().slice(0, 8)} ${t}`); chrome.storage.local.set({ mlEtapa: { t, quando: Date.now() } }); } catch (_) { /* nada */ } };

  // ---------- leitura da lista ----------
  // 22/12/2026: o ML trocou o botão "Emitir NF-e" por "Emitir nota fiscal"; aceita os dois nomes
  const EMITIR = /^Emitir (NF-?e|nota fiscal)$/i;
  const mesmoRotulo = (txt, rotulo) => (rotulo instanceof RegExp ? rotulo.test(txt) : txt === rotulo);
  function situacao(t) {
    if (/venda cancelada|cancelad[ao]\. n[ãa]o envi/i.test(t)) return 'cancelada';
    if (/devolu[çc][ãa]o/i.test(t) && !/pronta|imprimir/i.test(t)) return 'devolucao';
    if (/sem dados fiscais/i.test(t)) return 'fiscal';
    if (/pronta para emitir NF-e/i.test(t)) return 'emitir';
    if (/etiqueta pronta para impress[ãa]o/i.test(t)) return 'imprimir';
    return 'esperar';
  }
  function lerCartao(row) {
    const t = texto(row);
    const venda = (t.match(/#(2\d{12,18})/) || [])[1] || '';
    const envio = (t.match(/Identificador do envio:\s*#?(\d{8,14})/i) || [])[1] || '';
    const links = [...row.querySelectorAll('a')].map((a) => a.href || a.getAttribute && a.getAttribute('href') || '').filter(Boolean);
    const pedidosLink = links.map((h) => (h.match(/\/order\/(\d{10,20})/) || [])[1]).filter(Boolean);
    const botao = (rotulo) => [...row.querySelectorAll('a, button')].find((b) => mesmoRotulo(texto(b), rotulo) && !/disabled/.test(String(b.className || '')) && !b.disabled);
    const emitir = botao(EMITIR);
    const fiscal = botao('Adicionar dados fiscais');
    const titulo = (t.split('\n').map((x) => x.trim()).find((x) => /^(Kit|Mini|Squishy|Pacote|[A-ZÁ-Ú][a-zá-ú]+ )/.test(x) && x.length > 15 && !/^(Etiqueta|Pronta|Anúncio|Para enviar|Você|Identificador|Não afeta|Iniciar|Logo|Adicione|O comprador)/.test(x)) || '').slice(0, 120);
    // comprador do cartão: o ML escreve apelido, nome e apelido de novo (03/12/2026: a etiqueta sai no nome de
    // quem recebe, que pode ser outra pessoa; a busca da Fila acha pelo comprador ou pelo apelido)
    const ls = t.split('\n').map((x) => x.trim()).filter(Boolean);
    let nick = '', comprador = '';
    for (let i = 0; i + 2 < ls.length; i++) {
      if (ls[i] === ls[i + 2] && /^[A-Za-z0-9._-]{4,40}$/.test(ls[i]) && /[A-Za-zÀ-ú]{2,}/.test(ls[i + 1]) && ls[i + 1] !== ls[i] && !/^#/.test(ls[i + 1])) { nick = ls[i]; comprador = ls[i + 1].slice(0, 80); break; }
    }
    return {
      venda, envio, situacao: situacao(t), titulo, nick, comprador,
      ids: [...new Set([venda, envio, ...pedidosLink].map(digitos).filter(Boolean))],
      urlEmitir: emitir ? (emitir.href || '') : '', urlFiscal: fiscal ? (fiscal.href || '') : '',
      botaoImprimir: botao('Imprimir etiqueta') || null,
    };
  }
  const cartoes = () => [...document.querySelectorAll('.sc-row')].map(lerCartao);
  // ---------- lista pela API da própria página (15/12/2026) ----------
  // A tela de vendas monta a lista com uma chamada interna (POST /vendas/omni/lista/api/channels/event-request,
  // pedido "GET /sales-omni/packs/marketplace/list"). Ela devolve ~150 KB de JSON com venda, envio, comprador,
  // situação e botões de cada linha; o HTML da página tinha ~800 KB. A conferência leve usa só ela.
  const URL_API = '/vendas/omni/lista/api/channels/event-request';
  function pedidoDaLista(aba, offset) {
    const qp = [['referrer', 'web-wrapper'], ['store', ''], ['subFilters', ''], ['limit', '50'], ['offset', String(Math.max(0, offset | 0))], ['activeChannels', 'marketplace'], ['filters', aba]];
    return { baseUrl: '/sales-omni', method: 'GET', path: '/packs/marketplace/list', loadingEvents: [], errorEvents: [], successEvents: [],
      successEventsWithClientContext: [], queryParams: qp.map(([key, value]) => ({ key, value })), pathParams: [], bodyParams: [], headers: [], search: false };
  }
  // uma linha do JSON no mesmo formato de lerCartao (pura, testada)
  function cartaoDoJson(b) {
    const d = (b && b.data) || {};
    const idf = d.identificationData || {}, st = d.statusActionsData || {}, prod = d.productData || {};
    const acoes = [st.primaryAction, ...(((st.secondaryActions || {}).actions) || [])].filter(Boolean);
    const acao = (rotulo) => acoes.find((a) => mesmoRotulo(String(a.text || '').trim(), rotulo) && !a.disabled);
    const t = [st.status, st.description, ...acoes.map((a) => a.text)].filter(Boolean).join('\n');
    const venda = digitos(idf.id);
    const envio = idf.shipmentId ? String(idf.shipmentId) : '';
    const daLinha = String(b.id || '').match(/\d{10,20}/g) || [];
    const emitir = acao(EMITIR), fiscal = acao('Adicionar dados fiscais');
    const comprador = (idf.buyer || {}).name || '', nick = (idf.buyer || {}).nickName || '';
    return {
      venda, envio, situacao: situacao(t), titulo: String(prod.label || '').slice(0, 120), nick: nick === comprador ? '' : nick, comprador: comprador.slice(0, 80),
      produtos: produtosDoJson(prod),
      ids: [...new Set([venda, envio, ...daLinha].map(digitos).filter(Boolean))],
      urlEmitir: emitir ? (emitir.url || '') : '', urlFiscal: fiscal ? (fiscal.url || '') : '',
      botaoImprimir: acao('Imprimir etiqueta') ? true : null,
    };
  }
  // 16/12/2026: o que foi vendido em cada envio (título, variação, SKU, quantidade, anúncio). A Separação usa para
  // mostrar o produto e calcular a embalagem do pedido que não veio em planilha (pura, testada)
  function produtosDoJson(prod) {
    const lista = Array.isArray(prod && prod.products) && prod.products.length ? prod.products : (prod && prod.label ? [prod] : []);
    return lista.slice(0, 20).map((p) => {
      const sku = String(((p.skuData || {}).value) || String(p.sku || '').replace(/^SKU:\s*/i, '') || '').trim();
      const anuncio = (String(p.url || '').match(/\/(MLB)-?(\d{6,14})/) || []).slice(1).join('');
      return {
        titulo: String(p.label || '').trim().slice(0, 160),
        variacao: (Array.isArray(p.descriptions) ? p.descriptions : []).map((d) => String(d || '').trim()).filter(Boolean).join(' · ').slice(0, 120),
        sku: /…$/.test(sku) ? '' : sku.slice(0, 60),
        qtd: Math.max(1, Math.min(999, parseInt(String(p.quantity || '').replace(/\D/g, ''), 10) || 1)),
        anuncio,
      };
    }).filter((p) => p.titulo);
  }
  function linhasDoJson(j) {
    const linhas = [];
    const coletar = (b) => {
      if (!b) return;
      if (Array.isArray(b)) return b.forEach(coletar);
      if (typeof b.id === 'string' && b.id.startsWith('row-') && b.data) linhas.push(b);
      coletar(b.bricks); if (b.data) coletar(b.data.bricks);
    };
    for (const ev of (j && j.response) || []) coletar(ev && ev.data && ev.data.bricks);
    return linhas;
  }
  async function lerPorApi(aba, offset) {
    try {
      const csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content;
      if (!csrf) return null;
      const r = await fetch(URL_API, { method: 'POST', credentials: 'include', cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify(pedidoDaLista(aba, offset)) });
      if (!r.ok) return null;
      const j = await r.json();
      if (!j || !Array.isArray(j.response)) return null;
      return linhasDoJson(j).map(cartaoDoJson);
    } catch (_) { return null; }
  }
  // decide se precisa da leitura completa (pura, testada): nota para emitir ou etiqueta que a última leitura
  // completa ainda não tratou
  function precisaRecarregar(lista, tratadas, travas, agora) {
    const d = decidir(lista, [], travas, agora);
    const novas = lista.filter((c) => c.situacao === 'imprimir' && !tratadas.includes(c.venda));
    return { recarregar: d.emitir.length > 0 || novas.length > 0, emitir: d.emitir.length, novas: novas.length, fiscais: d.fiscais };
  }
  // número da aba (o ML escreve "9" antes de "Próximos dias"); sem número = 0
  function contagemAba(aba) {
    const inp = document.querySelector(`input[id$="-segment-input-${aba}"]`);
    const rot = inp && (inp.closest('label') || (inp.id && document.querySelector(`label[for="${inp.id}"]`)) || inp.parentElement);
    if (!rot) return null;
    const n = (texto(rot).match(/^\s*(\d+)/) || [])[1];
    return n ? Number(n) : 0;
  }
  const abaAtual = () => (location.search.match(/filters=(TAB_[A-Z_]+)/) || [])[1] || 'TAB_TODAY';

  // ---------- decisão (pura, testada) ----------
  function decidir(lista, impressos, travas, agora) {
    const imp = new Set(impressos.map(String));
    const imprimir = lista.filter((c) => c.situacao === 'imprimir' && c.envio && !imp.has(c.envio)).slice(0, MAX_IMPRIMIR);
    const emitir = lista.filter((c) => {
      if (c.situacao !== 'emitir' || !/^https:\/\/[a-z]+\.mercadolivre\.com\.br\//.test(c.urlEmitir)) return false;
      const tr = travas[c.venda];
      return !tr || (tr.n < MAX_TENTATIVAS_NFE && agora - tr.quando > TRAVA_NFE);
    });
    // sem o link do botão (o ML mudou a tela) também vira aviso, para não ficar parada sem ninguém saber
    const parados = lista.filter((c) => c.situacao === 'emitir' && ((travas[c.venda] || {}).n >= MAX_TENTATIVAS_NFE || !/^https:\/\/[a-z]+\.mercadolivre\.com\.br\//.test(c.urlEmitir)));
    const fiscais = lista.filter((c) => c.situacao === 'fiscal').map((c) => ({
      pedido: c.venda, motivo: 'Anúncio sem dados fiscais: adicione NCM e origem para emitir a NF-e', quando: agora,
      produtos: [{ id: 'ml-' + c.venda, nome: c.titulo || `Venda ${c.venda}`, url: c.urlFiscal }],
    }));
    const abertos = lista.filter((c) => c.situacao !== 'cancelada' && c.situacao !== 'devolucao').flatMap((c) => c.ids);
    return { imprimir, emitir, parados, fiscais, abertos };
  }

  // ---------- quadrinho ----------
  // 04/12/2026: as mensagens vão para o monitor de status (painel-ml.js), igual ao do TikTok, em todas
  // as abas do ML. Antes era um aviso que sumia em 6 s.
  function mostrar(msg, ruim = false) {
    if (globalThis.__TESTE__) return;
    try {
      chrome.storage.local.get('mlLog').then((r) => {
        const log = [{ quando: Date.now(), msg: String(msg).slice(0, 240), ruim: !!ruim }, ...((r && r.mlLog) || [])].slice(0, 30);
        chrome.storage.local.set({ mlLog: log });
      });
    } catch (_) { /* extensão recarregada */ }
  }
  const pendencia = (txt) => pedir({ tipo: 'pendencia', fonte: 'Mercado Livre', texto: txt || null });

  // ---------- página da nota: clica Emitir NF-e uma vez ----------
  async function naNota() {
    const em = ler('-emitindo', null);
    if (!em || Date.now() - em.quando > 5 * 60 * 1000) return; // não fomos nós que abrimos esta página
    const voltar = () => { gravar('-emitindo', null); irPara(urlAba(em.aba || 'TAB_TODAY')); };
    if (!em.clicado) {
      let bt = null;
      for (let i = 0; i < 40 && !bt; i++) { bt = [...document.querySelectorAll('main button')].reverse().find((b) => EMITIR.test(texto(b)) && !b.disabled); if (!bt) await esperar(500); }
      if (!bt) { mostrar(`venda ${em.venda}: a página da nota não abriu o botão Emitir NF-e`, true); await pendencia(`Venda ${em.venda}: não consegui emitir a NF-e (página mudou ou pediu dado). Emita à mão.`); await esperar(3000); return voltar(); }
      gravar('-emitindo', { ...em, clicado: Date.now() });
      mostrar(`emitindo a NF-e da venda ${em.venda}…`);
      bt.click();
    }
    // espera o ML confirmar (sai da revisão) ou mostrar erro; até 60 s
    for (let i = 0; i < 60; i++) {
      await esperar(1000);
      if (!/\/review/.test(location.pathname)) break;
      const t = texto(document.querySelector('main') || document.body);
      if (/n[ãa]o foi poss[íi]vel|ocorreu um erro|tente novamente/i.test(t)) { await pendencia(`Venda ${em.venda}: o Mercado Livre recusou a NF-e. Confira a venda.`); break; }
    }
    voltar();
  }

  // ---------- rodada na lista ----------
  async function naLista() {
    const { mlAuto } = await chrome.storage.local.get('mlAuto');
    if (!mlAuto || !mlAuto.dono) return etapa('desligada no app');
    const aba = abaAtual();
    etapa(`lendo ${aba}`);
    // espera a lista carregar (cartões estáveis e o número da aba)
    let lista = [], n = null;
    for (let i = 0; i < 30; i++) {
      await esperar(1000);
      n = contagemAba(aba);
      const agora = cartoes();
      if (n !== null && agora.length === lista.length && (agora.length === Math.min(n, 50))) { lista = agora; break; }
      lista = agora;
    }
    const sinal = () => chrome.storage.local.set({ mlSinal: Date.now() });
    await sinal();
    const completo = n !== null && n <= 50 && lista.length === n;
    etapa(`li ${lista.length} de ${n === null ? '?' : n}`);
    if (!completo) {
      mostrar(n === null ? 'não reconheci a tela de vendas (login ou página mudou)' : `li ${lista.length} de ${n} vendas; não vou agir às cegas`, true);
      await chrome.storage.local.set({ mlConferencia: { res: 'sem-ml', quando: Date.now() } });
      await esperar(INTERVALO);
      irPara(urlAba(ABAS[0]));
      return;
    }
    const r = await pedir({ tipo: 'mlImpressos' });
    const travas = lerL('-travas', {});
    const d = decidir(lista, (r && r.envios) || [], travas, Date.now());
    let feitas = 0;
    if (r && r.ok) {
      for (const c of d.imprimir) {
        // a lista pode ter sido redesenhada depois da etiqueta anterior: acha o cartão de novo pelo envio
        const row = [...document.querySelectorAll('.sc-row')].find((x) => texto(x).includes(c.envio));
        const btImp = row && lerCartao(row).botaoImprimir;
        if (!btImp) continue;
        btImp.click();
        let janela = null;
        for (let i = 0; i < 20 && !janela; i++) { await esperar(500); janela = [...document.querySelectorAll('.browser_print_container, .andes-modal')].find((m) => /Imprimir/i.test(texto(m)) && m.getClientRects().length); }
        if (!janela || !/ponte local/i.test(texto(janela))) {
          mostrar('a impressora "Termica 10x15 (ponte local)" não apareceu na janela do Mercado Livre', true);
          await pendencia('Mercado Livre não mostra a impressora da ponte. Confira Preferências de venda > impressão (Impressora térmica, ZPL, imprimir pelo navegador).');
          const fechar = janela && janela.querySelector('button[aria-label="Fechar"]'); if (fechar) fechar.click();
          break;
        }
        const bt = [...janela.querySelectorAll('button')].find((b) => texto(b) === 'Imprimir');
        if (bt) { bt.click(); feitas++; }
        await esperar(4000);
      }
    }
    // pendências de dado fiscal e notas que não saíram
    await chrome.storage.local.set({ mlFiscais: d.fiscais, mlConferencia: { res: r && r.ok ? 'ok' : 'sem-ponte', quando: Date.now() } });
    if (d.parados.length) await pendencia(`${d.parados.length} venda(s) sem NF-e emitida sozinha (${MAX_TENTATIVAS_NFE} tentativas ou botão não reconhecido); emita à mão: ${d.parados.map((c) => c.venda).join(', ')}`);
    else await pendencia(null);
    // comprador e apelido de cada envio: a busca da Fila acha a etiqueta por eles
    // (os produtos vêm pela API da mesma aba: o cartão desenhado não traz SKU nem quantidade)
    mandarEnvios((await lerPorApi(aba)) || lista);
    // pedidos em aberto desta aba; com as duas abas lidas há pouco, a ponte solta da separação o que saiu
    const leituras = ler('-abertos', {});
    leituras[aba] = { pedidos: d.abertos, quando: Date.now() };
    gravar('-abertos', leituras);
    if (ABAS.every((a) => leituras[a] && Date.now() - leituras[a].quando < 5 * 60 * 1000)) {
      const pedidos = [...new Set(ABAS.flatMap((a) => leituras[a].pedidos))];
      await pedir({ tipo: 'abertos', loja: 'mercadoLivre', pedidos, completo: true });
    }
    mostrar(`${lista.length} venda(s) em ${aba === 'TAB_TODAY' ? 'Envios de hoje' : 'Próximos dias'}${feitas ? `, ${feitas} etiqueta(s) impressa(s)` : ''}${d.fiscais.length ? `, ${d.fiscais.length} sem dados fiscais` : ''}`);
    // uma NF-e por vez: abre a revisão nesta aba; volta para a lista depois
    const c = d.emitir[0];
    if (c) {
      travas[c.venda] = { n: ((travas[c.venda] || {}).n || 0) + 1, quando: Date.now() };
      gravarL('-travas', travas);
      gravar('-emitindo', { venda: c.venda, aba, quando: Date.now() });
      irPara(c.urlEmitir);
      return;
    }
    // etiquetas desta aba já tratadas nesta leitura (impressas agora ou antes): a conferência leve não volta por elas
    const tratadas = ler('-tratadas', {});
    tratadas[aba] = lista.filter((c) => c.situacao === 'imprimir').map((c) => c.venda);
    gravar('-tratadas', tratadas);
    await sinal();
    if (aba === ABAS[0]) {
      // a outra aba vem pela API; só recarrega para ela se houver o que imprimir ou emitir lá
      const outra = await lerPorApi(ABAS[1]);
      if (!outra || precisaRecarregar(outra, tratadas[ABAS[1]] || [], travas, Date.now()).recarregar) { await esperar(3000); return irPara(urlAba(ABAS[1])); }
      tratadas[ABAS[1]] = outra.filter((c) => c.situacao === 'imprimir').map((c) => c.venda);
      gravar('-tratadas', tratadas);
      const leit = ler('-abertos', {});
      leit[ABAS[1]] = { pedidos: decidir(outra, [], travas, Date.now()).abertos, quando: Date.now() };
      gravar('-abertos', leit);
      await pedir({ tipo: 'abertos', loja: 'mercadoLivre', pedidos: [...new Set(ABAS.flatMap((x) => (leit[x] || {}).pedidos || []))], completo: true });
      mandarEnvios(outra);
    }
    await colherOutrasAbas();
    return vigiarLeve();
  }

  // comprador, apelido e produtos de cada envio vão para a ponte (busca da Fila e Separação)
  const doEnvio = (c) => ({ envio: c.envio, venda: c.venda, comprador: c.comprador, nick: c.nick, produtos: c.produtos || [] });
  function mandarEnvios(lista) {
    const envios = lista.filter((c) => c.envio && (c.comprador || c.nick || (c.produtos || []).length)).map(doEnvio);
    if (envios.length) pedir({ tipo: 'compradores', compradores: envios });
  }
  // 16/12/2026: etiqueta já impressa sai de "Hoje" e "Próximos dias". A cada 10 minutos lê também até 4 páginas de
  // "Em trânsito" e de "Finalizadas" só para colher os produtos; essas abas não decidem nada de impressão.
  const ABAS_PRODUTOS = ['TAB_IN_THE_WAY', 'TAB_FINISHED'];
  const PAGINAS_PRODUTOS = 4;
  async function colherOutrasAbas() {
    if (Date.now() - (ler('-colheu', 0) || 0) < LEITURA_CHEIA) return;
    gravar('-colheu', Date.now());
    // 16/12/2026: até 4 páginas (200 vendas) de cada aba, também Hoje e Próximos dias além da 1ª página;
    // para na página incompleta. Só colhe produtos: nada disso decide o que imprimir
    for (const aba of [...ABAS, ...ABAS_PRODUTOS]) {
      for (let pg = ABAS.includes(aba) ? 1 : 0; pg < PAGINAS_PRODUTOS; pg++) {
        const lista = await lerPorApi(aba, pg * 50);
        if (!lista) break;
        mandarEnvios(lista);
        if (lista.length < 50) break;
      }
    }
  }

  // ---------- conferência leve: sem recarregar a página ----------
  // lê as duas abas pela API; sem nada a fazer, já manda à ponte os pedidos em aberto, os compradores e as
  // pendências fiscais. Recarrega só para imprimir, emitir NF-e, a cada 10 min ou se a API falhar.
  async function conferirPelaApi(travas, tratadas) {
    const listas = {};
    for (const aba of ABAS) {
      etapa(`conferindo ${aba} pela API`);
      const lista = await lerPorApi(aba);
      if (!lista) return { falhou: aba };
      const p = precisaRecarregar(lista, tratadas[aba] || [], travas, Date.now());
      if (p.recarregar) return { recarregar: aba, p };
      listas[aba] = lista;
    }
    const todas = ABAS.flatMap((a) => listas[a]);
    const d = decidir(todas, [], travas, Date.now());
    const leituras = ler('-abertos', {});
    for (const a of ABAS) leituras[a] = { pedidos: decidir(listas[a], [], travas, Date.now()).abertos, quando: Date.now() };
    gravar('-abertos', leituras);
    await pedir({ tipo: 'abertos', loja: 'mercadoLivre', pedidos: [...new Set(d.abertos)], completo: true });
    mandarEnvios(todas);
    await colherOutrasAbas();
    await chrome.storage.local.set({ mlSinal: Date.now(), mlFiscais: d.fiscais, mlConferencia: { res: 'ok', quando: Date.now() } });
    return { emDia: true, n: todas.length };
  }
  async function vigiarLeve() {
    const inicio = Date.now();
    for (;;) {
      await esperar(INTERVALO);
      if (parado) return;
      const { mlAuto } = await chrome.storage.local.get('mlAuto');
      if (!mlAuto || !mlAuto.dono) return etapa('desligada no app');
      if (Date.now() - inicio >= LEITURA_CHEIA) return irPara(urlAba(ABAS[0]));
      const r = await conferirPelaApi(lerL('-travas', {}), ler('-tratadas', {}));
      if (r.falhou) return irPara(urlAba(ABAS[0])); // API mudou ou caiu: a leitura completa decide
      if (r.recarregar) {
        mostrar(`${r.p.emitir ? `${r.p.emitir} NF-e para emitir` : `${r.p.novas} etiqueta(s) nova(s)`} em ${r.recarregar === 'TAB_TODAY' ? 'Envios de hoje' : 'Próximos dias'}`);
        return irPara(urlAba(r.recarregar));
      }
      etapa(`em dia pela API (${r.n} vendas), sem recarregar`);
    }
  }

  async function iniciar() {
    etapa('carregou');
    const r = await pedir({ tipo: 'souAuto', loja: 'mercadoLivre' });
    if (!r || !r.sou) return etapa(r ? 'não é a aba da automação' : 'sem resposta da extensão');
    if (NA_NOTA) return naNota();
    if (NA_LISTA) return naLista();
  }
  if (globalThis.__TESTE__) globalThis.__teste = { situacao, lerCartao, decidir, cartaoDoJson, produtosDoJson, linhasDoJson, pedidoDaLista, precisaRecarregar, contagemAba, urlAba, MAX_TENTATIVAS_NFE, TRAVA_NFE };
  else iniciar().catch((e) => { etapa(`erro: ${e.message}`); mostrar(`parou: ${e.message}`, true); pendencia(`a automação parou: ${e.message}`); });
})();
