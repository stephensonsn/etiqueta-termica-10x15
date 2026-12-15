// Selo FRÁGIL e Padrões de impressão (09/12/2026): pictogramas, faixa no topo da etiqueta de estoque sem
// encavalar no nome, só selos (rolo de 3 colunas e folha 10x15), padrões salvos, prévia PNG e selo na
// etiqueta de envio dos pedidos com squishy. Ponte isolada: nunca toca a instalação nem a térmica.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { subir, RAIZ } = require('./ponte-teste');
const selos = require('../src/selos');
const padroesMod = require('../src/padroes');
const previaTspl = require('../src/previaTspl');
const { paraTsplSku, LAYOUT_SKU } = require('../src/etiqueta');

const ML = fs.readFileSync(path.join(RAIZ, 'exemplos', 'mercado-livre-exemplo.txt'), 'utf8');
const pretos = (img) => img.bits.reduce((s, b) => s + b, 0);

(async () => {
  let ok = 0;
  const passo = (nome) => { ok++; console.log(`  ok ${nome}`); };

  // 1. pictogramas desenhados aqui: todos saem, com tinta, na altura pedida; a taça tem a rachadura em branco
  for (const id of Object.keys(selos.PICTOGRAMAS)) {
    for (const h of [24, 64, 160]) {
      const img = selos.pictograma(id, h);
      assert.strictEqual(img.a, h, `${id} altura`);
      const p = pretos(img) / (img.l * img.a);
      assert.ok(p > 0.15 && p < 0.75, `${id} com ${Math.round(p * 100)}% de tinta em ${h} pontos`);
    }
  }
  const taca = selos.pictograma('fragil', 100);
  // linha que corta o bojo (y = 15): preto, branco (rachadura), preto
  const linha = Array.from({ length: taca.l }, (_, x) => taca.bits[15 * taca.l + x]).join('').replace(/(.)\1+/g, '$1');
  assert.match(linha, /^0?101/, 'a rachadura deveria abrir um branco dentro do bojo');
  assert.throws(() => selos.pictograma('nada', 24), /desconhecido/);
  passo('7 pictogramas (FRÁGIL, Mãos com caixa, Este lado para cima, Manter seco, Não empilhar, Proteger do calor, Peças pequenas) em 24, 64 e 160 pontos');

  // 2. faixa do topo do estoque (35 x 25 mm): taça de 3 mm + FRÁGIL, cabe entre o topo e o nome
  const fab = padroesMod.FABRICA;
  assert.deepStrictEqual(fab.itens, [{ tipo: 'picto', id: 'fragil' }], 'squishy é só a taça, sem as setas');
  assert.strictEqual(fab.texto, 'FRÁGIL');
  const faixa = await selos.faixaEstoque(fab, 35 * 8 - 32);
  assert.ok(faixa.a <= 24 && faixa.a >= 20, `faixa com ${faixa.a} pontos de altura`);
  assert.ok(faixa.l <= 35 * 8 - 32, 'faixa mais larga que a etiqueta');
  const Ynome = Math.round(LAYOUT_SKU.nome * (25 * 8 / 200));
  const ets = [
    { nome: 'Squishy Gatinho Rosa', cor: 'Rosa', sku: 'SQ-01', barcode: '2000000000015', fragil: true },
    { nome: 'Carrinho', sku: 'CR-02', barcode: '2000000000022' },
    { nome: 'Squishy Pao', sku: 'SQ-03', barcode: '2000000000039', fragil: true },
  ];
  const tspl = paraTsplSku(ets, { selo: faixa });
  const cmds = previaTspl.comandos(tspl);
  const bmps = cmds.filter((c) => c.cmd === 'BITMAP');
  assert.strictEqual(bmps.length, 2, 'só as 2 etiquetas com Frágil ligam a faixa');
  const caixas = previaTspl.caixasRolo();
  for (const b of bmps) {
    assert.ok(b.y >= 2 && b.y + b.a <= Ynome - 4, `faixa em y ${b.y}..${b.y + b.a} encosta no nome (y ${Ynome})`);
    const cx = caixas.find((k) => b.x >= k.x && b.x < k.x + k.l);
    assert.ok(cx && b.x + b.lb * 8 <= cx.x + cx.l, 'faixa fora da coluna');
    assert.ok(Math.abs((b.x - cx.x) - (cx.x + cx.l - (b.x + faixa.l))) <= 1, 'faixa centralizada na coluna');
  }
  // o resto da etiqueta não muda de lugar
  const semSelo = paraTsplSku(ets.map((e) => ({ ...e, fragil: false })), { selo: faixa });
  const sem = (b) => previaTspl.comandos(b).filter((c) => c.cmd !== 'BITMAP').map((c) => `${c.cmd} ${c.args}`);
  assert.deepStrictEqual(sem(tspl), sem(semSelo), 'ligar o Frágil mexeu no nome, no código ou no SKU');
  // selo maior que a faixa não entra (nunca encavala no nome)
  const grande = { l: 100, a: 40, bits: new Uint8Array(4000).fill(1) };
  assert.strictEqual(previaTspl.comandos(paraTsplSku(ets, { selo: grande })).filter((c) => c.cmd === 'BITMAP').length, 0);
  passo('faixa FRÁGIL no topo, centralizada, acima do nome; nada mais muda de lugar');

  // 3. prévia PNG da linha (mesmo comando da impressora): a faixa aparece com tinta nas colunas 1 e 3, não na 2
  const r = await previaTspl.png(tspl, { etiquetas: caixas });
  assert.ok(r.png.subarray(1, 4).toString() === 'PNG');
  const tinta = (k) => { let n = 0; for (let y = 2; y < Ynome - 4; y++) for (let x = caixas[k].x; x < caixas[k].x + caixas[k].l; x++) n += r.bits[y * r.l + x]; return n; };
  assert.ok(tinta(0) > 100 && tinta(2) > 100, 'faixa não apareceu na prévia');
  assert.strictEqual(tinta(1), 0, 'coluna sem Frágil ganhou tinta no topo');
  passo('prévia PNG do comando TSPL mostra o selo só onde está ligado');

  // 4. squishy no nome, no SKU ou no texto da etiqueta de envio
  assert.ok(selos.ehSquishy('Squishy Gatinho'));
  assert.ok(selos.ehSquishy('', 'SQUISHY-01'));
  assert.ok(!selos.ehSquishy('Carrinho', 'CR-02'));
  assert.ok(selos.ehSquishy(selos.textoDoZpl('^FDBrinquedo Squ_69shy rosa^FS')));
  passo('squishy reconhecido no nome, no SKU e no ZPL de envio (com ^FH)');

  // 5. só selos: 3 por linha no rolo; 8 por folha 10x15
  const cx3 = selos.caixaDoRolo('estoque3');
  const s3 = await selos.montarSelo(fab, cx3);
  assert.ok(s3.l <= cx3.l && s3.a <= cx3.a);
  const t3 = previaTspl.comandos(selos.tsplSelos(s3, 5, 'estoque3'));
  assert.strictEqual(t3.filter((c) => c.cmd === 'PRINT').length, 2);
  assert.strictEqual(t3.filter((c) => c.cmd === 'BITMAP').length, 5);
  const sf = await selos.montarSelo({ ...fab, tamanhoMm: 6 }, selos.caixaDoRolo('folha10x15'));
  const tf = previaTspl.comandos(selos.tsplSelos(sf, 9, 'folha10x15'));
  assert.strictEqual(tf.filter((c) => c.cmd === 'PRINT').length, 2);
  assert.strictEqual(tf.filter((c) => c.cmd === 'BITMAP').length, 9);
  for (const pos of ['esquerda', 'cima', 'texto']) {
    const img = await selos.montarSelo({ ...fab, posicao: pos, itens: [{ tipo: 'picto', id: 'fragil' }, { tipo: 'picto', id: 'seco' }] }, cx3);
    assert.ok(img.l <= cx3.l && img.a <= cx3.a, `posição ${pos} não coube`);
  }
  await assert.rejects(() => selos.montarSelo({ ...fab, texto: 'X'.repeat(30), tamanhoMm: 20, itens: [] }, { l: 40, a: 10 }), /não cabe/);
  passo('só selos: 5 no rolo = 2 linhas; 9 na folha = 2 folhas; 3 posições cabem na etiqueta');

  // 6. emoji convertido para 1 bit no navegador entra como ícone
  const l = 16, a = 16, buf = Buffer.alloc(2 * 16, 0);
  for (let y = 4; y < 12; y++) buf[y * 2] = 0x0f, buf[y * 2 + 1] = 0xf0;
  const emoji = { tipo: 'emoji', id: 'caixa', l, a, b64: buf.toString('base64') };
  const se = await selos.montarSelo({ itens: [emoji], texto: 'OBRIGADO', tamanhoMm: 4, posicao: 'esquerda' }, cx3);
  assert.ok(pretos(se) > 50);
  assert.throws(() => padroesMod.normalizar({ nome: 'x', itens: [{ tipo: 'emoji', l: 999, a: 1, b64: 'AA==' }], texto: 'a' }), /inválida/);
  passo('emoji em 1 bit vira ícone do selo; tamanho inválido é recusado');

  // 7. padrões salvos: fábrica, criar, renomear, duplicar, excluir, um só para squishy, grava em disco
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'padroes-'));
  try {
    const P = padroesMod.criar({ dados: tmp });
    assert.strictEqual(P.listar().padroes[0].id, 'fragil-squishy');
    assert.strictEqual(P.doSquishy().id, 'fragil-squishy');
    assert.strictEqual(P.envioLigado(), false, 'selo no envio vem desligado');
    const novo = P.salvar({ nome: 'Manter seco', rolo: 'folha10x15', itens: [{ tipo: 'picto', id: 'seco' }], texto: 'MANTER SECO', posicao: 'cima' });
    assert.ok(novo.id && novo.id !== 'fragil-squishy');
    P.salvar({ ...novo, nome: 'Manter seco (caixa)' });
    assert.strictEqual(P.ler(novo.id).nome, 'Manter seco (caixa)');
    const copia = P.duplicar('fragil-squishy');
    assert.match(copia.nome, /cópia/);
    assert.strictEqual(copia.squishy, false);
    P.salvar({ ...copia, squishy: true });
    assert.strictEqual(P.doSquishy().id, copia.id, 'só um padrão vale para squishy');
    assert.strictEqual(P.ler('fragil-squishy').squishy, false);
    assert.throws(() => P.excluir('fragil-squishy'), /fábrica/);
    P.excluir(copia.id);
    assert.strictEqual(P.doSquishy().id, 'fragil-squishy', 'excluir o de squishy devolve ao de fábrica');
    assert.throws(() => P.salvar({ nome: '', texto: 'a' }), /nome/);
    assert.throws(() => P.salvar({ nome: 'vazio', texto: '', itens: [] }), /texto ou de um ícone/);
    P.envio(true);
    const P2 = padroesMod.criar({ dados: tmp });
    assert.strictEqual(P2.listar().padroes.length, 2 + padroesMod.PRONTOS.length, 'os prontos Cuidado Frágil entram uma vez só');
    assert.throws(() => P2.excluir('cuidado-fragil-maos'), /fábrica/);
    assert.strictEqual(P2.envioLigado(), true);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  passo('padrões: criar, renomear, duplicar, excluir (fábrica protegida), squishy único, gravados em disco');

  // 8. selo na etiqueta de envio: acha espaço em branco; sem espaço não carimba
  const env = { l: 800, a: 1200, bits: new Uint8Array(800 * 1200) };
  for (let y = 40; y < 700; y++) for (let x = 40; x < 760; x++) env.bits[y * 800 + x] = 1;
  const carimbo = selos.carimbar(env, s3);
  assert.ok(carimbo, 'havia espaço embaixo e não carimbou');
  const lugar = selos.acharEspaco(env, s3.l, s3.a);
  assert.ok(lugar.y >= 700 + 16, 'carimbo encostou na tinta da etiqueta');
  assert.strictEqual(pretos(carimbo), pretos(env) + pretos(s3));
  assert.strictEqual(selos.carimbar({ l: 800, a: 1200, bits: new Uint8Array(800 * 1200).fill(1) }, s3), null);
  passo('carimbo no envio só em espaço livre (com folga); sem espaço, sai sem selo');

  // 9. ponte: rotas, prévia guardada em previa/, tela nova, selo no envio só com a chave ligada
  const p = await subir();
  try {
    const lista = (await p.pedir('GET', '/api/padroes')).json;
    assert.strictEqual(lista.padroes[0].nome, 'FRÁGIL squishy');
    assert.strictEqual(lista.envio.ligado, false);
    assert.strictEqual(lista.pictogramas.length, 7);
    const tela = await p.pedir('GET', '/padroes');
    assert.strictEqual(tela.status, 200);
    assert.match(tela.txt, /<div id="root">/);
    assert.strictEqual((await p.pedir('GET', '/api/selos/picto/fragil.png?h=48')).status, 200);
    assert.strictEqual((await p.pedir('GET', '/api/selos/picto/nada.png')).status, 404);
    const fx = await p.pedir('GET', '/api/selo/faixa.png?larguraMm=35');
    assert.strictEqual(fx.status, 200);
    assert.match(fx.cab['content-type'], /png/);
    const pv = await p.pedir('POST', '/api/padroes/previa', { id: 'fragil-squishy', rolo: 'folha10x15', quantidade: 3 });
    assert.strictEqual(pv.status, 200);
    assert.strictEqual(pv.cab['x-largura-mm'], '100');
    const sk = await p.pedir('POST', '/api/sku/previa', { etiquetas: ets, opts: {} });
    assert.strictEqual(sk.status, 200);
    const arq = decodeURIComponent(sk.cab['x-arquivo']);
    assert.match(arq, /^estoque-\d{8}-\d{6}\.png$/);
    assert.ok(fs.existsSync(path.join(p.dados, 'previa', arq)), 'prévia não foi guardada na pasta previa');
    const salvo = (await p.pedir('POST', '/api/padroes/salvar', { padrao: { nome: 'Teste', texto: 'CUIDADO', itens: [], posicao: 'texto' } })).json;
    assert.ok(salvo.id);
    assert.strictEqual((await p.pedir('POST', '/api/padroes/excluir', { id: 'fragil-squishy' })).status, 400);
    assert.ok(fs.existsSync(path.join(p.dados, 'padroes-impressao.json')));
    // impressão de selos vai para a saída de teste (nunca a térmica)
    const im = await p.pedir('POST', '/api/padroes/imprimir', { id: 'fragil-squishy', rolo: 'estoque3', quantidade: 4 });
    assert.strictEqual(im.status, 200, im.txt);
    // envio com squishy: desligado não carimba; ligado carimba
    const squishy = (n) => ML.split('40000000001').join(`4000000000${n}`).split('400000').join(`40000${n}`).replace('Port_C3_A3o azul', 'Squishy gatinho');
    await p.pedir('POST', '/api/zpl', squishy(2), { 'content-type': 'text/plain' });
    assert.ok(!/carimbado/.test(await p.log()), 'carimbou com a chave desligada');
    await p.pedir('POST', '/api/padroes/envio', { ligado: true });
    await p.pedir('POST', '/api/zpl', squishy(3), { 'content-type': 'text/plain' });
    const log = await p.log();
    assert.match(log, /selo "FRÁGIL squishy" carimbado na etiqueta de envio|sem espaço livre/, log);
  } finally { await p.parar(); }
  passo('ponte: /api/padroes, /padroes, prévias PNG (cópia em previa/), imprimir na saída de teste, selo no envio só ligado');

  // 09/12 tarde: o FRÁGIL 10x15 saiu sem acento, encostado em cima e fora do centro; a folha de 8 saiu em 8 páginas brancas
  {
    // acento: com a folga fixa de 8 pontos o Á perdia o acento nas letras grandes (largura igual à de FRAGIL)
    for (const mm of [5, 20]) {
      const com = await selos.montarSelo({ itens: [], texto: 'FRÁGIL', posicao: 'texto', tamanhoMm: mm }, { l: 3000, a: 3000 });
      const sem = await selos.montarSelo({ itens: [], texto: 'FRAGIL', posicao: 'texto', tamanhoMm: mm }, { l: 3000, a: 3000 });
      assert.ok(com.l < sem.l * 0.95, `acento cortado em ${mm} mm (${com.l} x ${sem.l})`);
    }
    // 10x15 inteira: 1 selo por etiqueta, centralizado nos dois eixos
    assert.ok(selos.ROLOS.etiqueta10x15, 'rolo 10x15 inteira');
    const grande = await selos.montarSelo({ itens: [{ tipo: 'picto', id: 'fragil' }], texto: 'FRÁGIL', tamanhoMm: 18, posicao: 'cima' }, selos.caixaDoRolo('etiqueta10x15'));
    const t = selos.tsplSelos(grande, 2, 'etiqueta10x15').toString('latin1');
    assert.match(t, /SIZE 100 mm,150 mm/);
    assert.strictEqual((t.match(/PRINT 1,1/g) || []).length, 2, '2 etiquetas');
    const [, bx, by] = /BITMAP (\d+),(\d+),/.exec(t);
    assert.ok(Math.abs(Number(bx) * 2 + grande.l - 800) <= 2 && Math.abs(Number(by) * 2 + grande.a - 1200) <= 2, `fora do centro: ${bx},${by}`);
    // trabalho do driver: cada BITMAP na sua posição, uma página por CLS/PRINT
    const { paginasDoTspl } = previaTspl;
    const folha = selos.tsplSelos(await selos.montarSelo({ itens: [{ tipo: 'picto', id: 'fragil' }], texto: 'FRÁGIL', tamanhoMm: 5, posicao: 'cima' }, selos.caixaDoRolo('folha10x15')), 8, 'folha10x15');
    const pf = paginasDoTspl(folha);
    assert.strictEqual(pf.length, 1, `folha de 8 virou ${pf.length} página(s)`);
    const pg = paginasDoTspl(Buffer.from(t, 'latin1'));
    assert.strictEqual(pg.length, 2);
    let y0 = 1200; for (let i = 0; i < pg[0].bits.length; i++) if (pg[0].bits[i]) { y0 = Math.floor(i / 800); break; }
    assert.ok(Math.abs(y0 - Number(by)) <= 2, `página do driver começa em y=${y0}, devia ser ${by}`);
  }
  passo('FRÁGIL: acento nas letras grandes, 10x15 inteira centralizada, driver respeita posição e páginas');

  // 15/12/2026: Cuidado Frágil (mãos e letras) nos dois tamanhos, fundo preto, contorno ou branco
  {
    const caixas = { grande: selos.caixaDoRolo('etiqueta10x15'), menor: selos.caixaDoRolo('estoque3') };
    for (const pr of padroesMod.PRONTOS) {
      for (const [tam, caixa] of Object.entries(caixas)) {
        for (const fundo of padroesMod.FUNDOS) {
          const n = padroesMod.normalizar({ ...pr, fundo, tamanhoMm: tam === 'menor' ? 4 : pr.tamanhoMm });
          const img = await selos.montarSelo(n, caixa);
          assert.ok(img && img.l <= caixa.l && img.a <= caixa.a, `${pr.id} ${tam} ${fundo}: não coube`);
          const frac = pretos(img) / (img.l * img.a);
          if (fundo === 'preto') {
            assert.ok(img.l === caixa.l && img.a === caixa.a, `${pr.id} ${tam}: fundo preto ocupa a etiqueta toda`);
            assert.ok(frac > 0.45 && frac < 0.95, `${pr.id} ${tam} preto: ${frac.toFixed(2)} de tinta`);
            assert.strictEqual(img.bits[Math.floor(img.a / 2) * img.l + 2], 1, 'borda do fundo preta');
          } else {
            assert.ok(frac > 0.04 && frac < 0.6, `${pr.id} ${tam} ${fundo}: ${frac.toFixed(2)} de tinta`);
          }
          if (fundo === 'borda') assert.strictEqual(img.bits[Math.floor(img.a / 2) * img.l + 1], 1, 'contorno na borda');
        }
      }
    }
    // duas linhas ficam uma embaixo da outra: o bloco de texto é mais alto do que largo por linha
    const umaLinha = await selos.montarSelo(padroesMod.normalizar({ nome: 'x', texto: 'FRÁGIL', posicao: 'texto', tamanhoMm: 10 }), caixas.grande);
    const duas = await selos.montarSelo(padroesMod.normalizar({ nome: 'x', texto: 'FRÁGIL', texto2: 'CUIDADO', posicao: 'texto', tamanhoMm: 10 }), caixas.grande);
    assert.ok(duas.a > umaLinha.a * 1.8, 'segunda linha embaixo');
    // o quadro do ícone fecha em volta dele
    const q = await selos.montarSelo(padroesMod.normalizar({ nome: 'x', itens: [{ tipo: 'picto', id: 'maos' }], texto: '', posicao: 'cima', molduraIcone: true }), caixas.menor);
    assert.strictEqual(q.bits[0], 1, 'canto do quadro'); assert.strictEqual(q.bits[q.l * q.a - 1], 1, 'canto oposto');
    assert.strictEqual(padroesMod.normalizar({ nome: 'x', texto: 'a', fundo: 'azul' }).fundo, 'branco', 'fundo desconhecido vira branco');
    // o TSPL sai nos dois rolos
    const t1 = selos.tsplSelos(await selos.montarSelo(padroesMod.normalizar(padroesMod.PRONTOS[0]), caixas.grande), 1, 'etiqueta10x15');
    const t2 = selos.tsplSelos(await selos.montarSelo(padroesMod.normalizar({ ...padroesMod.PRONTOS[1], tamanhoMm: 4 }), caixas.menor), 3, 'estoque3');
    assert.ok(/BITMAP/.test(t1.toString('latin1')) && /BITMAP/.test(t2.toString('latin1')));
  }
  // orientação e preencher: na 10x15 (em pé) a horizontal sai deitada; no 35x25 (deitado) a vertical sai em pé
  {
    for (const [rolo, nat] of [['etiqueta10x15', 'vertical'], ['estoque3', 'horizontal']]) {
      const caixa = selos.caixaDoRolo(rolo);
      for (const pr of padroesMod.PRONTOS) for (const orientacao of ['vertical', 'horizontal']) {
        const img = await selos.montarSelo(padroesMod.normalizar({ ...pr, orientacao, fundo: 'branco' }), caixa);
        assert.ok(img.l <= caixa.l && img.a <= caixa.a, `${pr.id} ${rolo} ${orientacao}: não coube`);
        const ocupa = Math.max(img.l / caixa.l, img.a / caixa.a);
        assert.ok(ocupa > 0.85, `${pr.id} ${rolo} ${orientacao}: preencher ocupou só ${Math.round(ocupa * 100)}%`);
        const cheio = await selos.montarSelo(padroesMod.normalizar({ ...pr, orientacao, fundo: 'preto' }), caixa);
        assert.ok(cheio.l === caixa.l && cheio.a === caixa.a, 'fundo preto continua na etiqueta toda');
      }
      // texto deitado: na orientação contrária à do papel, as letras correm na direção do lado maior
      const t = await selos.montarSelo(padroesMod.normalizar({ nome: 'x', texto: 'FRÁGIL', posicao: 'texto', preencher: true, orientacao: nat === 'vertical' ? 'horizontal' : 'vertical' }), caixa);
      assert.ok(t.a > t.l, `${rolo}: texto girado corre na vertical do papel`);
    }
  }
  passo('Cuidado Frágil (mãos e letras): 10x15 e 35x25, fundo preto, contorno e branco; duas linhas; quadro no ícone');

  console.log(`\nselos: ${ok} grupos ok`);
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
