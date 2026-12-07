// Mercado Livre Full (07/12/2026): lista de preparação, análise do EAN antes de etiquetar, etiqueta no
// modelo do ML (Code 128 do Código ML que volta lendo igual), conferência por volume e a ficha de
// concorrência pela API (simulada aqui). Tudo com dados inventados: nenhum PDF ou envio real entra no git.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const full = require('../src/full');
const mlFull = require('../src/mlFull');
const { paraTsplSku } = require('../src/etiqueta');
const { decodificarLarguras } = require('../src/code128');
const { subir } = require('./ponte-teste');

// dígito verificador GS1 para montar EANs de teste válidos
const comDv = (base) => { const d = [...base].reverse().map(Number); const s = d.reduce((a, n, i) => a + n * (i % 2 === 0 ? 3 : 1), 0); return base + ((10 - (s % 10)) % 10); };
const EAN_A = comDv('789100010010'), EAN_B = comDv('789100010020'), EAN_INTERNO = comDv('200000000001');

// texto no formato do pdftotext -layout da lista de preparação
function listaSintetica(itens, frete = '11112222') {
  const col = (a, b, c) => ` ${a.padEnd(62)}${b.padEnd(16)}${c}`;
  const linhas = [`${' '.repeat(100)}Frete #${frete}`, `${' '.repeat(80)}Produtos do envio: ${itens.length} | Total de unidades: ${itens.reduce((a, b) => a + b.un, 0)}`,
    'Lista de produtos e instruções de preparação', col('PRODUTO', 'UNIDADES', 'IDENTIFIÇÃO               INSTRUÇÕES DE PREPARAÇÃO')];
  for (const it of itens) {
    linhas.push(col(`Código ML: ${it.cod} Código universal:`, String(it.un), 'Etiquetagem'));
    linhas.push(col(`${it.ean || 'N/A'} SKU: ${it.sku || '-'}`, '', 'obrigatória'));
    linhas.push(col(it.titulo, '', ''));
  }
  return linhas.join('\n');
}

