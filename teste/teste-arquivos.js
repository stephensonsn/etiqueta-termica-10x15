// Arquivos fixos + regras Quando/Se/Então (07/12/2026): canal/conta, horários e dias, tolerância de 5 h,
// não repetir ao reiniciar, migração do agendamento antigo, checklist, papel A4 ajustado à folha, e as rotas
// numa ponte isolada (nada sai em impressora nenhuma).
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../src/arquivos');
const { argsLpArquivo, argsGs } = require('../src/folha');
const { subir } = require('./ponte-teste');

const PDF = Buffer.from('%PDF-1.4\n% cartinha\n');
const T0 = Date.parse('2026-12-07T10:00:00Z');
const ev = (min) => ({ tipo: 'impressa', quando: new Date(T0 + min * 60000).toISOString() });

(async () => {
  // 0) papel: sempre explícito; ajustar à folha usa fit-to-page e o PDF passa pelo Ghostscript em A4
  const args = argsLpArquivo('Brother', 'x.pdf', 3, true, 'A4', true);
  assert(args.includes('media=A4') && args.includes('fit-to-page') && args.includes('cupsPrintQuality=Draft'), 'A4, ajustado, rascunho');
  assert(argsLpArquivo('Brother', 'x.pdf', 1, false, '10x15', false).includes('media=4x6'), '10x15 vira 4x6 do CUPS');
  assert(argsLpArquivo('Brother', 'x.pdf', 1, false, 'A4', false).includes('print-scaling=none'), 'tamanho real');
  assert(argsGs('A4', 'e.pdf', 's.pdf').includes('-dPDFFitPage') && argsGs('A4', 'e.pdf', 's.pdf').includes('-sPAPERSIZE=a4'));

  // 1) canal, conta e contagem com SE
  const pedidos = [
    { id: 'A', tipo: 'envio + Danfe', origem: 'ML LLFH', nick: 'comprador1', impressoes: 1, eventos: [ev(10)] },
    { id: 'A', tipo: 'envio + Danfe', origem: 'ML LLFH', nick: 'comprador1', impressoes: 1, eventos: [ev(20)] }, // mesmo envio
    { id: 'B', tipo: 'envio + Danfe (TikTok)', origem: 'TikTok', impressoes: 2, eventos: [ev(-120), ev(30)] }, // reimpressão
    { id: 'C', tipo: 'fiscal', impressoes: 1, eventos: [ev(15)] },
    { id: 'E', tipo: 'envio', origem: 'ML OUTRA', nick: 'LLFH', impressoes: 1, impressaEm: new Date(T0 + 40 * 60000).toISOString() },
    { id: 'F', tipo: 'envio + Danfe (TikTok)', origem: 'TikTok', impressoes: 1, eventos: [ev(50)] },
  ];
  assert.equal(A.contaDe(pedidos[0]), 'LLFH'); assert.equal(A.contaDe({ origem: 'Downloads', nick: 'COMPRADOR' }), '', 'apelido do comprador não é conta');
  assert.equal(A.canalDe(pedidos[2]), 'tiktok'); assert.equal(A.canalDe(pedidos[0]), 'ml');
  assert.equal(A.canalDe({ channel: 'TikTok Shop' }), 'tiktok', 'item da separação');
  const h = [T0, T0 + 3600e3];
  assert.equal(A.contarEtiquetas(pedidos, ...h, {}), 3, 'A, E, F');
  assert.equal(A.contarEtiquetas(pedidos, ...h, { canais: ['ml'] }), 2);
  assert.equal(A.contarEtiquetas(pedidos, ...h, { canais: ['tiktok'] }), 1);
  assert.equal(A.contarEtiquetas(pedidos, ...h, { contas: ['LLFH'] }), 2, 'conta só filtra ML: A + F do TikTok');
  assert.equal(A.contarEtiquetas(pedidos, ...h, { canais: ['ml'], contas: ['LLFH'] }), 1);
  // outra loja impressa aqui (Rabisque) não leva a nossa cartinha; nome sem acento e sem maiúscula
  assert.equal(A.lojaFora({ remetente: 'Papelaria Rabisque LTDA' }, ['rabisque']), true);
  assert.equal(A.lojaFora({ remetente: 'Ludmila Silva Dos Santos Oliveira' }, ['Rabisque']), false);
  assert.equal(A.lojaFora({ remetente: 'Mirabília Presentes' }, ['MIRABILIA']), true, 'acento não atrapalha');
  assert.equal(A.passaSe({ tipo: 'envio + Danfe', origem: 'Downloads', remetente: 'Rabisque' }, { lojasFora: ['Rabisque'] }), false);
  assert.equal(A.passaSe({ tipo: 'envio + Danfe', origem: 'Downloads', remetente: 'Ludmila' }, { lojasFora: ['Rabisque'] }), true);
  assert.deepEqual(A.validarRegra({ nome: 'x', quando: { horarios: ['07:00'], dias: [1] }, se: { lojasFora: [' Rabisque ', 'Rabisque', ''] }, entao: [{ tipo: 'checklist' }] }).se.lojasFora, ['Rabisque']);

  // 2) horários e dias: vários por dia, dia fora não roda, tolerância de 5 h, já rodou não repete
  const r = { ligada: true, quando: { horarios: ['07:00', '14:00'], dias: [1, 2, 3, 4, 5] }, ultimas: {} };
  const seg = (hh, mm) => new Date(2026, 11, 7, hh, mm); // 07/12/2026 é segunda
  assert.deepEqual(A.pendentes(r, seg(6, 59)), []);
  assert.deepEqual(A.pendentes(r, seg(7, 0)).map((p) => [p.hora, p.acao]), [['07:00', 'rodar']]);
  assert.deepEqual(A.pendentes(r, seg(14, 5)).map((p) => [p.hora, p.acao]), [['07:00', 'pular'], ['14:00', 'rodar']], '07:00 passou das 5 h');
  assert.deepEqual(A.pendentes({ ...r, ultimas: { '2026-12-07 07:00': {} } }, seg(8, 0)), [], 'já rodou');
  assert.deepEqual(A.pendentes(r, new Date(2026, 11, 6, 8, 0)), [], 'domingo fora');
  assert.deepEqual(A.pendentes({ ...r, ligada: false }, seg(8, 0)), []);
  assert.equal(new Date(A.proxima(r, seg(8, 0))).getHours(), 14, 'próxima = 14:00 de hoje');
  assert.equal(new Date(A.proxima(r, new Date(2026, 11, 11, 15, 0))).getDay(), 1, 'sexta à tarde: próxima é segunda');
  assert.throws(() => A.validarRegra({ nome: 'x', quando: { horarios: ['7h'], dias: [1] }, entao: [{ tipo: 'checklist' }] }, []), /horário inválido/);
  assert.throws(() => A.validarRegra({ nome: 'x', quando: { horarios: ['07:00'], dias: [] }, entao: [{ tipo: 'checklist' }] }, []), /dia da semana/);
  assert.throws(() => A.validarRegra({ nome: 'x', quando: { horarios: ['07:00'], dias: [1] }, entao: [] }, []), /Então/);
  assert.throws(() => A.validarRegra({ nome: 'x', quando: { horarios: ['07:00'], dias: [1] }, entao: [{ tipo: 'arquivo', arquivo: 'nao' }] }, []), /biblioteca/);

  // 3) migração do agendamento antigo para regra
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'arquivos-teste-'));
  const dadosAnt = path.join(base, 'antigo'); fs.mkdirSync(path.join(dadosAnt, 'arquivos'), { recursive: true });
  fs.writeFileSync(path.join(dadosAnt, 'arquivos', 'c1.pdf'), PDF);
  fs.writeFileSync(path.join(dadosAnt, 'arquivos', 'arquivos.json'), JSON.stringify({ arquivos: [{ id: 'c1', nome: 'Cartinha.pdf', arquivo: 'c1.pdf', tipo: 'application/pdf', bytes: 20 }],
    agenda: { ligado: true, hora: '07:00', fila: 'Brother', acompanha: 'c1', ultima: { dia: '2026-12-07', em: new Date(2026, 11, 7, 7, 0).toISOString(), qtd: 17, situacao: 'impresso' } } }));
  const mig = A.criar({ dados: dadosAnt, downloads: base, folha: {}, agora: () => seg(8, 0) }).estado();
  assert.equal(mig.regras.length, 1); assert.equal(mig.regras[0].nome, 'Cartinha');
  assert.deepEqual(mig.regras[0].quando.horarios, ['07:00']); assert.equal(mig.regras[0].entao[0].papel, 'A4');
  assert(mig.regras[0].ultimas['2026-12-07 07:00'], 'hoje já conta como rodado');
  assert.deepEqual(mig.arquivos[0].usadoEm, ['Cartinha']);

  // 4) serviço: cartinha de Downloads vira arquivo + regra; roda uma vez; reinício não repete; 3 tentativas; checklist
  const downloads = path.join(base, 'Downloads'); fs.mkdirSync(downloads);
  fs.writeFileSync(path.join(downloads, 'cartinha_trendtoy_10x15cm.pdf'), PDF);
  let agora = seg(7, 1);
  const lista = [{ id: 'X1', tipo: 'envio', origem: 'ML LLFH', impressoes: 1, impressaEm: new Date(agora.getTime() - 3600e3).toISOString() },
    { id: 'X2', tipo: 'envio (TikTok)', origem: 'TikTok', impressoes: 1, impressaEm: new Date(agora.getTime() - 7200e3).toISOString() }];
  const feitos = []; let falhas = 0; const esperas = []; const checks = [];
  const folha = { imprimirArquivo: async (c, nome, fila, o) => { if (falhas) { falhas--; throw new Error('lp caiu'); } feitos.push({ fila, ...o }); return { fila, copias: o.copias, trabalho: 'J-1', situacao: 'fila' }; } };
  const checklist = async (o) => { checks.push(o); return { itens: 4, fila: o.fila, trabalho: 'J-2' }; };
  const novo = () => A.criar({ dados: path.join(base, 'dados'), downloads, folha, checklist, pedidos: () => lista, filaPadrao: () => 'Brother', agora: () => agora, esperar: async (ms) => { esperas.push(ms); }, contasMl: () => ['LLFH', 'TRENDTOY'] });
  let s = novo();
  let e = s.estado();
  assert.equal(e.arquivos.length, 1); assert.equal(e.regras.length, 1, 'regra padrão das 07:00');
  assert.equal(e.regras[0].previa, 2); assert.deepEqual(e.opcoes.contas, ['LLFH', 'TRENDTOY'], 'só contas vendedoras');
  await s.tique();
  assert.deepEqual(feitos, [{ fila: 'Brother', copias: 2, rascunho: true, papel: 'A4', ajustar: true }], '2 cópias A4 ajustadas, rascunho');
  s = novo(); await s.tique();
  assert.equal(feitos.length, 1, 'não repete depois de reiniciar');

  // regra nova: só Mercado Livre, 14:00, número fixo de cópias + checklist
  const idArq = s.estado().arquivos[0].id;
  const r2 = s.salvarRegra({ nome: 'Só ML', quando: { horarios: ['14:00'], dias: [1] }, se: { canais: ['ml'] },
    entao: [{ tipo: 'arquivo', arquivo: idArq, copias: { modo: 'fixo', n: 3 }, papel: 'A4' }, { tipo: 'checklist', copias: 1 }] });
  lista.push({ id: 'X3', tipo: 'envio', origem: 'Downloads', nick: 'LLFH', impressoes: 1, impressaEm: seg(9, 0).toISOString() });
  agora = seg(14, 0); falhas = 2;
  await s.tique();
  assert.equal(feitos.length, 2); assert.equal(feitos[1].copias, 3, 'fixo = 3');
  assert.deepEqual(esperas, [2000, 4000], 'espera crescente entre tentativas');
  assert.equal(checks.length, 1); assert.deepEqual(checks[0].se.canais, ['ml'], 'checklist recebe o SE da regra');
  const exec = s.estado().regras.find((x) => x.id === r2.id).ultima;
  assert.equal(exec.situacao, 'impresso'); assert.equal(exec.acoes.length, 2);
  // excluir/duplicar/ligar; arquivo em uso não sai da biblioteca
  assert.throws(() => s.remover(idArq), /está na regra/);
  const dup = s.duplicarRegra(r2.id); assert.equal(dup.ligada, false, 'cópia nasce desligada');
  s.excluirRegra(dup.id); assert.equal(s.estado().regras.length, 2);
  // dia seguinte: a regra das 07:00 conta só desde a última vez dela (X3, das 09:00 de ontem)
  agora = new Date(2026, 11, 8, 7, 0);
  await s.tique();
  assert.equal(feitos.length, 3); assert.equal(feitos[2].copias, 1, 'só X3');
  // dia sem etiqueta: "por etiqueta" não imprime
  agora = new Date(2026, 11, 9, 7, 0);
  await s.tique();
  assert.equal(feitos.length, 3);
  assert.equal(s.estado().historico[0].situacao, 'nada');
  // Mac ligado só às 13:00: 07:00 pulado, com o motivo no log
  agora = new Date(2026, 11, 10, 13, 0);
  await s.tique();
  assert.equal(s.estado().historico.find((x) => x.chave === '2026-12-10 07:00').situacao, 'pulado');
  assert(/pulado/.test(fs.readFileSync(path.join(base, 'dados', 'logs', 'arquivos.log'), 'utf8')), 'log com o motivo');
  // executar agora: roda já, mesmo fora do horário
  lista.push({ id: 'X9', tipo: 'envio', origem: 'Downloads', impressoes: 1, impressaEm: new Date(2026, 11, 10, 12, 0).toISOString() });
  const u = await s.executarAgora(s.estado().regras[0].id);
  assert.equal(u.situacao, 'impresso'); assert.equal(feitos[feitos.length - 1].copias, 1, 'X9 desde a última vez');
  assert.throws(() => s.adicionar('x.exe', PDF), /PDF, PNG ou JPG/);

  // 5) rotas numa ponte isolada: envia, cria regra, executa, duplica, exclui, imprime avulso em rascunho
  const p = await subir();
  try {
    let rr = await p.pedir('POST', '/api/arquivos/enviar', { nome: 'folheto.pdf', base64: PDF.toString('base64') });
    assert.equal(rr.status, 200, rr.txt);
    const id = rr.json.arquivos.find((a) => a.nome === 'folheto.pdf').id;
    rr = await p.pedir('GET', `/api/arquivos/ver?id=${id}`);
    assert.equal(rr.status, 200); assert(rr.txt.startsWith('%PDF-'));
    rr = await p.pedir('POST', '/api/arquivos/imprimir', { id, copias: 3, fila: 'Brother_Teste' });
    assert.equal(rr.status, 200, rr.txt);
    assert(rr.json.args.includes('cupsPrintQuality=Draft') && rr.json.args.includes('3') && rr.json.args.includes('media=A4'), 'rascunho, 3 cópias, A4');
    assert(p.impressos().some((f) => /^arquivo-Brother_Teste-3x-/.test(f)), 'foi para a impressora de folha, nunca a térmica');
    rr = await p.pedir('POST', '/api/arquivos/regra', { nome: 'Folheto fixo', quando: { horarios: ['09:30'], dias: [1, 3, 5] }, se: {}, entao: [{ tipo: 'arquivo', arquivo: id, copias: { modo: 'fixo', n: 2 }, fila: 'Brother_Teste' }] });
    assert.equal(rr.status, 200, rr.txt);
    const rid = rr.json.regra.id;
    rr = await p.pedir('POST', '/api/arquivos/regra', { nome: 'Ruim', quando: { horarios: [], dias: [1] }, entao: [] });
    assert.equal(rr.status, 400); assert(/horário/.test(rr.json.erro));
    rr = await p.pedir('POST', '/api/arquivos/regra/executar', { id: rid });
    assert.equal(rr.status, 200, rr.txt); assert.equal(rr.json.execucao.situacao, 'impresso');
    assert(p.impressos().some((f) => /^arquivo-Brother_Teste-2x-/.test(f)), 'regra imprimiu 2 cópias');
    rr = await p.pedir('POST', '/api/arquivos/regra/duplicar', { id: rid });
    assert.equal(rr.json.regras.filter((x) => x.nome.startsWith('Folheto fixo')).length, 2);
    rr = await p.pedir('POST', '/api/arquivos/regra/ligar', { id: rid, ligada: false });
    assert.equal(rr.json.regras.find((x) => x.id === rid).ligada, false);
    rr = await p.pedir('POST', '/api/arquivos/remover', { id });
    assert.equal(rr.status, 400, 'em uso numa regra');
    for (const x of rr.json ? (await p.pedir('GET', '/api/arquivos')).json.regras : []) if (x.nome.startsWith('Folheto')) await p.pedir('POST', '/api/arquivos/regra/excluir', { id: x.id });
    rr = await p.pedir('POST', '/api/arquivos/remover', { id });
    assert.equal(rr.status, 200, rr.txt); assert(!rr.json.arquivos.some((a) => a.id === id));
  } finally { await p.parar(); }

  console.log('OK arquivos e regras: papel A4 ajustado, canal/conta, horários e dias, 5 h, migração, reinício, 3 tentativas, checklist, rotas');
  process.exit(0);
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
