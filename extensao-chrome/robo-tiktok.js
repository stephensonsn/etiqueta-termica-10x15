// Robô do TikTok sem aba (06/12/2026). Roda no fundo da extensão (service worker), com o login que já
// está no Chrome, e faz pela API do Seller Center o que a aba da automação fazia clicando:
//   1) lê a lista "Para enviar" (1 chamada por minuto; se nada mudou e não há pendência, para aí);
//   2) pedido sem NF-e: emite pelo emissor do TikTok (invoice/create_by_platform). Erro de cadastro trava
//      o pedido e vai para a lista "Resolver" (tenta de novo sozinho a cada 5 min);
//   3) etiqueta criada há 3 min ou mais (últimos 2 dias) que não saiu na térmica: gera a etiqueta + DANFE
//      em ZPL (shipping_doc/generate, o mesmo arquivo da janela "Imprimir resultado") e manda à ponte.
//      Até 3 tentativas por pedido; depois avisa para imprimir à mão.
// A CRIAÇÃO da etiqueta (pedido com NF-e emitida e sem rastreio) ainda é feita pela aba da automação,
// que fica de reserva: o formato exato da chamada é gravado pelo captura.js no próximo pedido real.
// Saúde: se o TikTok não responder 3 rodadas seguidas, ou o login cair, marca ttRobo.saude = 'falhou'
// e a aba volta a fazer tudo como antes. Cada passo vai com data e hora para logs/robo-tiktok.log na ponte.
(function (raiz) {
  'use strict';
  const BASE = 'https://seller-br.tiktok.com';
  const Q = '?aid=4068&locale=pt-BR';
  const PONTE = 'http://127.0.0.1:9100';
  const ERRO_CADASTRO = /33009007|informa[çc][õo]es (fiscais|obrigat[óo]rias)/i;
  const NFE = { SEM: 10, EMITIDA: 11, ERRO: 13, PROCESSANDO: 14 }; // invoice_status_v2
  const MIN_IDADE_IMPRIMIR = 3 * 60 * 1000;   // a aba imprime na hora; o robô só pega o que não chegou
  const JANELA_IMPRIMIR = 2 * 864e5;          // a ponte guarda os impressos por 3 dias
  const MAX_TENTATIVAS = 3;
  const REPETIR_TRAVADO = 5 * 60 * 1000;
  const TETO = 15 * 60 * 1000;                // rodada completa pelo menos a cada 15 min
  const FALHAS_PARA_RESERVA = 3;
  const TIMEOUT = 20000;
  const ESTADO = 'ttRobo';

  function criarRobo(amb) {
    // amb: { fetch, ler(k), gravar(obj), agora(), esperar(ms) }
    const agora = () => amb.agora();
    const hora = () => new Date(agora()).toISOString();
    const linhasLog = [];
    const log = (msg) => { linhasLog.push(`${hora()} ${msg}`); };
    async function enviarLog() {
      if (!linhasLog.length) return;
      const linhas = linhasLog.splice(0);
      try { await amb.fetch(`${PONTE}/api/tiktok/robo-log`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ linhas }) }); } catch (_) { /* ponte fora: perde só o log */ }
    }

    // chamada com timeout e nova tentativa com espera crescente (2 s, 4 s, 8 s) em falha de rede
    async function chamar(rota, corpo) {
      let ultimo;
      for (let t = 0; t < 3; t++) {
        if (t) await amb.esperar(2000 * 2 ** (t - 1));
        try {
          const r = await comTempo(amb.fetch(BASE + rota + Q, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) }));
          if (r.status >= 500) { ultimo = new Error(`HTTP ${r.status}`); continue; }
          let j; try { j = await r.json(); } catch (_) { throw Object.assign(new Error('resposta sem JSON (login caiu?)'), { login: true }); }
          if (j && j.code !== 0 && /login|logado|session|sess[ãa]o/i.test(String(j.message || ''))) throw Object.assign(new Error(`login: ${j.message}`), { login: true });
          return j;
        } catch (e) { if (e.login) throw e; ultimo = e; }
      }
      throw ultimo || new Error('sem resposta');
    }
    const comTempo = (p) => Promise.race([p, new Promise((_, nao) => setTimeout(() => nao(new Error('tempo esgotado')), TIMEOUT))]);

    async function listaParaEnviar() {
      const j = await chamar('/api/fulfillment/order/list', { search_condition: { condition_list: { search_tab: { value: ['101'] } } }, offset: 0, count: 50, sort_info: '1', search_cursor: '', pagination_type: 0 });
      if (!j || j.code !== 0) throw new Error(`lista: ${(j && j.message) || 'sem resposta'}`);
      return (j.data && j.data.main_orders) || [];
    }
    // mesma impressão digital da vigia da aba: id + status + ações (ordenadas) + etiqueta
    const digital = (pedidos) => `${pedidos.length}\n` + pedidos.map((o) => [o.main_order_id,
      (o.order_status_module || []).map((s) => s.main_order_status).join(','),
      ((o.action_module || {}).action_list || []).slice().sort((a, b) => a - b).join(','),
      (o.print_label_module || []).map((p) => p.label_status).join(',')].join('|')).sort().join('\n');

    async function detalhes(ids) {
      const saida = [];
      for (let i = 0; i < ids.length; i += 50) {
        const j = await chamar('/api/fulfillment/order/get', { main_order_id: ids.slice(i, i + 50) });
        if (!j || j.code !== 0) throw new Error(`detalhes: ${(j && j.message) || 'sem resposta'}`);
        saida.push(...((j.data && j.data.main_order) || []));
      }
      return saida;
    }
    // o que o robô precisa de cada pedido
    function resumo(o) {
      const d = (o.delivery_module || [])[0] || {};
      const f = (o.fulfillment_module || [])[0] || {};
      const inv = (d.invoices || [])[0];
      const c = Object.fromEntries((((o.buyer_info_module || {}).shipping_address || {}).items || []).map((i) => [i.key, i.value]));
      // cancelamento (07/12/2026, conferido no pedido real 587537506388116693): reverse_module com cancelled_time
      // = cancelado; reverse_module sem cancelled_time = cancelamento pedido, esperando resposta; sku 140 = cancelado
      const rev = (o.reverse_module || []).filter((r) => r && (r.reverse_order_id || r.reverse_status));
      const st = (o.order_status_module || [])[0] || {};
      const cancelado = rev.some((r) => Number(r.cancelled_time) > 0) || Number(st.sku_display_status) === 140 || Number(st.main_order_status) === 140;
      const prazo = Number((o.trade_order_module || {}).latest_tts_time) * 1000 || 0;
      return {
        id: String(o.main_order_id),
        cancelado,
        cancelamento: !cancelado && rev.length > 0,
        motivo: String((rev[0] || {}).reverse_reason || '').slice(0, 160),
        prazo,                                   // entregar à transportadora até (ms); passou = o cliente pode cancelar
        nome: (o.buyer_info_module || {}).cpf_name || '',
        unidade: String(((o.fulfill_unit_id_mapper || [])[0] || {}).fulfill_unit_id || d.fulfill_unit_id || ''),
        nfe: (inv && inv.invoice_status_v2) || NFE.SEM,
        rastreio: d.tracking_no || '',
        etiquetaEm: Number(f.rts_time) || 0,
        endereco: d.tracking_no ? { rastreio: d.tracking_no, nome: (o.buyer_info_module || {}).cpf_name || c.name, nick: (o.buyer_info_module || {}).actual_buyer_nickname, usuario: (o.buyer_info_module || {}).buyer_nickname, rua: c.street_name, numero: c.street_number, complemento: c.address_detail, bairro: c.neighborhood, cidade: c.geo_l2, uf: c.geo_l1, cep: c.zipcode } : null,
      };
    }

    // ---------- NF-e ----------
    async function emitirNfe(pedidos) {
      const lista = pedidos.filter((p) => p.unidade).map((p) => ({ fulfill_unit_id: p.unidade, order_ids: [p.id] }));
      if (!lista.length) return { ok: [], cadastro: {}, outro: {} };
      const j = await chamar('/api/fulfillment/invoice/create_by_platform', { platform_invoice_list: lista });
      if (!j || j.code !== 0) throw new Error(`NF-e: ${(j && j.message) || 'sem resposta'}`);
      const falhas = {};
      for (const f of (j.data && j.data.platform_invoice_list) || []) {
        const fr = f.fail_reason;
        if (!fr || (!fr.reason_code && !fr.reason_message)) continue;
        for (const id of f.order_ids || []) falhas[String(id)] = `${fr.reason_message || ''} (${fr.reason_code || ''})`.trim();
      }
      const res = { ok: [], cadastro: {}, outro: {} };
      for (const { order_ids: [id] } of lista) {
        const m = falhas[id];
        if (!m) res.ok.push(id); else if (ERRO_CADASTRO.test(m)) res.cadastro[id] = m; else res.outro[id] = m;
      }
      return res;
    }

    // ---------- etiqueta + DANFE em ZPL (mesmos arquivos da janela "Imprimir resultado") ----------
    const dois = (n) => String(n).padStart(2, '0');
    function prefixo(ms) { const d = new Date(ms); return `${dois(d.getMonth() + 1)}-${dois(d.getDate())}_${dois(d.getHours())}-${dois(d.getMinutes())}-${dois(d.getSeconds())}`; }
    async function gerarArquivos(unidade) {
      const t = agora();
      const arquivos = [];
      for (const [nome, tipo, extra] of [['NF-e', 5, {}], ['Shipping label', 1, { layout: [0] }]]) {
        const j = await chamar('/api/v1/fulfillment/shipping_doc/generate', { op_scene: 2, fulfill_unit_id_list: [unidade], file_prefix: nome, request_time: t, content_type_list: [tipo], print_source: 102, template_type: 0, print_option: { tmpl: 3, template_size: 0, ...extra } });
        const url = j && j.code === 0 && j.data && j.data.doc_url;
        if (!url) throw new Error(`${nome}: ${(j && j.message) || 'sem arquivo'}`);
        if (!/^https:\/\/seller-br\.tiktok\.com\//.test(url)) throw new Error(`${nome}: link fora do TikTok`);
        const r = await comTempo(amb.fetch(url, { credentials: 'omit' }));
        const conteudo = await r.text();
        if (!/\^XA/i.test(conteudo)) throw new Error(`${nome}: arquivo sem ZPL`);
        arquivos.push({ nome: (j.data.file_prefix && /\.txt$/.test(j.data.file_prefix)) ? j.data.file_prefix : `${prefixo(t)}_${nome}.txt`, conteudo });
      }
      return arquivos;
    }
    async function imprimir(p) {
      const arquivos = await gerarArquivos(p.unidade);
      if (p.endereco) { try { await amb.fetch(`${PONTE}/api/tiktok/enderecos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lista: [p.endereco] }) }); } catch (_) { /* sai sem rua/número na ordem */ } }
      const r = await amb.fetch(`${PONTE}/api/tiktok/arquivos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ arquivos }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.erro) throw new Error(`ponte recusou: ${j.erro || r.status}`);
    }
    async function impressosNaPonte() {
      const r = await amb.fetch(`${PONTE}/api/tiktok/impressos`, { cache: 'no-store' });
      const j = (await r.json()) || {};
      const s = new Set(j.rastreios || []);
      s.naFila = new Set(j.naFila || []);   // já está na fila da ponte esperando a térmica: ela imprime quando voltar
      return s;
    }

    // ---------- rodada ----------
    async function rodada(opcoes = {}) {
      const est = (await amb.ler(ESTADO)) || {};
      est.tentativas = est.tentativas || {}; est.travados = est.travados || {}; est.falhas = est.falhas || 0; est.manuais = est.manuais || {};
      if (est.rodandoDesde && agora() - est.rodandoDesde < 5 * 60 * 1000 && !opcoes.forcar) return 'ocupado';
      est.rodandoDesde = agora(); await amb.gravar({ [ESTADO]: est });
      let resultado = 'ok';
      try {
        const pedidos = await listaParaEnviar();
        const dig = digital(pedidos);
        const pendente = Object.keys(est.travados).length || Object.keys(est.tentativas).some((k) => !est.tentativas[k].fim);
        if (!opcoes.forcar && dig === est.digital && !pendente && agora() - (est.completa || 0) < TETO && !(opcoes.imprimir || []).length) { resultado = 'igual'; return resultado; }
        const lista = (await detalhes(pedidos.map((o) => String(o.main_order_id)))).map(resumo);
        // travado que saiu da lista ou teve a NF-e emitida à mão: some
        for (const id of Object.keys(est.travados)) { const p = lista.find((x) => x.id === id); if (!p || p.nfe === NFE.EMITIDA || p.rastreio) delete est.travados[id]; }
        // 1) NF-e
        const semNota = lista.filter((p) => !p.rastreio && (p.nfe === NFE.SEM || p.nfe === NFE.ERRO) && (!est.travados[p.id] || agora() - est.travados[p.id].tentativa >= REPETIR_TRAVADO)).slice(0, 10);
        if (semNota.length) {
          const res = await emitirNfe(semNota);
          if (res.ok.length) log(`NF-e pedida: ${res.ok.map((i) => 'pedido …' + i.slice(-6)).join(', ')}`);
          for (const id of res.ok) delete est.travados[id];
          for (const [id, m] of Object.entries(res.cadastro)) {
            if (!est.travados[id]) log(`Pedido …${id.slice(-6)}: falta dado fiscal no cadastro do produto (${m}). Corrija no TikTok; tento de novo a cada 5 min.`);
            est.travados[id] = { quando: (est.travados[id] || {}).quando || agora(), tentativa: agora(), motivo: m };
          }
          for (const [id, m] of Object.entries(res.outro)) log(`Pedido …${id.slice(-6)}: o TikTok recusou a nota agora (${m}); tento de novo na próxima rodada`);
        }
        const semEtiqueta = lista.filter((p) => !p.rastreio && p.nfe === NFE.EMITIDA);
        if (semEtiqueta.length && digital(pedidos) !== est.digital) log(`NF-e pronta, etiqueta a criar pela aba de reserva: ${semEtiqueta.map((p) => 'pedido …' + p.id.slice(-6)).join(', ')}`);
        // 2) etiqueta criada que não saiu na térmica (ou pedido para imprimir já: opcoes.imprimir = rastreios)
        const ponte = await impressosNaPonte();
        // impressão à mão: uma vez por rastreio a cada 1 h, mesmo que o pedido chegue repetido (06/12: a ponte
        // não apagava o pedido e a Veronica saiu várias vezes)
        for (const k of Object.keys(est.manuais)) if (agora() - est.manuais[k] > 60 * 60 * 1000) delete est.manuais[k];
        const pedidosJa = new Set((opcoes.imprimir || []).filter((r) => !est.manuais[r]));
        for (const r of pedidosJa) est.manuais[r] = agora();
        const imprimirAgora = lista.filter((p) => p.rastreio && p.unidade && (pedidosJa.has(p.rastreio)
          || (!ponte.has(p.rastreio) && !ponte.naFila.has(p.rastreio) && p.etiquetaEm && agora() - p.etiquetaEm >= MIN_IDADE_IMPRIMIR && agora() - p.etiquetaEm <= JANELA_IMPRIMIR)));
        est.avisos = est.avisos || {};
        for (const p of imprimirAgora.slice(0, 10)) {
          // cancelado ou com cancelamento pedido: nunca imprime (nem à mão); avisa uma vez por rastreio
          if (p.cancelado || p.cancelamento) {
            if (!est.avisos[p.rastreio]) log(`Não imprimi o pedido …${p.id.slice(-6)} (${p.rastreio}): ${p.cancelado ? 'cancelado' : 'cancelamento pedido pelo cliente, responda no TikTok'}${p.motivo ? ` (${p.motivo})` : ''}`);
            est.avisos[p.rastreio] = agora();
            continue;
          }
          if (p.prazo && agora() > p.prazo && !est.avisos['prazo:' + p.rastreio]) {
            est.avisos['prazo:' + p.rastreio] = agora();
            log(`Atenção: pedido …${p.id.slice(-6)} (${p.rastreio}) passou do prazo de despacho (${new Date(p.prazo).toLocaleString('pt-BR')}); o cliente pode cancelar a qualquer momento`);
          }
          const t = est.tentativas[p.rastreio] || { n: 0 };
          if (!pedidosJa.has(p.rastreio) && (t.fim || t.n >= MAX_TENTATIVAS)) {
            if (!t.fim) { t.fim = true; est.tentativas[p.rastreio] = t; log(`Pedido …${p.id.slice(-6)} (${p.rastreio}): a etiqueta não saiu depois de ${MAX_TENTATIVAS} tentativas. Imprima à mão.`); }
            continue;
          }
          t.n += 1; t.quando = agora(); est.tentativas[p.rastreio] = t;
          try { await imprimir(p); log(`Etiqueta + DANFE enviadas à térmica: pedido …${p.id.slice(-6)} (${p.rastreio})${pedidosJa.has(p.rastreio) ? ', pedido à mão' : `, tentativa ${t.n}`}`); }
          catch (e) { log(`Pedido …${p.id.slice(-6)}: não consegui imprimir (${e.message}); tento de novo em 1 minuto`); }
        }
        // 3) cancelado DEPOIS de a etiqueta sair na térmica: quem já foi impresso e agora está cancelado (ainda na
        // lista ou que acabou de sair dela) vai para a ponte, que avisa no painel e na bancada
        est.vistos = est.vistos || {};
        const naLista = new Set(lista.map((p) => p.rastreio).filter(Boolean));
        const sairam = Object.keys(est.vistos).filter((r) => !naLista.has(r) && ponte.has(r));
        let conferir = lista.filter((p) => p.rastreio && p.cancelado && ponte.has(p.rastreio));
        if (sairam.length) {
          try { conferir = conferir.concat((await detalhes(sairam.map((r) => est.vistos[r].id))).map(resumo).filter((p) => p.cancelado || p.cancelamento)); }
          catch (e) { log(`Não conferi se ${sairam.length} pedido(s) impresso(s) foram cancelados: ${e.message}; tento na próxima rodada`); }
        }
        const avisar = conferir.filter((p) => p.rastreio && !est.avisos['cancel:' + p.rastreio]);
        if (avisar.length) {
          try {
            await amb.fetch(`${PONTE}/api/cancelados`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cancelados: avisar.map((p) => ({ rastreio: p.rastreio, pedido: p.id, canal: 'TikTok', comprador: p.nome, motivo: p.cancelado ? p.motivo || 'cancelado' : `cancelamento pedido${p.motivo ? ': ' + p.motivo : ''}` })) }) });
            for (const p of avisar) { est.avisos['cancel:' + p.rastreio] = agora(); log(`CANCELADO depois de impresso: pedido …${p.id.slice(-6)} (${p.rastreio}). Não envie: tire a etiqueta.`); }
          } catch (e) { log(`Não avisei a ponte do cancelamento: ${e.message}; tento na próxima rodada`); }
        }
        for (const r of sairam) delete est.vistos[r];
        for (const p of lista) if (p.rastreio) est.vistos[p.rastreio] = { id: p.id, quando: agora() };
        for (const [k, v] of Object.entries(est.vistos)) if (agora() - v.quando > 7 * 864e5) delete est.vistos[k];
        for (const [k, v] of Object.entries(est.avisos)) if (agora() - v > 7 * 864e5) delete est.avisos[k];
        // limpa tentativas de rastreios que já saíram ou sumiram da lista
        for (const k of Object.keys(est.tentativas)) if (ponte.has(k) || !lista.some((p) => p.rastreio === k)) delete est.tentativas[k];
        // na fila da ponte esperando a térmica: não conta como tentativa perdida (a ponte imprime quando ela voltar)
        for (const k of Object.keys(est.tentativas)) if (ponte.naFila.has(k) && !est.tentativas[k].fim) est.tentativas[k].n = Math.min(est.tentativas[k].n, 1);
        est.digital = dig; est.completa = agora();
        return resultado;
      } catch (e) {
        resultado = e.login ? 'login' : 'falhou';
        log(`Rodada falhou: ${e.message}`);
        throw e;
      } finally {
        // saúde: 3 falhas seguidas (ou login caiu) passam o serviço para a aba de reserva
        if (resultado === 'ok' || resultado === 'igual') { if (est.saude !== 'ok') log('Robô em dia: TikTok respondendo pela API, sem aba'); est.falhas = 0; est.saude = 'ok'; est.motivo = ''; }
        else {
          est.falhas = (est.falhas || 0) + 1;
          if (resultado === 'login' || est.falhas >= FALHAS_PARA_RESERVA) {
            if (est.saude !== 'falhou') log(`Robô parado (${resultado === 'login' ? 'login do TikTok caiu' : `${est.falhas} falhas seguidas`}); a aba da automação assume`);
            est.saude = 'falhou'; est.motivo = resultado === 'login' ? 'O login do TikTok caiu no Chrome' : 'O TikTok não respondeu pela API';
          }
        }
        est.em = agora(); est.rodandoDesde = 0;
        await amb.gravar({ [ESTADO]: est });
        await enviarLog();
      }
    }
    return { rodada, digital, resumo, prefixo, gerarArquivos, NFE };
  }

  // a aba de reserva só cede o trabalho com o robô em dia (rodou com sucesso nos últimos 3 min)
  const roboAtivo = (est, agora = Date.now()) => !!est && est.saude === 'ok' && agora - (Number(est.em) || 0) < 3 * 60 * 1000;
  raiz.RoboTikTok = { criarRobo, roboAtivo, ESTADO };
})(typeof self !== 'undefined' ? self : globalThis);
