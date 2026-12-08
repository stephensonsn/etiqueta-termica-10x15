#!/usr/bin/env node
// Pedidos de amanhã na separação de hoje (08/12/2026).
// Uso:
//   node scripts/pedidos-amanha.js --ml <vendas-ml.xlsx> [--tiktok <para-enviar-tiktok.xlsx>] [--dia AAAA-MM-DD]
//                                  [--imprimir] [--forcar] [--conferir]
// - Lê as planilhas (relatório de vendas do ML e "Para enviar" do TikTok) e escolhe os pedidos do dia
//   (padrão: amanhã, fuso de São Paulo). Não muda o lote da Separação, a fila, a pausa nem nada no ML.
// - Mostra e grava a lista de separação em logs/pedidos-amanha-<dia>.md e o checklist A4 em
//   logs/pedidos-amanha-<dia>.pdf (mesmo layout da Separação, por separacao/lista_dia.py).
// - --imprimir: manda o checklist para a impressora de folha escolhida na ponte. Rodar de novo com a mesma
//   seleção não imprime outra vez (estado em logs/pedidos-amanha.json); --forcar imprime mesmo assim.
// - --conferir: pergunta à ponte quais etiquetas desses envios já saíram (só leitura).
// - Etiqueta do ML "estará pronta amanhã" fica bloqueada pelo próprio ML até a data; o script não tenta baixá-la.
// - Log com data e hora em logs/pedidos-amanha-<hoje>.log; prazo pelo volume (30 s + 2 s por pedido, até
//   10 min); até 3 tentativas com espera de 2, 4 e 8 s nas chamadas à ponte.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFile, execFileSync } = require('child_process');
const pa = require('../src/pedidosAmanha');

const RAIZ = path.join(__dirname, '..');
const PORTA = Number(process.env.ETIQUETA_PORTA || 9100);
const args = process.argv.slice(2);
const arg = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] || '' : ''; };
const tem = (n) => args.includes(`--${n}`);

const pastaLog = process.env.PEDIDOS_AMANHA_LOGS || path.join(RAIZ, 'logs');
fs.mkdirSync(pastaLog, { recursive: true });
const arqLog = path.join(pastaLog, `pedidos-amanha-${pa.hojeSP()}.log`);
const arqEstado = path.join(pastaLog, 'pedidos-amanha.json');
const carimbo = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const log = (msg) => { const l = `${carimbo()} ${msg}`; console.log(l); fs.appendFileSync(arqLog, `${l}\n`); };

function pedir(metodo, rota, prazoMs) {
  return new Promise((ok, erro) => {
    const req = http.request({ host: '127.0.0.1', port: PORTA, path: rota, method: metodo, headers: { host: `127.0.0.1:${PORTA}` } }, (res) => {
      const partes = []; res.on('data', (d) => partes.push(d));
      res.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(partes).toString()); } catch (_) { /* texto */ } ok({ status: res.statusCode, json: j }); });
    });
    req.on('error', erro);
    req.setTimeout(prazoMs, () => req.destroy(new Error(`sem resposta em ${Math.round(prazoMs / 1000)} s`)));
    req.end();
  });
}
// até 3 tentativas, espera crescente (2, 4 s) em falha de rede ou 5xx
async function comTentativas(metodo, rota, prazoMs) {
  for (let t = 1; ; t++) {
    try {
      const r = await pedir(metodo, rota, prazoMs);
      if (r.status >= 500) throw new Error(`ponte respondeu ${r.status}`);
      return r;
    } catch (e) {
      if (t >= 3) throw e;
      const espera = Number(process.env.PEDIDOS_AMANHA_ESPERA_MS || 2000) * 2 ** (t - 1);
      log(`  ${rota}: tentativa ${t} falhou (${e.message}); nova tentativa em ${espera / 1000} s`);
      await new Promise((r) => setTimeout(r, espera));
    }
  }
}

function acharPython() {
  for (const c of require('../src/plataforma').pythons(path.join(RAIZ, 'separacao'))) {
    if (!c || !fs.existsSync(c)) continue;
    try { execFileSync(c, ['-c', 'import reportlab'], { timeout: 20000, stdio: 'ignore' }); return c; } catch (_) { /* próximo */ }
  }
  throw new Error('não achei um Python com ReportLab para gerar o checklist (veja separacao/README.md)');
}
function gerarPdf(itens, prazoMs) {
  return new Promise((ok, erro) => {
    const p = execFile(acharPython(), [path.join(RAIZ, 'separacao', 'lista_dia.py')], { encoding: 'buffer', timeout: prazoMs, maxBuffer: 64 * 1024 * 1024 }, (e, saida, err) => {
      if (e) return erro(new Error(`checklist não gerado: ${e.killed ? 'passou do prazo' : String(err || e.message).trim().split('\n').pop()}`));
      ok(saida);
    });
    p.stdin.end(JSON.stringify(itens));
  });
}
const lerEstado = () => { try { return JSON.parse(fs.readFileSync(arqEstado, 'utf8')); } catch (_) { return {}; } };
function gravarEstado(e) { const tmp = `${arqEstado}.tmp`; fs.writeFileSync(tmp, JSON.stringify(e, null, 2)); fs.renameSync(tmp, arqEstado); }

