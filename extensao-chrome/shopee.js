// Shopee: impressão automática pela extensão (16/12/2026), como o Mercado Livre e o TikTok. Roda só na aba
// própria da automação (grupo "Automação", aberta pelo background) e na conta logada nela.
//
// A cada 3 minutos, pelas mesmas chamadas internas que a página "Meus Pedidos" usa (sem clicar na tela):
//   1. lista os pedidos da aba "A Enviar" (search_order_list_index + get_order_list_card_list);
//   2. pergunta à Shopee quais pacotes já podem imprimir a etiqueta (can_print_waybill);
//   3. pacote que pode imprimir e ainda não foi para a térmica (lista da ponte): pede o documento
//      "Térmica ZPL" (create_sd_jobs, ZIP com etiqueta ZPL), espera ficar pronto (get_sd_job),
//      baixa pelo link (download_sd_job_filelink) e manda o ZIP para a ponte imprimir;
//   4. a ponte fora, pausada ou sem impressora: o ZIP cai em Downloads (a vigia imprime depois).
// NF-e (17/12/2026, a pedido do usuário): pedido com o botão "Emitir NF-e" tem a nota emitida pela mesma
// chamada que o botão usa (issue_nfe_invoice). Antes pergunta à Shopee se pode (batch_can_issue_nfe_invoice):
// produto com cadastro fiscal incompleto ou pré-venda não emite e vira aviso para a pessoa. Na rodada
// seguinte, com a nota autorizada, a etiqueta sai sozinha.
// Envio (17/12/2026, a pedido do usuário): pacote com a nota já emitida e sem rastreio é organizado para
// postagem na agência, pela mesma chamada do botão "Organizar Envio" (get_drop_off + init_order, modo
// "dropoff"). Canal só de coleta não é organizado: vira aviso para a pessoa escolher o horário.
// Recusa (22/12/2026): a Shopee respondeu 403 e a extensão insistiu por quase uma hora, com o site quase sem
// abrir para a pessoa. Agora, recusada (403, 418 ou 429), para tudo na hora, avisa e espera 15, 30 e depois
// 60 min antes de tentar de novo. Desligar e ligar em Configurações tenta já.
(() => {
  'use strict';
  if (!globalThis.__TESTE__ && !/^\/portal\/sale\/order/.test(location.pathname)) return;
  if (window.top !== window) return;

  const INTERVALO = 3 * 60 * 1000;
  const RECUSAS = [403, 418, 429];
  const ESPERAS_RECUSA = [15, 30, 60]; // minutos, na ordem das recusas seguidas
  const MAX_IMPRIMIR = 10;
  const TRAVA = 15 * 60 * 1000;      // pacote pedido: não pede de novo por 15 min (a ponte também guarda)
  const RECARREGAR = 30;              // rodadas até recarregar a página (sessão da Shopee fresca)
  const CH = 'etiqueta-termica-sp';
  const ARQUIVO = { file_type: 'ZIP', file_name: 'Etiqueta de Envio (ZPL) + Declaração', file_contents: [9, 10] };
  const MAX_NFE = 10;                 // notas pedidas por rodada
  const TRAVA_NFE = 10 * 60 * 1000;   // nota pedida: espera a Shopee autorizar antes de pedir de novo
  const BOTAO_EMITIR = 3;             // tipo do botão "Emitir NF-e" (mapeado no código da página)
  const TRAVA_ENVIO = 10 * 60 * 1000; // envio pedido: não pede de novo por 10 min

  const pedir = (msg) => new Promise((ok) => { try { chrome.runtime.sendMessage(msg, (r) => { void (chrome.runtime && chrome.runtime.lastError); ok(r); }); } catch (_) { ok(undefined); } });
  const esperar = async (ms) => { if ((await pedir({ tipo: 'dormir', ms })) === true) return; await new Promise((ok) => setTimeout(ok, ms)); };
  const ler = (k, d) => { try { return JSON.parse(sessionStorage.getItem(CH + k) || 'null') ?? d; } catch (_) { return d; } };
  const gravar = (k, v) => { try { sessionStorage.setItem(CH + k, JSON.stringify(v)); } catch (_) { /* nada */ } };
  let parado = false;
  try { chrome.runtime.onMessage.addListener((m) => { if (m && m.tipo === 'naoSouAuto') { parado = true; etapa('parou: a aba virou da pessoa'); } }); } catch (_) { /* fora da extensão */ }

  // etapa e últimas mensagens, para o ícone flutuante (painel-shopee.js)
  const etapa = (t) => { try { document.documentElement.setAttribute('data-etiqueta-sp', `${new Date().toTimeString().slice(0, 8)} ${t}`); chrome.storage.local.set({ spEtapa: { t, quando: Date.now() }, spSinal: Date.now() }); } catch (_) { /* nada */ } };
  async function registrar(msg, ruim = false) {
    try {
      const { spLog } = await chrome.storage.local.get('spLog');
      await chrome.storage.local.set({ spLog: [{ quando: Date.now(), msg, ruim }, ...(spLog || [])].slice(0, 30) });
    } catch (_) { /* nada */ }
  }

  // ---------- recusa da Shopee ----------
  let recusada = 0; // código da recusa nesta rodada; com ele, nenhuma outra chamada sai
  const proximaEspera = (n) => ESPERAS_RECUSA[Math.min(Math.max(n, 1), ESPERAS_RECUSA.length) - 1] * 60 * 1000;
  // quanto falta esperar; ligar de novo em Configurações depois da recusa libera na hora
  function faltaEsperar(rec, spAuto, agora) {
    if (!rec || !rec.ate || (spAuto && Number(spAuto.quando) > rec.quando)) return 0;
    return Math.max(0, rec.ate - agora);
  }
  const hhmm = (t) => new Date(t).toTimeString().slice(0, 5);
  async function anotarRecusa(codigo) {
    const { spRecusa } = await chrome.storage.local.get('spRecusa');
    const n = ((spRecusa && spRecusa.n) || 0) + 1, quando = Date.now(), ate = quando + proximaEspera(n);
    await chrome.storage.local.set({ spRecusa: { n, quando, ate, codigo } });
    await registrar(`a Shopee recusou a leitura (${codigo}); parei e tento às ${hhmm(ate)}`, true);
    pedir({ tipo: 'pendencia', fonte: 'shopee', texto: `Shopee: recusou a leitura automática (${codigo}). Tento de novo às ${hhmm(ate)}; até lá, emita a NF-e e imprima pela própria Shopee.` });
  }

  // ---------- chamadas internas da Central do Vendedor ----------
  async function api(metodo, caminho, corpo) {
    if (recusada) throw new Error(`Shopee recusou a leitura (${recusada})`);
    const r = await fetch(caminho, { method: metodo, credentials: 'include', headers: corpo ? { 'content-type': 'application/json' } : {}, body: corpo ? JSON.stringify(corpo) : undefined });
    if (RECUSAS.includes(r.status)) recusada = r.status;
    if (!r.ok) throw new Error(`Shopee respondeu ${r.status} em ${caminho.split('?')[0]}`);
    const j = await r.json();
    if (j && j.code && j.code !== 0) throw new Error(`Shopee: ${j.user_message || j.message || 'código ' + j.code} (${caminho.split('?')[0]})`);
    return j.data || {};
  }

  // pedidos da aba "A Enviar" (todas as situações, até 120)
  async function pedidosAEnviar() {
    const vistos = new Map();
    for (const st of [undefined, 1, 2]) {
      for (let pag = 1; pag <= 3; pag++) {
        const filtro = { fulfillment_type: 0, is_drop_off: 0, action_filter: 0, fulfillment_source: 0, invoice_status: 0, ...(st === undefined ? {} : { order_to_ship_status: st }) };
        const d = await api('POST', '/api/v3/order/search_order_list_index', { order_list_tab: 300, entity_type: 1, pagination: { from_page_number: 1, page_number: pag, page_size: 40 }, filter: filtro, sort: { sort_type: 1, ascending: true } });
        const lista = d.index_list || [];
        for (const i of lista) vistos.set(String(i.order_id), i);
        if (lista.length < 40) break;
      }
    }
    const indices = [...vistos.values()];
    const cartoes = [];
    for (let i = 0; i < indices.length; i += 5) {
      const d = await api('POST', '/api/v3/order/get_order_list_card_list', { order_list_tab: 300, need_count_down_desc: false, order_param_list: indices.slice(i, i + 5) });
      cartoes.push(...(d.card_list || []));
    }
    return { indices, cartoes };
  }

  // um pacote por linha: pedido, número do pacote, canal de envio, situação
  function pacotesDe(cartoes) {
    const out = [];
    for (const c of cartoes) {
      const o = c.order_card || c.package_level_order_card;
      if (!o) continue;
      const pedido = String((o.order_ext_info || {}).order_id || '');
      const sn = ((o.card_header || {}).order_sn) || '';
      const status = ((o.status_info || {}).status) || '';
      for (const p of o.package_ext_info_list || []) {
        out.push({ pedido, sn, status, pacote: String(p.package_number || ''), grupo: Number(p.group_shipment_id) || 0, canal: Number(p.fulfilment_channel_id || p.shipping_method) || 0, rastreio: !!p.has_tracking, soColeta: !!p.is_pickup_only });
      }
    }
    return out.filter((p) => p.pacote && !/cancel/i.test(p.status));
  }

  // só vale a etiqueta de envio (waybill): a lista de separação (pick list) sai mesmo sem o envio organizado
  function liberado(item) {
    const flags = Object.entries(item || {}).filter(([k, v]) => /waybill/i.test(k) && typeof v === 'boolean');
    return flags.length ? flags.some(([, v]) => v) : !item.fail_reason && !item.error;
  }

  // quais pacotes a Shopee deixa imprimir agora
  async function podeImprimir(pacotes, loja) {
    if (!pacotes.length) return new Set();
    const pode = new Set();
    for (let i = 0; i < pacotes.length; i += 5) {
      const parte = pacotes.slice(i, i + 5);
      const grupos = parte.map((p) => ({ primary_package_number: p.pacote, group_shipment_id: p.grupo, package_list: [{ order_id: Number(p.pedido), package_number: p.pacote }] }));
      let lista = [];
      try { lista = (await api('POST', '/api/v3/logistics/can_print_waybill', { group_list: grupos, region_id: loja.regiao, shop_id: loja.id, page_type: 1 })).list || []; }
      catch (e) { await registrar(`não li se pode imprimir: ${e.message}`, true); }
      for (const item of lista) {
        const num = String(item.primary_package_number || item.package_number || '');
        if (num && liberado(item)) pode.add(num);
      }
      // resposta sem lista: vale o rastreio já gerado (envio organizado)
      if (!lista.length) for (const p of parte) if (p.rastreio) pode.add(p.pacote);
    }
    return pode;
  }

  // ---------- NF-e ----------
  // separa, pela resposta do batch_can_issue_nfe_invoice, o que emite do que precisa da pessoa
  function triagemNfe(lista) {
    const r = { emitir: [], cadastro: [], preVenda: [], recusado: [] };
    for (const x of lista || []) {
      const id = String(x.order_id || '');
      if (!id) continue;
      if ((x.incomplete_tax_info_item_id_list || []).length) r.cadastro.push(id);
      else if (x.pre_order_ship_by_date_alert) r.preVenda.push(id);
      else if (x.can_issue_nfe_invoice) r.emitir.push(id);
      else r.recusado.push(id);
    }
    return r;
  }
  const fim = (id) => `…${String(id).slice(-6)}`;

  // pedidos a enviar: emite a NF-e dos que estão com "Emitir NF-e". Devolve avisos para a pessoa.
  async function cuidarNfe(pedidos) {
    const out = { pedidas: 0, avisos: [], semNota: new Set() };
    const travas = ler('nfe', {});
    const agora = Date.now();
    for (const k of Object.keys(travas)) if (agora - travas[k] > TRAVA_NFE) delete travas[k];
    for (const id of Object.keys(travas)) out.semNota.add(id); // nota pedida há pouco: ainda autorizando
    const ids = pedidos.filter((id) => id && !travas[id]);
    if (!ids.length) return out;
    const semNota = [];
    for (let i = 0; i < ids.length; i += 20) {
      const d = await api('POST', '/api/v4/invoice/seller/batch_get_nfe_invoice_button_type', { order_id_list: ids.slice(i, i + 20).map(Number) });
      for (const b of d.list || []) if (Number(b.btn_type) === BOTAO_EMITIR) semNota.push(String(b.order_id));
    }
    for (const id of semNota) out.semNota.add(id);
    if (!semNota.length) return out;
    const lista = [];
    for (let i = 0; i < semNota.length; i += 20) {
      lista.push(...((await api('POST', '/api/v3/shipment/batch_can_issue_nfe_invoice', { order_id_list: semNota.slice(i, i + 20).map(Number) })).nfe_invoice_list || []));
    }
    const t = triagemNfe(lista);
    for (const id of t.cadastro) out.avisos.push(`pedido ${fim(id)} sem NF-e: falta dado fiscal do produto no cadastro da Shopee`);
    for (const id of t.preVenda) out.avisos.push(`pedido ${fim(id)} é pré-venda: emita a NF-e na Shopee quando for enviar`);
    for (const id of t.recusado) out.avisos.push(`pedido ${fim(id)}: a Shopee não deixou emitir a NF-e agora`);
    for (const id of t.emitir.slice(0, MAX_NFE)) {
      if (parado) break;
      travas[id] = Date.now();
      gravar('nfe', travas);
      etapa(`emitindo a NF-e do pedido ${fim(id)}`);
      try {
        const d = await api('POST', '/api/v3/shipment/issue_nfe_invoice', { invoice_type: 1, order_id: Number(id) });
        if (d.error_reason) { out.avisos.push(`pedido ${fim(id)}: NF-e recusada (${String(d.error_reason).slice(0, 120)})`); await registrar(`NF-e recusada no pedido ${fim(id)}: ${d.error_reason}`, true); continue; }
        out.pedidas++;
        await registrar(`NF-e pedida: pedido ${fim(id)}`);
      } catch (e) {
        delete travas[id]; gravar('nfe', travas); // falha de rede: tenta na próxima rodada
        await registrar(`NF-e do pedido ${fim(id)} não foi pedida: ${e.message}`, true);
      }
    }
    return out;
  }

  // ---------- organizar envio ----------
  // quem organiza: sem rastreio, nota já emitida (semNota = pedidos com "Emitir NF-e" ou nota autorizando) e sem trava
  function aOrganizar(pacotes, semNota, travas) {
    return pacotes.filter((p) => !p.rastreio && !semNota.has(p.pedido) && !travas[p.pacote]);
  }

  async function organizarEnvios(pacotes, semNota) {
    const out = { feitos: 0, avisos: [] };
    const travas = ler('envio', {});
    const agora = Date.now();
    for (const k of Object.keys(travas)) if (agora - travas[k] > TRAVA_ENVIO) delete travas[k];
    for (const p of aOrganizar(pacotes, semNota, travas).slice(0, MAX_IMPRIMIR)) {
      if (parado) break;
      travas[p.pacote] = Date.now();
      gravar('envio', travas);
      if (p.soColeta) { out.avisos.push(`pedido ${fim(p.pedido)} é de coleta: organize o envio na Shopee escolhendo o horário`); continue; }
      etapa(`organizando o envio do pedido ${fim(p.pedido)}`);
      try {
        const q = `order_id=${encodeURIComponent(p.pedido)}&package_number=${encodeURIComponent(p.pacote)}`;
        const info = await api('GET', `/api/v3/shipment/get_drop_off?${q}`);
        if (info.consignment_no) continue; // já organizado por outra tela: a etiqueta sai na impressão
        await api('POST', '/api/v3/shipment/init_order', { order_id: Number(p.pedido), package_number: p.pacote, shipping_mode: 'dropoff', branch_id: Number(info.branch_id) || 0 });
        out.feitos++;
        await registrar(`envio organizado: pedido ${fim(p.pedido)}`);
      } catch (e) {
        out.avisos.push(`pedido ${fim(p.pedido)}: a Shopee não organizou o envio (${e.message.slice(0, 120)})`);
        await registrar(`envio do pedido ${fim(p.pedido)} não organizado: ${e.message}`, true);
      }
    }
    return out;
  }

  // documento "Térmica ZPL" dos pacotes (mesmo canal), já baixado como ZIP
  async function gerarZip(pacotes, loja) {
    const d = await api('POST', '/api/v3/logistics/create_sd_jobs', {
      group_list: pacotes.map((p) => ({ primary_package_number: p.pacote, group_shipment_id: p.grupo, package_list: [{ order_id: Number(p.pedido), package_number: p.pacote }] })),
      channel_id: pacotes[0].canal, generate_file_details: [ARQUIVO], record_generate_schema: false, region_id: loja.regiao, shop_id: loja.id,
    });
    const job = (d.list || [])[0];
    if (!job || !job.job_id) throw new Error('a Shopee não abriu o pedido de documento');
    const q = `job_id=${encodeURIComponent(job.job_id)}`;
    const limite = Date.now() + 90 * 1000; // até 90 s para o documento ficar pronto
    let espera = 1500;
    while (Date.now() < limite) {
      await esperar(espera); espera = Math.min(espera + 1000, 6000);
      try { await api('GET', `/api/v3/logistics/get_sd_job?${q}&is_first_time=${job.is_first_time ? 1 : 0}`); } catch (_) { /* ainda gerando */ }
      let link = '';
      try { const l = await api('GET', `/api/v3/logistics/download_sd_job_filelink?${q}`); link = acharLink(l); } catch (_) { link = ''; }
      if (!link) continue;
      const r = await fetch(link);
      if (!r.ok) throw new Error(`o arquivo da Shopee não baixou (${r.status})`);
      return await r.blob();
    }
    throw new Error('o documento da Shopee não ficou pronto em 90 s');
  }
  const acharLink = (v) => { if (typeof v === 'string') return /^https?:\/\//.test(v) ? v : ''; if (v && typeof v === 'object') for (const k of Object.keys(v)) { const x = acharLink(v[k]); if (x) return x; } return ''; };
  const base64 = (blob) => new Promise((ok, erro) => { const f = new FileReader(); f.onload = () => ok(String(f.result).split(',')[1] || ''); f.onerror = () => erro(new Error('não li o arquivo')); f.readAsDataURL(blob); });
  function baixar(blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Shopee_Termica_ZPL_${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.zip`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  // ---------- rodada ----------
  async function rodada() {
    const { spAuto, pausaCanais, spRecusa } = await chrome.storage.local.get(['spAuto', 'pausaCanais', 'spRecusa']);
    if (!(spAuto && spAuto.dono)) { etapa('desligada em Configurações'); return; }
    if (pausaCanais && pausaCanais.shopee) { etapa('pausada: nada roda até retomar'); return; }
    const falta = faltaEsperar(spRecusa, spAuto, Date.now());
    if (falta) { etapa(`esperando: a Shopee recusou a leitura; tento às ${hhmm(Date.now() + falta)}`); return; }
    etapa('lendo os pedidos a enviar');
    const { indices, cartoes } = await pedidosAEnviar();
    if (spRecusa) { await chrome.storage.local.remove('spRecusa'); pedir({ tipo: 'pendencia', fonte: 'shopee', texto: null }); }
    const loja = { id: Number((indices[0] || {}).shop_id) || 0, regiao: String((indices[0] || {}).region_id || 'BR').toUpperCase() };
    const pacotes = pacotesDe(cartoes);
    if (!pacotes.length) { etapa('nenhum pedido a enviar'); return; }
    const impressos = new Set(((await pedir({ tipo: 'spImpressos' })) || {}).pacotes || []);
    const travas = ler('travas', {});
    const agora = Date.now();
    for (const k of Object.keys(travas)) if (agora - travas[k] > TRAVA) delete travas[k];
    let nfe = { pedidas: 0, avisos: [], semNota: new Set() };
    // todos os pedidos a enviar, inclusive os de etiqueta já impressa: a Shopee pode liberar a etiqueta antes da nota
    try { nfe = await cuidarNfe([...new Set(pacotes.map((p) => p.pedido))]); } catch (e) { await registrar(`não consegui ver as NF-e: ${e.message}`, true); }
    let envio = { feitos: 0, avisos: [] };
    try { envio = await organizarEnvios(pacotes, nfe.semNota); } catch (e) { await registrar(`não consegui organizar os envios: ${e.message}`, true); }
    const novos = pacotes.filter((p) => !impressos.has(p.pacote) && !travas[p.pacote]);
    const pode = await podeImprimir(novos, loja);
    const fila = novos.filter((p) => pode.has(p.pacote)).slice(0, MAX_IMPRIMIR);
    const esperando = novos.length - novos.filter((p) => pode.has(p.pacote)).length;
    const todos = [...nfe.avisos, ...envio.avisos];
    const avisoNfe = todos.length ? `Shopee: ${todos.join('; ')}.` : null;
    const aviso = () => [ler('erroEtiqueta', null), avisoNfe].filter(Boolean).join(' ') || null;
    const notas = (nfe.pedidas ? `; ${nfe.pedidas} NF-e pedida(s), a etiqueta sai quando a Shopee autorizar` : '') + (envio.feitos ? `; ${envio.feitos} envio(s) organizado(s)` : '');
    if (!fila.length) { etapa(`${pacotes.length} pacote(s) a enviar; nenhum novo para imprimir${esperando ? ` (${esperando} esperando NF-e ou envio organizado na Shopee)` : ''}${notas}`); gravar('travas', travas); pedir({ tipo: 'pendencia', fonte: 'shopee', texto: aviso() }); return; }
    let falhou = false;
    // um documento por canal de envio
    const porCanal = new Map();
    for (const p of fila) { if (!porCanal.has(p.canal)) porCanal.set(p.canal, []); porCanal.get(p.canal).push(p); }
    for (const grupo of porCanal.values()) {
      if (parado) return;
      for (const p of grupo) travas[p.pacote] = agora;
      gravar('travas', travas);
      etapa(`gerando a etiqueta de ${grupo.length} pacote(s)`);
      try {
        const zip = await gerarZip(grupo, loja);
        const r = await pedir({ tipo: 'spArquivo', base64: await base64(zip), pacotes: grupo.map((p) => p.pacote) });
        if (r && r.ok) await registrar(`${grupo.length} etiqueta(s) mandada(s) para a térmica`);
        else if (r && r.baixar) { baixar(zip); await registrar(`${grupo.length} etiqueta(s) em Downloads: ${r.erro}`); }
        else { baixar(zip); await registrar(`ponte não recebeu (${(r && r.erro) || 'sem resposta'}); arquivo em Downloads`, true); }
      } catch (e) {
        await registrar(e.message, true);
        falhou = true;
        gravar('erroEtiqueta', `Shopee: a etiqueta não saiu (${e.message}). Gere pelo "Imprimir" da própria Shopee.`);
        pedir({ tipo: 'pendencia', fonte: 'shopee', texto: aviso() });
      }
    }
    etapa(`${fila.length} pacote(s) enviados à térmica${notas}`);
    if (!falhou) { gravar('erroEtiqueta', null); pedir({ tipo: 'pendencia', fonte: 'shopee', texto: aviso() }); }
  }

  async function laco() {
    const sou = await pedir({ tipo: 'souAuto', loja: 'shopee' });
    if (!(sou && sou.sou)) return; // aba da pessoa: só olha, nunca age
    etapa('automação ligada nesta aba');
    for (let n = 1; !parado; n++) {
      recusada = 0;
      try { await rodada(); } catch (e) { etapa(`erro: ${e.message}`); if (!recusada) await registrar(e.message, true); }
      if (recusada) await anotarRecusa(recusada);
      // espera em partes de 1 min dando sinal: sem sinal por 3 min o background recarrega a página inteira
      for (let t = 0; t < INTERVALO && !parado; t += 60000) { await esperar(60000); try { await chrome.storage.local.set({ spSinal: Date.now() }); } catch (_) { /* nada */ } }
      if (n % RECARREGAR === 0 && !parado) { location.reload(); return; }
      const ainda = await pedir({ tipo: 'souAuto', loja: 'shopee' });
      if (!(ainda && ainda.sou)) { etapa('parou: esta aba não é mais a da automação'); return; }
    }
  }
  if (globalThis.__TESTE__) globalThis.__shopee = { pacotesDe, acharLink, triagemNfe, liberado, aOrganizar, proximaEspera, faltaEsperar };
  else laco();
})();
