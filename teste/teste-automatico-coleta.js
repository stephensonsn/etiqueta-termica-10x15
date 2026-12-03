// Pedidos > Para enviar sem filtro (02/12/2026): a automação abria a lista com o filtro
// "Aguardando envio"; o TikTok guarda esse filtro no navegador e o reaplicava nas abas da pessoa,
// que não via o pedido em "Aguardando coleta". A lista agora é sem filtro, a memória do filtro é
// limpa, só "Aguardando envio" recebe NF-e/etiqueta nova e o "Aguardando coleta" de hoje/ontem que
// não saiu na térmica entra na conferência para imprimir.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { criar, el } = require('./ambiente-extensao');

const fonte = fs.readFileSync(path.join(__dirname, '..', 'extensao-chrome', 'automatico.js'), 'utf8');
const fundo = fs.readFileSync(path.join(__dirname, '..', 'extensao-chrome', 'background.js'), 'utf8');

const a = criar();
const f = a.f;
assert.ok(!/order_status/.test(f.URL_PEDIDOS), 'lista de pedidos sem filtro de status');
assert.ok(/tab=to_ship/.test(f.URL_PEDIDOS), 'aba Para enviar');
assert.ok(!/order_status(\[\]|%5B%5D)=1/.test(fundo), 'a aba aberta pelo background também sem filtro');
// toda ida para a lista limpa a memória do filtro do TikTok
assert.ok(!/location\.href = URL_PEDIDOS/.test(fonte.replace(/const irPedidos[^\n]*/, '')), 'nenhuma ida à lista sem limpar o filtro');
assert.ok(/filter_settings_storage_key/.test(fonte), 'limpa filter_settings_storage_key');

const coleta = el('div', '', [el('input'), el('span', '587534721474660309'), el('span', 'Hoje às 16:02:39'), el('span', 'Aguardando coleta'), el('span', '1 NF-e')]);
const envio = el('div', '', [el('input'), el('span', '587534721474660310'), el('span', 'Hoje às 16:10:00'), el('span', 'Aguardando envio'), el('span', '1 NF-e')]);
const antigo = el('div', '', [el('input'), el('span', '587534721474660311'), el('span', '25/11/2026 10:00'), el('span', 'Aguardando coleta'), el('span', '1 NF-e')]);
assert.strictEqual(f.aguardandoColeta(coleta), true);
assert.strictEqual(f.aguardandoColeta(envio), false);
assert.strictEqual(f.recente(coleta), true, 'pedido de hoje entra na conferência');
assert.strictEqual(f.recente(antigo), false, 'pedido antigo em coleta não é reimpresso');
// etiqueta nova e NF-e só para "Aguardando envio"
assert.ok(/prontos = linhasDePedido\(\)\.filter\(\(i\) => !aguardandoColeta/.test(fonte), 'criar etiqueta só em Aguardando envio');
assert.ok(/const linhas = linhasDePedido\(\)\.filter\(\(i\) => !aguardandoColeta/.test(fonte), 'NF-e só em Aguardando envio');

console.log('ok TikTok Para enviar sem filtro: coleta conferida com a ponte, etiqueta nova só em Aguardando envio');
