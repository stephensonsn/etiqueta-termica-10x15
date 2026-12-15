// Mercado Livre: monitor de status da impressão automática (04/12/2026), igual ao do TikTok. Aparece nas
// páginas de vendedor do ML e só mostra o que a automação gravou (chrome.storage): não clica em nada.
//   aberto  : caixa com a situação, a última etapa e as últimas mensagens
//   ícone   : bolinha de 36 px com a cor da situação (verde ligada, vermelho com erro ou pendência,
//             cinza desligada); clique abre, arraste move, X ao passar o mouse fecha
//   fechado : some; volta pelo "Abrir monitor de status" no ícone da extensão
// Ligar e desligar fica no app (Configurações > Impressão automática): a ponte é quem manda.
(() => {
  'use strict';
  if (window.top !== window || document.getElementById('etiqueta-termica-ml-painel')) return;
  const VISTA = 'mlQuadro';
  let vista = { modo: 'icone', x: null, y: null };
  let dados = { mlAuto: null, mlEtapa: null, mlLog: [], pendencias: [] };

  const BT_CAB = 'border:0;background:transparent;color:#64748B;width:28px;height:28px;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0';
  const X = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const caixa = document.createElement('div');
  caixa.setAttribute('data-etiqueta-ui', ''); // quadro da extensão: clicável mesmo na aba da automação
  caixa.id = 'etiqueta-termica-ml-painel';
  caixa.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;width:300px;background:#fff;border:1px solid #E2E8F0;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.12);font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;color:#0F172A;padding:12px;display:none';
  caixa.innerHTML = '<div data-arrastar title="Arraste para mover" style="display:flex;align-items:center;gap:8px;justify-content:space-between;cursor:move;user-select:none"><strong>Impressão automática · Mercado Livre</strong><span style="display:flex;gap:2px;align-items:center"><button type="button" data-minimizar title="Minimizar (vira um ícone)" aria-label="Minimizar" style="' + BT_CAB + '"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg></button><button type="button" data-fechar title="Fechar (abre de novo pelo ícone da extensão)" aria-label="Fechar" style="' + BT_CAB + '">' + X + '</button></span></div>'
    + '<div style="display:flex;align-items:center;gap:6px;margin-top:6px"><span data-ponto-caixa style="width:9px;height:9px;border-radius:50%;flex:none"></span><span data-estado style="color:#334155"></span></div>'
    + '<div data-etapa style="margin-top:4px;color:#64748B;font-size:12px"></div>'
    + '<div data-pend style="margin-top:8px"></div>'
    + '<div data-log style="margin-top:6px;max-height:110px;overflow:auto;font-size:12px;color:#334155"></div>';
  const pilula = document.createElement('div');
  pilula.className = 'etiqueta-termica-ml-icone';
  pilula.setAttribute('data-etiqueta-ui', '');
  pilula.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;display:none;width:36px;height:36px;cursor:grab;user-select:none';
  pilula.innerHTML = '<button type="button" data-abrir aria-label="Abrir impressão automática do Mercado Livre" style="width:36px;height:36px;border-radius:50%;border:1px solid #E2E8F0;background:#fff;box-shadow:0 4px 14px rgba(0,0,0,.16);cursor:inherit;display:flex;align-items:center;justify-content:center;padding:0;color:#0F172A"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/></svg></button><span data-ponto style="position:absolute;right:0;bottom:0;width:11px;height:11px;border-radius:50%;border:2px solid #fff;pointer-events:none"></span><button type="button" data-fechar-icone class="etiqueta-termica-ml-x" title="Fechar (abre de novo pelo ícone da extensão)" aria-label="Fechar" style="position:absolute;top:-8px;right:-8px;width:18px;height:18px;border-radius:50%;border:0;background:#334155;color:#fff;cursor:pointer;display:none;align-items:center;justify-content:center;padding:0"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>'
    + '<style>.etiqueta-termica-ml-icone:hover .etiqueta-termica-ml-x,.etiqueta-termica-ml-icone:focus-within .etiqueta-termica-ml-x{display:flex!important}</style>';
  document.body.append(caixa, pilula);

  const pendML = () => (dados.pendencias || []).filter((p) => /mercado ?livre|^venda \d/i.test(`${p.fonte || ''} ${p.texto || ''}`));
  function situacao() {
    const ligada = !!(dados.mlAuto && dados.mlAuto.dono);
    const ult = (dados.mlLog || [])[0];
    const erroRecente = ult && ult.ruim && Date.now() - ult.quando < 30 * 60 * 1000;
    if (pendML().length || erroRecente) return { cor: '#DC2626', txt: pendML().length ? `${pendML().length} pendência(s) para resolver` : 'Última rodada com erro' };
    if (ligada) return { cor: '#16A34A', txt: 'Ligada' };
    return { cor: '#94A3B8', txt: 'Desligada (ligue em Configurações no app)' };
  }
  function posicionar(el) {
    if (vista.x == null || vista.y == null) { el.style.left = '16px'; el.style.bottom = '16px'; el.style.top = 'auto'; return; }
    const w = el.offsetWidth || 36, h = el.offsetHeight || 36;
    el.style.left = Math.max(4, Math.min(vista.x, innerWidth - w - 4)) + 'px';
    el.style.top = Math.max(4, Math.min(vista.y, innerHeight - h - 4)) + 'px';
    el.style.bottom = 'auto';
  }
  const hora = (t) => new Date(t).toTimeString().slice(0, 5);
  function desenhar() {
    caixa.style.display = vista.modo === 'aberto' ? '' : 'none';
    pilula.style.display = vista.modo === 'icone' ? 'block' : 'none';
    posicionar(vista.modo === 'icone' ? pilula : caixa);
    const s = situacao();
    pilula.querySelector('[data-ponto]').style.background = s.cor;
    caixa.querySelector('[data-ponto-caixa]').style.background = s.cor;
    pilula.querySelector('[data-abrir]').title = `Impressão automática do Mercado Livre: ${s.txt}. Clique para abrir; arraste para mover.`;
    caixa.querySelector('[data-estado]').textContent = s.txt;
    const et = dados.mlEtapa;
    caixa.querySelector('[data-etapa]').textContent = et && et.t ? `Última etapa (${hora(et.quando)}): ${et.t}` : 'A aba da automação ainda não rodou.';
    const pend = caixa.querySelector('[data-pend]');
    pend.innerHTML = '';
    for (const p of pendML().slice(0, 5)) {
      const d = document.createElement('div');
      d.style.cssText = 'background:#FEF2F2;color:#991B1B;border-radius:8px;padding:6px 8px;margin-bottom:4px;font-size:12px';
      d.textContent = p.texto || '';
      pend.appendChild(d);
    }
    const log = caixa.querySelector('[data-log]');
    log.innerHTML = '';
    for (const l of (dados.mlLog || []).slice(0, 15)) {
      const d = document.createElement('div');
      d.style.cssText = 'padding:2px 0;border-top:1px solid #F1F5F9' + (l.ruim ? ';color:#B91C1C' : '');
      d.textContent = `${hora(l.quando)} ${l.msg}`;
      log.appendChild(d);
    }
  }
  const gravarVista = (mud) => { vista = { ...vista, ...mud }; desenhar(); try { chrome.storage.local.set({ [VISTA]: vista }); } catch (_) { /* extensão recarregada */ } };
  try {
    chrome.storage.local.get([VISTA, 'mlAuto', 'mlEtapa', 'mlLog', 'pendencias']).then((r) => {
      if (r[VISTA]) vista = { ...vista, ...r[VISTA] };
      dados = { ...dados, mlAuto: r.mlAuto, mlEtapa: r.mlEtapa, mlLog: r.mlLog || [], pendencias: r.pendencias || [] };
      desenhar();
    });
    chrome.storage.onChanged.addListener((m, area) => {
      if (area !== 'local') return;
      if (m[VISTA] && m[VISTA].newValue) vista = { ...vista, ...m[VISTA].newValue };
      for (const k of ['mlAuto', 'mlEtapa', 'mlLog', 'pendencias']) if (m[k]) dados[k] = m[k].newValue;
      desenhar();
    });
  } catch (_) { /* extensão recarregada */ }
  addEventListener('resize', () => desenhar());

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
  const xIcone = pilula.querySelector('[data-fechar-icone]');
  xIcone.onclick = (e) => { e.stopPropagation(); gravarVista({ modo: 'fechado' }); };
  xIcone.onpointerdown = (e) => e.stopPropagation();
})();