(async () => {
  // ---- EAN ----
  assert.ok(full.gtinValido(EAN_A), 'EAN-13 válido');
  assert.ok(!full.gtinValido(EAN_A.slice(0, 12) + ((Number(EAN_A[12]) + 1) % 10)), 'dígito verificador errado é recusado');
  assert.ok(full.gtinValido(comDv('1234567')), 'EAN-8 válido');
  console.log('ok EAN: dígito verificador GS1');

  // ---- Code 128 do Código ML: volta lendo igual, e o texto da TSPL troca B/C ----
  for (const c of ['BZZX75784', 'ABCD12345', 'QWER00001']) {
    const cod = full.codificar128(c);
    assert.strictEqual(decodificarLarguras(cod.larguras), c, `${c} decodifica igual`);
    assert.ok(full.provaDeLeitura(cod), `${c} passa a prova de leitura com a barra engordando`);
    assert.ok(cod.modulos * 2 <= 248, `${c} cabe em 35 mm com 0,25 mm por barra`);
  }
  assert.strictEqual(full.codificar128('BZZX75784').tspl, '!104BZZX7!0995784');
  console.log('ok Code 128 do Código ML: prova de leitura e caber em 35 mm');

  // ---- lista de preparação ----
  const texto = listaSintetica([
    { cod: 'AAAA11111', ean: EAN_A, sku: 'K-01', un: 3, titulo: 'Produto Teste Um Azul' },
    { cod: 'BBBB22222', ean: '', sku: '', un: 2, titulo: 'Produto Teste Dois Sem Codigo De Fabrica' },
    { cod: 'CCCC33333', ean: EAN_INTERNO, sku: '', un: 1, titulo: 'Produto Teste Tres' },
  ]);
  const lido = full.lerPreparacao(texto);
  assert.strictEqual(lido.frete, '11112222');
  assert.strictEqual(lido.itens.length, 3);
  assert.deepStrictEqual(lido.avisos, []);
  assert.deepStrictEqual(lido.itens.map((i) => [i.codigoMl, i.ean, i.sku, i.unidades]), [['AAAA11111', EAN_A, 'K-01', 3], ['BBBB22222', '', '', 2], ['CCCC33333', EAN_INTERNO, '', 1]]);
  assert.strictEqual(lido.itens[1].titulo, 'Produto Teste Dois Sem Codigo De Fabrica');
  const errado = full.lerPreparacao(texto.replace('Total de unidades: 6', 'Total de unidades: 9'));
  assert.ok(errado.avisos.some((a) => /9 unidades/.test(a)), 'avisa quando a soma não bate com o PDF');
  console.log('ok lista de preparação: frete, códigos, unidades e conferência do total');

  // ---- análise antes de etiquetar ----
  const an = full.analisar(lido, []);
  const nivel = Object.fromEntries(an.itens.map((i) => [i.codigoMl, i.nivel]));
  assert.strictEqual(nivel.AAAA11111, 'ok');
  assert.strictEqual(nivel.BBBB22222, 'alerta', 'sem EAN: etiqueta do ML obrigatória');
  assert.strictEqual(nivel.CCCC33333, 'alerta', 'EAN interno 2...: aviso');
  assert.ok(an.podeEtiquetar);
  const repetido = full.analisar({ itens: [{ ...lido.itens[0] }, { ...lido.itens[1], ean: EAN_A }] }, []);
  assert.ok(repetido.itens.every((i) => i.precisaEtiqueta), 'mesmo EAN em dois produtos: etiquetar todos');
  const vazio = full.analisar({ itens: [{ codigoMl: '', ean: '', sku: '', titulo: 'x', unidades: 1, identificacao: '' }] }, []);
  assert.strictEqual(vazio.itens[0].nivel, 'erro', 'sem etiqueta e sem EAN: o centro recusa (empty_identifier)');
  assert.ok(!vazio.podeEtiquetar);
  const dvErrado = full.analisar({ itens: [{ ...lido.itens[0], ean: EAN_B.slice(0, 12) + ((Number(EAN_B[12]) + 1) % 10) }] }, []);
  assert.strictEqual(dvErrado.itens[0].nivel, 'erro', 'EAN com dígito errado bloqueia (invalid_identifier)');
  const loja = full.analisar(lido, [{ sku: 'K-01', barcode: EAN_B }]);
  assert.strictEqual(loja.itens[0].nivel, 'alerta', 'EAN do estoque diferente do EAN do ML: aviso');
  console.log('ok análise: EAN válido, interno, repetido, vazio, errado e diferente do estoque');

  // ---- etiquetas no modelo do ML ----
  const { etiquetas } = full.etiquetas(lido, { sobraPct: 2 });
  assert.strictEqual(etiquetas.length, 4 + 3 + 2, '2% de sobra arredonda para cima por produto');
  assert.ok(etiquetas.every((e) => e.modelo === 'full'));
  const tspl = paraTsplSku([etiquetas[0], etiquetas[4], etiquetas[7]]).toString('latin1');
  assert.ok(tspl.includes('BARCODE 25,10,"128M",60,0,0,2,2,"!104AAAA!0991111!1001"') || /BARCODE \d+,10,"128M",60,0,0,2,2,"!104AAAA/.test(tspl), 'barras no topo');
  assert.ok(/TEXT \d+,76,"3",0,1,1,"AAAA11111"/.test(tspl), 'Código ML grande logo abaixo das barras');
  assert.ok(tspl.includes('"SKU: K-01"'), 'última linha "SKU: ..." como a do ML');
  assert.ok(tspl.includes('"Produto Teste Dois Sem Codigo De"') && tspl.includes('"Fabrica"'), 'título em 2 linhas, sem maiúsculas forçadas');
  const ordem = ['BARCODE', '"AAAA11111"', '"Produto Teste Um Azul"', '"SKU: K-01"'].map((x) => tspl.indexOf(x));
  assert.deepStrictEqual([...ordem].sort((a, b) => a - b), ordem, 'ordem da etiqueta do ML: barras, código, título, SKU');
  const sob = full.etiquetas(lido, { sobraPct: 0, quantidades: { AAAA11111: 1, BBBB22222: 0 } });
  assert.strictEqual(sob.etiquetas.length, 2, 'quantidade escolhida por produto vale mais que a sobra');
  console.log('ok etiqueta Full: modelo do ML, sobra e quantidade por produto');
  // rolo de 35 mm: aviso de margem branca; 40 mm: sem aviso
  assert.ok(full.etiquetas(lido, { sobraPct: 0, larguraMm: 35 }).avisos.length === 3, '35 mm avisa: o código fica sem margem branca');
  assert.strictEqual(full.etiquetas(lido, { sobraPct: 0, larguraMm: 40 }).avisos.length, 0);
  // folha 10 x 15 para recortar: 10 por folha, marcas nos cantos
  const folha = paraTsplSku(Array.from({ length: 12 }, () => etiquetas[0]), { larguraMm: 40, alturaMm: 25, folha: true }).toString('latin1');
  assert.ok(folha.includes('SIZE 100 mm,150 mm'));
  assert.strictEqual((folha.match(/PRINT 1,1/g) || []).length, 2, '12 etiquetas = 2 folhas');
  assert.strictEqual((folha.match(/BARCODE /g) || []).length, 12);
  assert.strictEqual((folha.match(/^BAR /gm) || []).length, 12 * 8, '4 cantos em L por etiqueta');
  const ys = [...folha.matchAll(/BARCODE \d+,(\d+),/g)].slice(0, 10).map((m) => Number(m[1]));
  assert.strictEqual(new Set(ys).size, 5, '5 linhas por folha');
  // folha com 46 x 30 (padrão): 2 colunas x 4 linhas, código em fonte 4, texto em fonte 2, linhas com folga
  const m46 = paraTsplSku(Array.from({ length: 9 }, () => etiquetas[0]), { larguraMm: 46, alturaMm: 30, folha: true }).toString('latin1');
  assert.strictEqual((m46.match(/PRINT 1,1/g) || []).length, 2, '9 etiquetas = 2 folhas de 8');
  assert.strictEqual(new Set([...m46.split('PRINT')[0].matchAll(/BARCODE (\d+),/g)].map((m) => m[1])).size, 2, '2 colunas');
  assert.ok(/TEXT \d+,\d+,"4",/.test(m46) && /TEXT \d+,\d+,"2",/.test(m46));
  const ys46 = [...new Set([...m46.split('PRINT')[0].split('BARCODE')[1].matchAll(/TEXT \d+,(\d+),"(\d)"/g)].map((m) => `${m[1]}:${m[2]}`))].map((x) => x.split(':').map(Number)).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ys46.length; i++) assert.ok(ys46[i][0] - ys46[i - 1][0] >= { 2: 20, 4: 32 }[ys46[i - 1][1]] + 4, 'folga entre as linhas (46 x 30)');
  // folha com 60 x 40: 3 por folha, barras de 3 pontos, letras maiores e sem linhas encostadas
  const g = paraTsplSku(Array.from({ length: 4 }, () => etiquetas[0]), { larguraMm: 60, alturaMm: 40, folha: true }).toString('latin1');
  assert.strictEqual((g.match(/PRINT 1,1/g) || []).length, 2, '4 etiquetas = 2 folhas de 3');
  assert.ok(/BARCODE \d+,\d+,"128M",100,0,0,3,3,/.test(g), 'barras de 3 pontos por módulo');
  assert.ok(/TEXT \d+,\d+,"4",/.test(g) && /TEXT \d+,\d+,"2",/.test(g), 'código em fonte 4, texto em fonte 2');
  const linhasY = [...new Set([...g.split('PRINT')[0].matchAll(/TEXT \d+,(\d+),"(\d)"/g)].map((m) => `${m[1]}:${m[2]}`))].map((x) => x.split(':').map(Number)).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < linhasY.length; i++) assert.ok(linhasY[i][0] - linhasY[i - 1][0] >= { 1: 12, 2: 20, 3: 24, 4: 32 }[linhasY[i - 1][1]] + 4, 'pelo menos 4 pontos entre uma linha e a outra');
  console.log('ok folha 10x15 para recortar (40 x 25 e 60 x 40) e aviso de rolo estreito');

  // ---- envio salvo, conferência e volumes ----
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'full-teste-'));
  try {
    const env = full.criar({ dados: base });
    const e1 = env.importar(lido);
    assert.strictEqual(e1.id, '11112222');
    assert.strictEqual(env.conferir(e1.id, 'aaaa11111').tipo, 'ok', 'lê o Código ML (maiúsculas ou não)');
    assert.strictEqual(env.conferir(e1.id, 'ZZZZ99999').tipo, 'fora', 'código de outro envio');
    assert.strictEqual(env.conferir(e1.id, EAN_A).tipo, 'sem-etiqueta', 'leu o EAN de fábrica: falta colar a etiqueta do ML');
    env.conferir(e1.id, 'AAAA11111');
    assert.strictEqual(env.conferir(e1.id, 'AAAA11111').tipo, 'completo');
    assert.strictEqual(env.conferir(e1.id, 'AAAA11111').tipo, 'sobra');
    const reimp = env.importar(lido); // mesmo frete de novo: não perde a conferência nem duplica
    assert.strictEqual(reimp.itens[0].conferido, 3);
    assert.strictEqual(env.listar().length, 1);
    const fechado = env.fecharVolume(e1.id);
    assert.strictEqual(fechado.volume.itens.AAAA11111, 3);
    assert.ok(/VOLUME 1/.test(fechado.etiqueta.cor) && !fechado.etiqueta.barcode, 'etiqueta de volume só texto (sem código de barras para não confundir o centro)');
    assert.throws(() => env.fecharVolume(e1.id), /vazio/);
    assert.strictEqual(env.conferir(e1.id, 'BBBB22222').volume, 2, 'depois de fechar, a próxima leitura vai para o volume 2');
    assert.strictEqual(env.desfazer(e1.id).desfeito, 'BBBB22222');
    assert.strictEqual(env.ler(e1.id).itens[1].conferido, 0);
    env.remover(e1.id);
    assert.strictEqual(env.listar().length, 0);
    assert.strictEqual(fs.readdirSync(path.join(base, 'full', 'removidos')).length, 1, 'remover guarda o arquivo, não apaga');
    console.log('ok conferência: ok, completo, sobra, fora, sem etiqueta, volumes, desfazer e importar de novo');

    // ---- API do ML simulada ----
    let conectado = false;
    const chamadas = [];
    const respostas = {
      '/items?ids=MLB1,MLB2&attributes=id,title,inventory_id,variations,shipping': [
        { body: { id: 'MLB1', title: 'Um', inventory_id: 'AAAA11111', shipping: { logistic_type: 'fulfillment' } } },
        { body: { id: 'MLB2', title: 'Dois', variations: [{ id: 7, inventory_id: 'BBBB22222' }, { id: 8, inventory_id: 'CCCC33333' }], shipping: {} } }],
      '/inventories/AAAA11111/stock/fulfillment?include_attributes=conditions': { total: 10, available_quantity: 7, not_available_quantity: 3, not_available_detail: [{ status: 'not_supported', quantity: 3, conditions: [{ condition: 'multiple_identifier', quantity: 2 }, { condition: 'empty_identifier', quantity: 1 }] }] },
      [`/products/search?status=active&site_id=MLB&product_identifier=${EAN_A}`]: { results: [{ id: 'MLB-P1' }] },
      '/products/MLB-P1/items': { results: [{ item_id: 'MLB10' }, { item_id: 'MLB11' }] },
      '/items?ids=MLB10,MLB11&attributes=id,title,price,attributes,shipping,category_id,seller_id,sold_quantity,permalink': [
        { body: { id: 'MLB10', title: 'Squishy Capivara Antiestresse Sensorial', price: 30, category_id: 'MLB9', sold_quantity: 50, shipping: { logistic_type: 'fulfillment' }, attributes: [{ id: 'GTIN', value_name: EAN_A }, { id: 'BRAND', value_name: 'X' }, { id: 'MODEL', value_name: 'Y' }] } },
        { body: { id: 'MLB11', title: 'Capivara Squishy Brinquedo', price: 25, category_id: 'MLB9', sold_quantity: 5, shipping: {}, attributes: [{ id: 'BRAND', value_name: 'Z' }] } }],
      '/categories/MLB9/attributes': [{ id: 'BRAND', name: 'Marca', tags: { required: true } }, { id: 'MODEL', name: 'Modelo', tags: {} }, { id: 'GTIN', name: 'Código universal', tags: { catalog_required: true } }, { id: 'X', name: 'oculto', tags: { hidden: true } }],
      '/trends/MLB/MLB9': [{ keyword: 'squishy capivara' }],
    };
    const ml = mlFull.criar({ dados: base, conectado: () => conectado, chamar: async (m, r) => { chamadas.push(r); if (!(r in respostas)) throw new Error(`rota não simulada: ${r}`); return respostas[r]; } });
    await assert.rejects(ml.estoqueFull('AAAA11111'), (e) => e.semConta === true, 'sem conta: pede para conectar');
    conectado = true;
    const inv = await ml.inventarios(['MLB1', 'MLB2']);
    assert.deepStrictEqual(inv.map((i) => i.codigoMl), ['AAAA11111', 'BBBB22222', 'CCCC33333'], 'um Código ML por variação');
    const est = await ml.estoqueFull('AAAA11111');
    assert.strictEqual(est.indisponivel, 3);
    assert.deepStrictEqual(est.detalhe[0].condicoes.map((c) => c.texto), [mlFull.CONDICOES.multiple_identifier, mlFull.CONDICOES.empty_identifier], 'motivo da recusa em português');
    const f1 = await ml.ficha({ ean: EAN_A });
    assert.strictEqual(f1.concorrentes[0].id, 'MLB10', 'Full e mais vendido primeiro');
    assert.strictEqual(f1.concorrentes[0].ean, EAN_A);
    assert.deepStrictEqual(f1.concorrentes[1].faltaObrigatorio, ['Código universal']);
    assert.deepStrictEqual(f1.tendencias, ['squishy capivara']);
    assert.ok(f1.palavrasChave.some((p) => p.palavra === 'capivara'));
    const n = chamadas.length;
    const f2 = await ml.ficha({ ean: EAN_A });
    assert.ok(f2.doCache && chamadas.length === n, 'rodar de novo usa o cache (não refaz chamadas)');
    console.log('ok API do ML simulada: Código ML por variação, recusas em português, ficha de concorrência e cache');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }

  // ---- rotas da ponte (instância isolada) ----
  const p = await subir();
  try {
    const r0 = await p.pedir('GET', '/api/full/envios');
    assert.strictEqual(r0.status, 200);
    assert.strictEqual(r0.json.contaMl, false);
    assert.strictEqual((await p.pedir('POST', '/api/full/importar-pdf', 'nao e pdf', { 'content-type': 'application/pdf' })).status, 400, 'arquivo que não é PDF é recusado');
    assert.strictEqual((await p.pedir('GET', '/api/full/concorrencia?ean=' + EAN_A)).status, 409, 'concorrência sem conta: 409 com aviso');
    const tela = await p.pedir('GET', '/full', undefined, { 'sec-fetch-dest': 'iframe' });
    assert.strictEqual(tela.status, 200);
    assert.ok(/Envio Full|Full/.test(tela.txt));
    console.log('ok rotas da ponte: lista, PDF inválido recusado, concorrência pede a conta, tela /full');
  } finally { await p.parar(); }
})().catch((err) => { console.error(err); process.exit(1); });
