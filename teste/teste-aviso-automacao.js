// Aviso na aba da automação (extensao-chrome/aviso-automacao.js, 15/12/2026): só aparece para clique ou
// tecla da pessoa (isTrusted) e só na aba que o background diz ser a da automação; os cliques da própria
// automação e os do quadro da extensão passam. Os três botões fazem o que dizem. DOM mínimo falso.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const codigo = fs.readFileSync(path.join(__dirname, '..', 'extensao-chrome', 'aviso-automacao.js'), 'utf8');

function montar({ hostname = 'vendedores.mercadolivre.com.br', resposta = {} } = {}) {
  const enviados = [];
  const corpo = { filhos: [], appendChild(n) { this.filhos.push(n); n.parentNode = this; }, removeChild(n) { this.filhos = this.filhos.filter((x) => x !== n); n.parentNode = null; } };
  const elementos = {};
  const document = {
    body: corpo, documentElement: corpo,
    createElement: () => ({
      atributos: {}, parentNode: null,
      setAttribute(k, v) { this.atributos[k] = v; }, hasAttribute(k) { return k in this.atributos; },
      attachShadow: () => ({ set innerHTML(_) { /* desenho */ }, querySelector: (s) => (elementos[s] = elementos[s] || { style: {}, textContent: '', focus() {} }) }),
    }),
    addEventListener() {}, visibilityState: 'visible', hasFocus: () => true,
  };
  const chrome = {
    runtime: {
      lastError: null,
      sendMessage: (msg, cb) => { enviados.push(msg); setTimeout(() => cb(typeof resposta[msg.tipo] === 'function' ? resposta[msg.tipo](msg) : resposta[msg.tipo]), 0); },
      onMessage: { addListener() {} },
    },
  };
  const ctx = { __TESTE__: true, window: { top: null, addEventListener() {} }, document, location: { hostname, href: `https://${hostname}/vendas/omni/lista?filters=TAB_TODAY` }, chrome, setInterval() {}, Promise };
  ctx.window.top = ctx.window;
  ctx.globalThis = ctx;
  vm.runInNewContext(codigo, ctx);
  return { a: ctx.__aviso, enviados, corpo, elementos };
}
const evento = (o) => { const e = { type: 'pointerdown', isTrusted: true, composedPath: () => [], parado: false, preventDefault() { this.parado = true; }, stopImmediatePropagation() {}, ...o }; return e; };

(async () => {
  // aba comum (não é a da automação): nunca para nada, nunca mostra aviso
  let m = montar({ resposta: { souAuto: { sou: false } } });
  await m.a.conferir();
  let e = evento();
  m.a.aoEvento(e);
  assert.deepStrictEqual([e.parado, m.a.estado().aberto, m.corpo.filhos.length], [false, false, 0], 'aba comum: nada acontece');

  // aba da automação: clique da pessoa para e abre o aviso; clique da automação (isTrusted falso) passa
  m = montar({ resposta: { souAuto: { sou: true } } });
  await m.a.conferir();
  e = evento({ isTrusted: false });
  m.a.aoEvento(e);
  assert.deepStrictEqual([e.parado, m.a.estado().aberto], [false, false], 'clique da automação passa');
  e = evento();
  m.a.aoEvento(e);
  assert.deepStrictEqual([e.parado, m.a.estado().aberto, m.corpo.filhos.length], [true, true, 1], 'clique da pessoa para e mostra o aviso');
  // o click que vem depois do pointerdown também para, sem montar outro aviso
  e = evento({ type: 'click' });
  m.a.aoEvento(e);
  assert.deepStrictEqual([e.parado, m.corpo.filhos.length], [true, 1], 'um aviso só');
  // clique dentro do aviso passa
  const dentro = m.corpo.filhos[0];
  e = evento({ composedPath: () => [{}, dentro] });
  assert.strictEqual(m.a.deveParar(e), false, 'botões do aviso funcionam');
  // quadro da extensão (data-etiqueta-ui) passa
  e = evento({ composedPath: () => [{ hasAttribute: (k) => k === 'data-etiqueta-ui' }] });
  assert.strictEqual(m.a.deveParar(e), false, 'quadro da extensão funciona');
  // atalho do navegador (Cmd/Ctrl) passa
  assert.strictEqual(m.a.deveParar(evento({ type: 'keydown', key: 't', metaKey: true })), false, 'atalho passa');
  assert.strictEqual(m.a.deveParar(evento({ type: 'keydown', key: 'a' })), true, 'tecla na página para');

  // "Só olhar": fecha; o próximo clique pergunta de novo
  m.a.fechar();
  assert.deepStrictEqual([m.a.estado().aberto, m.corpo.filhos.length], [false, 0], 'só olhar fecha');
  m.a.aoEvento(evento());
  assert.strictEqual(m.a.estado().aberto, true, 'pergunta de novo no próximo clique');
  // Escape fecha
  m.a.aoEvento(evento({ type: 'keydown', key: 'Escape' }));
  assert.strictEqual(m.a.estado().aberto, false, 'Escape fecha');

  // "Abrir nova guia": pede ao background a mesma página e fecha o aviso
  m = montar({ resposta: { souAuto: { sou: true }, abrirLivre: { ok: true, id: 5 } } });
  await m.a.conferir(); m.a.mostrar();
  await m.a.abrirNova();
  const pedido = m.enviados.find((x) => x.tipo === 'abrirLivre');
  assert.ok(pedido && /vendedores\.mercadolivre\.com\.br\/vendas\/omni\/lista/.test(pedido.url), 'abre a mesma página');
  assert.strictEqual(m.a.estado().aberto, false, 'aviso fecha');

  // "Interromper": pede a loja certa; depois disso a aba deixa de ser da automação e nada mais para
  m = montar({ hostname: 'seller-br.tiktok.com', resposta: { souAuto: { sou: true }, interromper: { ok: true } } });
  await m.a.conferir(); m.a.mostrar();
  await m.a.interromper();
  assert.strictEqual(JSON.stringify(m.enviados.find((x) => x.tipo === 'interromper')), JSON.stringify({ tipo: 'interromper', loja: 'tiktok' }), 'interrompe o TikTok');
  assert.ok(/desligada/.test(m.elementos['[data-texto]'].textContent) && m.elementos['[data-botoes]'].style.display === 'none', 'mostra que desligou');
  assert.strictEqual(m.a.deveParar(evento()), false, 'depois de interromper, a aba fica livre');
  // ponte fora: diz o que fazer
  m = montar({ hostname: 'seller.shopee.com.br', resposta: { souAuto: { sou: true }, interromper: { ok: false } } });
  await m.a.conferir(); m.a.mostrar();
  await m.a.interromper();
  assert.deepStrictEqual([m.a.LOJA, /Configurações/.test(m.elementos['[data-texto]'].textContent)], ['shopee', true], 'sem ponte: orienta pelo app');

  console.log('ok aviso da aba da automação: só clique da pessoa, só na aba da automação, três escolhas');
})().catch((e) => { console.error(e); process.exit(1); });
