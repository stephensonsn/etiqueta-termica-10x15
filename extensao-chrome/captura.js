// Roda dentro da página do TikTok (mundo da página). Quando o TikTok vai baixar os arquivos de etiqueta
// ("<data>_Shipping label.txt", "_NF-e.txt", "_Packing slip.txt"), lê o conteúdo pelo mesmo link e entrega
// para a extensão mandar direto à ponte local: nada cai em Downloads. Se a ponte não aceitar, baixa
// como antes (o arquivo cai em Downloads e a ponte imprime pela pasta).
(() => {
  'use strict';
  if (window.__etiquetaCaptura) return;
  window.__etiquetaCaptura = true;
  const ARQ = /_(Shipping label|NF-e|Packing slip)( \(\d+\))?\.txt$/i;
  const disparar = EventTarget.prototype.dispatchEvent;
  const clicar = HTMLAnchorElement.prototype.click;
  const pendentes = new Map(); // id -> { nome, href }
  let seq = 0;

  function baixarComoAntes(p) {
    const a = document.createElement('a');
    a.href = p.href; a.download = p.nome; a.style.display = 'none';
    document.body.appendChild(a); clicar.call(a); setTimeout(() => a.remove(), 1000);
  }

  function capturar(a) {
    const nome = a.getAttribute('download') || '';
    if (!ARQ.test(nome) || !a.href) return false;
    const id = ++seq;
    const p = { nome, href: a.href };
    pendentes.set(id, p);
    fetch(a.href, { credentials: 'include' }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then((conteudo) => {
        if (!/\^XA/i.test(conteudo)) throw new Error('sem ZPL');
        window.postMessage({ __etiqueta: 'arquivo', id, nome, conteudo }, location.origin);
        // sem resposta da extensão em 20 s (extensão recarregada, ponte fora): baixa como antes
        setTimeout(() => { if (pendentes.has(id)) { pendentes.delete(id); baixarComoAntes(p); } }, 20000);
      })
      .catch(() => { pendentes.delete(id); baixarComoAntes(p); });
    return true;
  }

  EventTarget.prototype.dispatchEvent = function (ev) {
    if (this instanceof HTMLAnchorElement && ev && ev.type === 'click' && this.hasAttribute('download') && capturar(this)) return true;
    return disparar.call(this, ev);
  };
  HTMLAnchorElement.prototype.click = function () {
    if (this.hasAttribute('download') && capturar(this)) return;
    return clicar.call(this);
  };

  // Gravador passivo (06/12/2026): o robô sem aba ainda não cria etiqueta. Quando a aba cria uma
  // ("Criar e imprimir etiqueta"), registra o corpo e a resposta das chamadas de envio para o robô
  // aprender o formato. Só observa: a chamada da página segue igual, e qualquer erro aqui é ignorado.
  // 15/12/2026: tirou "shipping/options" e as consultas de cálculo (milhares de linhas, 128 MB, sem nada a
  // aprender) e passou a gravar o corpo que vem num Request ou em URLSearchParams (o da criação vinha vazio).
  const ROTA_ENVIO = /\/api\/(v\d\/)?fulfillment\/(na\/)?(shipping\/(send_by_platform|send_by_seller)\/rts|package_view\/unit\/shipping\/(create_label|arrange_shipment)|shipping\/label\/status)/;
  const gravar = (url, corpo, resposta) => {
    try { window.postMessage({ __etiqueta: 'rede', url: String(url).slice(0, 300), corpo: String(corpo || '').slice(0, 20000), resposta: String(resposta || '').slice(0, 20000) }, location.origin); } catch (_) { /* nada */ }
  };
  try {
    const fetchOriginal = window.fetch;
    window.fetch = function (entrada, init) {
      const p = fetchOriginal.apply(this, arguments);
      try {
        const url = typeof entrada === 'string' ? entrada : (entrada && entrada.url) || '';
        if (ROTA_ENVIO.test(url)) {
          const b = init && init.body;
          const corpo = typeof b === 'string' ? Promise.resolve(b)
            : b instanceof URLSearchParams ? Promise.resolve(String(b))
              : (!b && entrada instanceof Request) ? entrada.clone().text().catch(() => '') : Promise.resolve('');
          Promise.all([corpo, p.then((r) => r.clone().text())]).then(([c, t]) => gravar(url, c, t)).catch(() => {});
        }
      } catch (_) { /* nada */ }
      return p;
    };
    const abrir = XMLHttpRequest.prototype.open;
    const enviar = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (metodo, url) { try { this.__etiquetaUrl = String(url || ''); } catch (_) { /* nada */ } return abrir.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (corpo) {
      try {
        if (ROTA_ENVIO.test(this.__etiquetaUrl || '')) {
          const url = this.__etiquetaUrl;
          this.addEventListener('loadend', () => { try { gravar(url, typeof corpo === 'string' ? corpo : '', typeof this.responseText === 'string' ? this.responseText : ''); } catch (_) { /* nada */ } });
        }
      } catch (_) { /* nada */ }
      return enviar.apply(this, arguments);
    };
  } catch (_) { /* nada */ }

  // resposta da extensão: ok = a ponte recebeu; senão baixa como antes
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.__etiqueta !== 'resposta') return;
    for (const id of d.ids || []) {
      const p = pendentes.get(id); if (!p) continue;
      pendentes.delete(id);
      if (!d.ok) baixarComoAntes(p);
    }
  });
})();
