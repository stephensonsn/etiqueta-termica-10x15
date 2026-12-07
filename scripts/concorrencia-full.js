#!/usr/bin/env node
// Ficha de concorrência do Mercado Livre Full, pela ponte local (API oficial, conta conectada).
// Uso:
//   node scripts/concorrencia-full.js --envio 84249994      (cada produto do envio)
//   node scripts/concorrencia-full.js --ean 7899958262010
//   node scripts/concorrencia-full.js --item MLB123456789 [--forcar]
// - log com data e hora em logs/concorrencia-full-AAAA-MM-DD.log
// - prazo pelo volume: 30 s + 20 s por produto, até 15 min
// - nova tentativa com espera crescente (2, 4, 8 s) em falha de rede/servidor; até 3 tentativas
// - rodar de novo não refaz o que está no cache de 24 h da ponte (use --forcar para refazer)
// - sem conta conectada a ponte responde 409: o script para e diz o que fazer
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const PORTA = Number(process.env.ETIQUETA_PORTA || 9100);
const args = process.argv.slice(2);
const arg = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : ''; };
const forcar = args.includes('--forcar');

const pastaLog = path.join(__dirname, '..', 'logs');
fs.mkdirSync(pastaLog, { recursive: true });
const arqLog = path.join(pastaLog, `concorrencia-full-${new Date().toISOString().slice(0, 10)}.log`);
const log = (msg) => { const l = `${new Date().toISOString()} ${msg}`; console.log(l); fs.appendFileSync(arqLog, `${l}\n`); };

function pedir(rota, prazoMs) {
  return new Promise((ok, erro) => {
    const req = http.get({ host: '127.0.0.1', port: PORTA, path: rota, headers: { host: `127.0.0.1:${PORTA}` } }, (res) => {
      const partes = []; res.on('data', (d) => partes.push(d));
      res.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(partes).toString()); } catch (_) { /* texto */ } ok({ status: res.statusCode, json: j }); });
    });
    req.on('error', erro);
    req.setTimeout(prazoMs, () => req.destroy(new Error(`sem resposta em ${Math.round(prazoMs / 1000)} s`)));
  });
}

async function comTentativas(rota, prazoMs) {
  for (let t = 1; ; t++) {
    try {
      const r = await pedir(rota, prazoMs);
      if (r.status >= 500 && t < 3) throw new Error(`ponte respondeu ${r.status}`);
      return r;
    } catch (e) {
      if (t >= 3) throw e;
      const espera = 2000 * 2 ** (t - 1);
      log(`  tentativa ${t} falhou (${e.message}); nova tentativa em ${espera / 1000} s`);
      await new Promise((r) => setTimeout(r, espera));
    }
  }
}

(async () => {
  let alvos = [];
  if (arg('envio')) {
    const r = await comTentativas(`/api/full/envio?id=${encodeURIComponent(arg('envio'))}`, 20000);
    if (r.status !== 200) throw new Error((r.json && r.json.erro) || `envio ${arg('envio')} não encontrado`);
    alvos = r.json.envio.itens.map((i) => ({ ean: i.ean || '', titulo: i.titulo || '', rotulo: i.codigoMl }));
  } else if (arg('ean') || arg('item')) alvos = [{ ean: arg('ean'), item: arg('item'), rotulo: arg('ean') || arg('item') }];
  else { console.error('use --envio <frete>, --ean <código> ou --item <MLB...>'); process.exit(2); }

  const prazoTotal = Math.min(15 * 60e3, 30e3 + 20e3 * alvos.length);
  const fim = Date.now() + prazoTotal;
  log(`início: ${alvos.length} produto(s), prazo ${Math.round(prazoTotal / 1000)} s${forcar ? ', refazendo o cache' : ''}`);
  const saida = [];
  for (const a of alvos) {
    if (Date.now() > fim) { log(`prazo esgotado; faltaram ${alvos.length - saida.length} produto(s). Rode de novo: o que já saiu está no cache.`); process.exitCode = 1; break; }
    const q = new URLSearchParams({ ean: a.ean || '', item: a.item || '', titulo: a.titulo || '', ...(forcar ? { forcar: '1' } : {}) });
    const r = await comTentativas(`/api/full/concorrencia?${q}`, Math.min(60000, fim - Date.now()));
    if (r.status === 409) { log('a conta do Mercado Livre não está conectada: abra o painel da ponte > Mercado Livre > Conectar e rode de novo'); process.exitCode = 3; return; }
    if (r.status !== 200) { log(`  ${a.rotulo}: ${(r.json && r.json.erro) || r.status}`); saida.push(null); continue; }
    const f = r.json;
    saida.push(f);
    log(`  ${a.rotulo}: ${f.concorrentes.length} concorrente(s), ${f.concorrentes.filter((c) => c.full).length} no Full${f.doCache ? ' (cache)' : ''}`);
    for (const c of f.concorrentes) log(`    ${c.full ? 'FULL' : '    '} R$ ${Number(c.preco || 0).toFixed(2).replace('.', ',')} · EAN ${c.ean || '-'} · ${c.preenchidos}/${c.totalCampos} campos · ${c.titulo}`);
    if (f.faltaNoMeu.length) log(`    falta no meu: ${f.faltaNoMeu.map((x) => x.campo).join(', ')}`);
    const faltam = f.palavrasChave.filter((p) => !p.noMeu).map((p) => p.palavra);
    if (faltam.length) log(`    palavras dos concorrentes que faltam no meu título: ${faltam.slice(0, 10).join(', ')}`);
  }
  log(`fim: ${saida.filter(Boolean).length} ficha(s) de ${alvos.length}`);
})().catch((e) => { log(`erro: ${e.message}`); process.exit(1); });