(async () => {
  const arqMl = arg('ml'); const arqTt = arg('tiktok');
  if (!arqMl && !arqTt) { console.error('use --ml <relatório de vendas do ML .xlsx> e/ou --tiktok <Para enviar do TikTok .xlsx>'); process.exit(2); }
  const dia = arg('dia') || pa.amanhaSP();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new Error('--dia no formato AAAA-MM-DD');
  log(`início: pedidos de ${dia}${tem('imprimir') ? ', com impressão do checklist' : ''}${tem('conferir') ? ', conferindo a fila' : ''}`);

  let itens = []; const fora = [];
  if (arqMl) {
    const ml = pa.lerMl(pa.lerXlsx(fs.readFileSync(arqMl)), path.basename(arqMl));
    const doDia = pa.doDia(ml.itens, dia);
    itens.push(...doDia);
    fora.push(...ml.itens.filter((i) => !doDia.includes(i)).map((i) => ({ ...i, motivo: i.status })), ...ml.fora.map((i) => ({ ...i, motivo: i.motivo })));
    log(`ML (relatório de ${ml.base}): ${doDia.length} pedido(s) para ${dia}; ${ml.itens.length - doDia.length} de outras datas; ${ml.fora.length} fora (reclamação, cancelado, enviado)`);
  }
  if (arqTt) {
    const tt = pa.lerTiktok(pa.lerXlsx(fs.readFileSync(arqTt)));
    itens.push(...tt.itens);
    fora.push(...tt.fora);
    log(`TikTok: ${tt.itens.length} item(ns) em "Para enviar"${tt.fora.length ? `, ${tt.fora.length} cancelado(s)` : ''}`);
  }
  if (!itens.length) { log(`nenhum pedido para ${dia}; nada a separar`); return; }

  const prazo = pa.prazoPorVolume(itens.length);
  const fim = Date.now() + prazo;
  const resta = () => Math.max(5000, fim - Date.now());
  // passou do prazo: para sem gravar nada (o estado só muda depois da impressão confirmada)
  setTimeout(() => { log(`prazo de ${Math.round(prazo / 1000)} s esgotado; parei sem marcar nada. Rode de novo.`); process.exit(1); }, prazo + 5000).unref();

  let conferencia = null;
  if (tem('conferir')) {
    const [m, t] = [await comTentativas('GET', '/api/ml/impressos', Math.min(20000, resta())), await comTentativas('GET', '/api/tiktok/impressos', Math.min(20000, resta()))];
    conferencia = new Set([...((m.json && m.json.envios) || []), ...((t.json && t.json.rastreios) || []), ...((t.json && t.json.naFila) || [])].map(String));
    const feitas = itens.filter((i) => conferencia.has(String(i.code))).length;
    log(`conferência: ${feitas} de ${itens.length} etiqueta(s) já saíram na ponte`);
  }

  const md = pa.relatorio({ dia, itens, fora, conferencia });
  const arqMd = path.join(pastaLog, `pedidos-amanha-${dia}.md`);
  fs.writeFileSync(arqMd, md);
  console.log(`\n${md}`);
  for (const i of itens.filter((x) => x.etiquetaBloqueada)) log(`  ML ${i.order} (envio ${i.code}): etiqueta bloqueada pelo ML até ${dia}; não é baixada hoje`);

  const pdf = await gerarPdf(itens, resta());
  const arqPdf = path.join(pastaLog, `pedidos-amanha-${dia}.pdf`);
  fs.writeFileSync(arqPdf, pdf);
  log(`lista em ${arqMd}; checklist A4 em ${arqPdf}`);

  if (tem('imprimir')) {
    const hash = pa.assinatura(itens);
    const estado = lerEstado();
    if (pa.jaImpresso(estado, dia, hash) && !tem('forcar')) { log(`checklist de ${dia} com estes mesmos pedidos já foi impresso; nada a fazer (use --forcar para imprimir de novo)`); return; }
    const r = await comTentativas('GET', '/api/folha/impressoras', Math.min(20000, resta()));
    const fila = (r.json && r.json.escolhida) || '';
    if (!fila) throw new Error('nenhuma impressora de folha escolhida na ponte (Separação > Imprimir)');
    const feito = await require('../src/folha').imprimirPdf(pdf, fila, 'longo');
    gravarEstado(pa.marcarImpresso(estado, dia, hash, { fila, trabalho: feito.trabalho || '' }));
    log(`checklist enviado para ${fila} (${feito.trabalho || 'sem número'}): ${feito.situacao}`);
  }
  log(`fim: ${itens.length} pedido(s) para ${dia} em ${Math.round((prazo - (fim - Date.now())) / 1000)} s`);
})().catch((e) => { log(`erro: ${e.message}`); process.exit(1); });
