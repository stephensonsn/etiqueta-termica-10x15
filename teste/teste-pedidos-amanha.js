// Pedidos de amanhã na separação de hoje (08/12/2026): leitura das planilhas, escolha do dia, lista por
// produto, prazo pelo volume, impressão do checklist uma vez só e nova tentativa quando a ponte falha.
// Planilhas sintéticas montadas aqui (nada de dado real).
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile } = require('child_process');
const pa = require('../src/pedidosAmanha');

// ---------- zip "stored" mínimo para montar um .xlsx ----------
const TAB = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = TAB[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zipar(arquivos) {
  const locais = []; const centrais = []; let pos = 0;
  for (const [nome, txt] of Object.entries(arquivos)) {
    const n = Buffer.from(nome); const d = Buffer.from(txt); const crc = crc32(d);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc, 14); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(d.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(pos, 42);
    locais.push(l, n, d); centrais.push(c, n); pos += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(centrais);
  const fim = Buffer.alloc(22); fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(centrais.length / 2, 8); fim.writeUInt16LE(centrais.length / 2, 10); fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(pos, 16);
  return Buffer.concat([...locais, cd, fim]);
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const letra = (i) => String.fromCharCode(65 + i);
// matriz -> xlsx com sharedStrings (como o ML)
function xlsxMl(linhas) {
  const strs = []; const idx = (s) => { let i = strs.indexOf(s); if (i < 0) { strs.push(s); i = strs.length - 1; } return i; };
  const rows = linhas.map((l, r) => `<row r="${r + 1}">${l.map((v, c) => (v === '' ? '' : `<c r="${letra(c)}${r + 1}" t="s"><v>${idx(v)}</v></c>`)).join('')}</row>`).join('');
  return zipar({ 'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>`, 'xl/sharedStrings.xml': `<sst>${strs.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>` });
}
// matriz -> xlsx com uma <row> por célula e t="str" (como o TikTok)
function xlsxTiktok(linhas) {
  const rows = linhas.flatMap((l, r) => l.map((v, c) => `<row r="${r + 1}"><c r="${letra(c)}${r + 1}" t="str"><v>${esc(v)}</v></c></row>`)).join('');
  return zipar({ 'xl/worksheets/sheet2.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>` });
}

const CAB_ML = ['N.º de venda', 'Estado', 'Descrição do status', 'Pacote de diversos produtos', 'Unidades', 'SKU', '# de anúncio', 'Título do anúncio', 'Variação', 'Comprador', 'Identificador do envio'];
const ML = [
  ['Status das suas vendas em 8 de dezembro de 2026, às 18:39 hs.'],
  CAB_ML,
  ['1001', 'Para enviar amanhã', 'O comprador escolheu um envio padrão, e a etiqueta estará pronta amanhã.', 'Não', '2', 'SKU-A', 'MLB1', 'Bola azul', 'Cor : Azul', 'Ana', '40000000001'],
  ['1002', 'Para enviar amanhã', 'Para organizar os envios, você poderá imprimir a etiqueta amanhã.', 'Não', '1', 'SKU-A', 'MLB1', 'Bola azul', 'Cor : Azul', 'Bia', '40000000002'],
  ['1003', 'Para enviar no dia 14 de dezembro', 'a etiqueta estará pronta no dia 14 de dezembro.', 'Não', '1', 'SKU-B', 'MLB2', 'Carrinho', '', 'Caio', '40000000003'],
  ['1004', 'Reclamação com devolução habilitada', 'Avisamos a pessoa', 'Não', '1', 'SKU-A', 'MLB1', 'Bola azul', 'Cor : Azul', 'Davi', '40000000004'],
  ['2000', 'Pacote de 2 produtos', 'a etiqueta estará pronta amanhã.', '', '', '', '', '', '', 'Eva', '40000000005'],
  ['2001', 'Para enviar amanhã', '', 'Sim', '1', '', 'MLB3', 'Urso', 'Cor : Rosa | Tam : P', '', ''],
  ['2002', 'Para enviar amanhã', '', 'Sim', '1', 'SKU-C', 'MLB4', 'Pato', '', '', ''],
];
const TT = [
  ['Order ID', 'Order Status', 'Seller SKU', 'SKU ID', 'Product Name', 'Variation', 'Quantity', 'Cancel By', 'Tracking ID', 'Recipient'],
  ['Platform unique order ID.', '', '', '', '', '', '', '', '', ''],
  ['587000000000000001', 'A ser enviado', 'TT-1', '17000001', 'Squishy LED & glitter', 'Padrão', '2', '', '3320000000001', 'Rita'],
  ['587000000000000002', 'A ser enviado', 'TT-1', '17000001', 'Squishy LED & glitter', 'Padrão', '1', '', '3320000000002', 'Rui'],
  ['587000000000000003', 'A ser enviado', 'TT-2', '17000002', 'Escavadeira', 'Padrão', '1', 'Comprador', '3320000000003', 'Sol'],
];

(async () => {
  // leitura do xlsx: sharedStrings, entidades e linhas repetidas do TikTok juntadas
  const lm = pa.lerXlsx(xlsxMl(ML));
  assert.strictEqual(lm[1][0], 'N.º de venda');
  const lt = pa.lerXlsx(xlsxTiktok(TT));
  assert.strictEqual(lt.length, TT.length);
  assert.deepStrictEqual(lt[0], TT[0]);
  assert.strictEqual(lt[2][4], 'Squishy LED & glitter');
  console.log('ok leitura do xlsx (ML com sharedStrings, TikTok com uma linha por célula)');

  // prazo como o pedidos.py
  assert.deepStrictEqual(pa.prazoDespacho('Para enviar amanhã', '2026-12-08'), { data: '2026-12-09', atrasado: false });
  assert.deepStrictEqual(pa.prazoDespacho('Para enviar no dia 14 de dezembro', '2026-12-08'), { data: '2026-12-14', atrasado: false });
  assert.deepStrictEqual(pa.prazoDespacho('Para enviar no dia 2 de janeiro', '2026-12-30'), { data: '2027-01-02', atrasado: false });
  assert.deepStrictEqual(pa.prazoDespacho('Está atrasado 2 dias', '2026-12-08'), { data: '2026-12-08', atrasado: true });
  assert.strictEqual(pa.amanhaSP(new Date('2026-12-08T23:30:00-03:00')), '2026-12-09');
  console.log('ok prazo de despacho e amanhã no fuso de São Paulo');

  // ML: só os de amanhã; reclamação fora; pacote herda envio e comprador; bloqueio reconhecido
  const ml = pa.lerMl(lm, 'qualquer.xlsx', '2026-01-01');
  assert.strictEqual(ml.base, '2026-12-08');
  const dia = pa.doDia(ml.itens, '2026-12-09');
  assert.deepStrictEqual(dia.map((i) => i.order), ['1001', '1002', '2001', '2002']);
  assert.ok(dia.every((i) => i.etiquetaBloqueada));
  assert.strictEqual(dia[2].code, '40000000005'); assert.strictEqual(dia[2].buyer, 'Eva'); assert.strictEqual(dia[2].package, '2000');
  assert.deepStrictEqual(ml.fora.map((i) => i.order), ['1004']);
  console.log('ok ML: pedidos de amanhã, pacote e reclamação fora');

  // TikTok: linha de explicação pulada, cancelado fora
  const tt = pa.lerTiktok(lt);
  assert.deepStrictEqual(tt.itens.map((i) => i.order), ['587000000000000001', '587000000000000002']);
  assert.deepStrictEqual(tt.fora.map((i) => i.order), ['587000000000000003']);
  console.log('ok TikTok: explicação pulada e cancelado fora');

  // lista por produto: SKU + variação somados
  const lista = pa.listaSeparacao([...dia, ...tt.itens]);
  const bola = lista.find((g) => g.sku === 'SKU-A');
  assert.strictEqual(bola.quantidade, 3); assert.deepStrictEqual(bola.pedidos, ['1001', '1002']);
  assert.strictEqual(lista.find((g) => g.sku === 'TT-1').quantidade, 3);
  const md = pa.relatorio({ dia: '2026-12-09', itens: [...dia, ...tt.itens], fora: ml.fora });
  assert.ok(md.includes('Cor : Rosa / Tam : P'), 'a barra da variação não quebra a tabela');
  assert.ok(md.includes('bloqueada pelo Mercado Livre até 09/12'));
  console.log('ok lista de separação por produto e relatório');

  // prazo pelo volume e idempotência
  assert.strictEqual(pa.prazoPorVolume(0), 30000);
  assert.strictEqual(pa.prazoPorVolume(10), 50000);
  assert.strictEqual(pa.prazoPorVolume(100000), 600000);
  const h = pa.assinatura(dia);
  assert.strictEqual(h, pa.assinatura([...dia].reverse()), 'ordem não muda a assinatura');
  const est = pa.marcarImpresso({}, '2026-12-09', h);
  assert.ok(pa.jaImpresso(est, '2026-12-09', h));
  assert.ok(!pa.jaImpresso(est, '2026-12-09', pa.assinatura(dia.slice(1))));
  console.log('ok prazo pelo volume e assinatura da impressão');

  // script de ponta a ponta: ponte falsa (503 na 1ª vez), impressão só uma vez
  let python = null;
  try { python = require('../src/plataforma').pythons(path.join(__dirname, '..', 'separacao')).find((c) => c && fs.existsSync(c) && require('child_process').spawnSync(c, ['-c', 'import reportlab'], { timeout: 20000 }).status === 0); } catch (_) { /* sem python */ }
  if (!python) { console.log('pulado: script de ponta a ponta (sem Python com ReportLab)'); return; }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pedidos-amanha-'));
  try {
    const arqMl = path.join(base, 'ml.xlsx'); fs.writeFileSync(arqMl, xlsxMl(ML));
    const arqTt = path.join(base, 'tt.xlsx'); fs.writeFileSync(arqTt, xlsxTiktok(TT));
    const saida = path.join(base, 'saida'); fs.mkdirSync(saida);
    let chamadas = 0;
    const ponte = http.createServer((req, res) => {
      if (req.url === '/api/folha/impressoras') { chamadas++; if (chamadas === 1) { res.writeHead(503); return res.end(); } }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.url === '/api/folha/impressoras' ? { filas: ['HP_Teste'], escolhida: 'HP_Teste' } : { envios: ['40000000001'], rastreios: [], naFila: [] }));
    });
    await new Promise((ok) => ponte.listen(0, '127.0.0.1', ok));
    const rodar = (extra) => new Promise((ok) => execFile(process.execPath, [path.join(__dirname, '..', 'scripts', 'pedidos-amanha.js'), '--ml', arqMl, '--tiktok', arqTt, '--dia', '2026-12-09', ...extra],
      { env: { ...process.env, ETIQUETA_PORTA: String(ponte.address().port), ETIQUETA_SAIDA_TESTE: saida, PEDIDOS_AMANHA_LOGS: base, PEDIDOS_AMANHA_ESPERA_MS: '50', SEPARACAO_PYTHON: python }, timeout: 120000 },
      (e, out, err) => ok({ codigo: e ? e.code : 0, out: String(out) + String(err) })));
    try {
      let r = await rodar(['--imprimir', '--conferir']);
      assert.strictEqual(r.codigo, 0, r.out);
      assert.match(r.out, /tentativa 1 falhou \(ponte respondeu 503\)/);
      assert.match(r.out, /conferência: 1 de 6 etiqueta/);
      assert.match(r.out, /checklist enviado para HP_Teste/);
      assert.strictEqual(fs.readdirSync(saida).filter((f) => f.endsWith('.pdf')).length, 1);
      assert.ok(fs.readFileSync(path.join(base, 'pedidos-amanha-2026-12-09.pdf')).subarray(0, 5).toString() === '%PDF-');
      r = await rodar(['--imprimir']);
      assert.strictEqual(r.codigo, 0, r.out);
      assert.match(r.out, /já foi impresso; nada a fazer/);
      assert.strictEqual(fs.readdirSync(saida).filter((f) => f.endsWith('.pdf')).length, 1, 'não imprime duas vezes');
      r = await rodar(['--imprimir', '--forcar']);
      assert.strictEqual(fs.readdirSync(saida).filter((f) => f.endsWith('.pdf')).length, 2, '--forcar imprime de novo');
      assert.ok(fs.readdirSync(base).some((f) => /^pedidos-amanha-\d{4}-\d{2}-\d{2}\.log$/.test(f)), 'log com data');
      console.log('ok script: nova tentativa na ponte, checklist impresso uma vez só, --forcar reimprime');
    } finally { ponte.close(); }
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
