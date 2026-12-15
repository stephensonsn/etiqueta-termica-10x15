// Aviso na aba da impressão automática (15/12/2026). A automação de cada loja (Mercado Livre, TikTok
// Shop, Shopee) trabalha sozinha numa aba do grupo "Automação". Se a pessoa clica ou digita nessa aba,
// aparece a pergunta: abrir uma guia nova para trabalhar (sem automação), interromper a automação da
// loja ou só olhar. Os cliques da própria automação não são da pessoa (isTrusted falso) e passam direto.
// Só age na aba que o background confirma ser a da automação; em qualquer outra aba não faz nada.
(() => {
  'use strict';
  if (window.top !== window || globalThis.__avisoAutomacao) return;
  globalThis.__avisoAutomacao = true;

  const host = location.hostname;
  const LOJA = /tiktok\.com$/.test(host) ? 'tiktok' : /shopee\./.test(host) ? 'shopee' : 'mercadoLivre';
  const NOME = { tiktok: 'TikTok Shop', mercadoLivre: 'Mercado Livre', shopee: 'Shopee' }[LOJA];
  const pedir = (msg) => new Promise((ok) => { try { chrome.runtime.sendMessage(msg, (r) => { void (chrome.runtime && chrome.runtime.lastError); ok(r); }); } catch (_) { ok(undefined); } });

  let sou = false;       // esta é a aba da automação (o background diz)
  let caixa = null;      // aviso montado (shadow DOM, fora do alcance do CSS da loja)
  let aberto = false;

  // decide se um evento da pessoa deve parar na aba da automação
  function deveParar(ev) {
    if (!sou || !ev || ev.isTrusted !== true) return false;           // clique da automação passa
    const caminho = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    if (caixa && caminho.includes(caixa.host)) return false; // dentro do aviso
    if (caminho.some((n) => n && typeof n.hasAttribute === 'function' && n.hasAttribute('data-etiqueta-ui'))) return false; // quadro da extensão
    if (ev.type === 'keydown' && (ev.metaKey || ev.ctrlKey || ['Shift', 'Control', 'Alt', 'Meta'].includes(ev.key))) return false; // atalho do navegador
    return true;
  }

  const ESTILO = `
    :host{all:initial}
    .fundo{position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#0F172A}
    .cartao{box-sizing:border-box;width:min(440px,100%);background:#fff;border-radius:12px;box-shadow:0 16px 40px rgba(0,0,0,.25);padding:24px}
    h2{margin:0 0 8px;font-size:17px;line-height:1.35;font-weight:650}
    p{margin:0 0 16px;color:#334155}
    .botoes{display:grid;grid-template-columns:1fr;gap:8px}
    button{box-sizing:border-box;width:100%;min-height:44px;border-radius:8px;font:inherit;font-weight:600;cursor:pointer;padding:10px 14px}
    button:focus-visible{outline:3px solid #93C5FD;outline-offset:2px}
    .principal{background:#2563EB;border:1px solid #2563EB;color:#fff}
    .principal:hover{background:#1D4ED8}
    .parar{background:#fff;border:1px solid #FCA5A5;color:#B91C1C}
    .parar:hover{background:#FEF2F2}
    .olhar{background:transparent;border:1px solid transparent;color:#475569}
    .olhar:hover{background:#F1F5F9}
    .nota{margin:12px 0 0;font-size:13px;color:#64748B}
    .msg{margin:0;color:#0F172A}
  `;

  function montar() {
    const el = document.createElement('div');
    el.setAttribute('data-etiqueta-aviso', '');
    const raiz = el.attachShadow({ mode: 'closed' });
    raiz.innerHTML = `<style>${ESTILO}</style>
      <div class="fundo" role="dialog" aria-modal="true" aria-labelledby="t">
        <div class="cartao">
          <h2 id="t">Esta é a aba da impressão automática</h2>
          <p data-texto>A automação do ${NOME} trabalha aqui sozinha. Mexer nesta aba pode atrapalhar uma nota ou uma etiqueta no meio.</p>
          <div class="botoes" data-botoes>
            <button type="button" class="principal" data-acao="nova">Abrir nova guia para trabalhar</button>
            <button type="button" class="parar" data-acao="parar">Interromper a automação do ${NOME}</button>
            <button type="button" class="olhar" data-acao="olhar">Só olhar</button>
          </div>
          <p class="nota" data-nota>A guia nova não tem automação: nela você trabalha à vontade.</p>
        </div>
      </div>`;
    const q = (s) => raiz.querySelector(s);
    q('[data-acao="nova"]').onclick = abrirNova;
    q('[data-acao="parar"]').onclick = interromper;
    q('[data-acao="olhar"]').onclick = fechar;
    caixa = { host: el, raiz, q };
    return caixa;
  }

  function mostrar() {
    if (!sou || aberto) return;
    const c = caixa || montar();
    (document.body || document.documentElement).appendChild(c.host);
    aberto = true;
    try { c.q('[data-acao="nova"]').focus(); } catch (_) { /* nada */ }
  }
  function fechar() {
    if (caixa && caixa.host.parentNode) caixa.host.parentNode.removeChild(caixa.host);
    aberto = false;
  }
  function avisar(texto) {
    const c = caixa || montar();
    c.q('[data-texto]').textContent = texto;
    c.q('[data-botoes]').style.display = 'none';
    c.q('[data-nota]').style.display = 'none';
  }

  async function abrirNova() {
    const r = await pedir({ tipo: 'abrirLivre', url: location.href });
    if (r && r.ok) { fechar(); return; }
    avisar('Não consegui abrir a guia nova. Abra o site numa guia nova pelo navegador.');
  }
  async function interromper() {
    const r = await pedir({ tipo: 'interromper', loja: LOJA });
    if (r && r.ok) {
      sou = false;
      avisar(`Impressão automática do ${NOME} desligada. Esta aba vai fechar sozinha. Para ligar de novo: Configurações, Impressão automática.`);
      return;
    }
    avisar('Não consegui falar com o programa da impressora. Desligue em Configurações, Impressão automática.');
  }

  // pergunta ao background se esta é a aba da automação (de novo quando a aba volta para a frente)
  async function conferir() { const r = await pedir({ tipo: 'souAuto', loja: LOJA }); sou = !!(r && r.sou); if (!sou) fechar(); return sou; }

  function aoEvento(ev) {
    if (ev.type === 'keydown' && ev.key === 'Escape' && aberto && ev.isTrusted) { fechar(); return; }
    if (!deveParar(ev)) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.type === 'pointerdown' || ev.type === 'mousedown' || ev.type === 'keydown') mostrar();
  }

  if (globalThis.__TESTE__) {
    globalThis.__aviso = { deveParar, mostrar, fechar, abrirNova, interromper, conferir, aoEvento, LOJA, NOME, estado: () => ({ sou, aberto }), definir: (v) => { sou = v; } };
    return;
  }
  for (const t of ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'keydown', 'keypress', 'submit']) window.addEventListener(t, aoEvento, true);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') conferir().then((s) => { if (s && document.hasFocus()) mostrar(); }); });
  try { chrome.runtime.onMessage.addListener((m) => { if (m && m.tipo === 'naoSouAuto') { sou = false; fechar(); } }); } catch (_) { /* fora da extensão */ }
  conferir();
})();
