// TikTok Shop, página de editar produto aberta pelo botão "Resolver" (pedido parado por falta de dado
// fiscal). Leva a pessoa direto ao bloco fiscal (NCM, origem) e, quando ela salva, avisa a automação
// para tentar a NF-e de novo na hora: a nota sai, a etiqueta imprime e a pendência some da lista.
// Só age com a marca #etiqueta-fiscal no endereço; fora disso não faz nada.
(() => {
  'use strict';
  if (!/\/product\/edit\//.test(location.pathname) || !/etiqueta-fiscal/.test(location.hash)) return;
  const texto = (el) => (el && (el.innerText || el.textContent) || '').trim();
  const avisar = () => { try { chrome.runtime.sendMessage({ tipo: 'fiscalAjustado' }); } catch (_) { /* extensão recarregada */ } };

  // faixa fixa no topo com a instrução
  const faixa = document.createElement('div');
  faixa.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#B91C1C;color:#fff;border-radius:8px;padding:8px 14px;font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.18);max-width:560px;text-align:center';
  faixa.textContent = 'Preencha os dados fiscais (NCM e origem) e salve. A nota fiscal é emitida e a etiqueta impressa sozinhas.';
  document.body.appendChild(faixa);

  // acha o bloco fiscal (componente tax_info_comp ou título com "fiscal", "tribut", "NCM") e rola até ele
  function blocoFiscal() {
    const porId = document.querySelector('[id*="tax_info"], [data-id*="tax_info"], [class*="tax_info"], [class*="taxInfo"]');
    if (porId) return porId;
    const titulo = [...document.querySelectorAll('h1,h2,h3,h4,div,span,label')].find((e) => e.children.length <= 2 && /^(informa[çc][õo]es (fiscais|tribut[áa]rias)|dados fiscais|impostos?|NCM)\b/i.test(texto(e)));
    return titulo && (titulo.closest('section, [class*="card"], [class*="Card"]') || titulo);
  }
  let tentativas = 0;
  const rolar = setInterval(() => {
    const b = blocoFiscal();
    if (b) {
      clearInterval(rolar);
      b.scrollIntoView({ behavior: 'smooth', block: 'center' });
      b.style.outline = '3px solid #DC2626'; b.style.outlineOffset = '4px'; b.style.borderRadius = '8px';
    } else if (++tentativas > 60) clearInterval(rolar);
  }, 500);

  // salvou: botão de enviar/salvar clicado ou a página saiu da edição
  document.addEventListener('click', (ev) => {
    const bt = ev.target && ev.target.closest && ev.target.closest('button');
    if (bt && /^(enviar|salvar|atualizar|publicar|submit|save)/i.test(texto(bt))) { setTimeout(avisar, 6000); setTimeout(avisar, 20000); }
  }, true);
  let caminho = location.pathname;
  setInterval(() => { if (location.pathname !== caminho) { caminho = location.pathname; avisar(); faixa.remove(); } }, 1000);
})();
