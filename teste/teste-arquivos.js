// Arquivos fixos (07/12/2026): contagem de etiquetas, agendamento das 07:00 (uma vez por dia, até 12:00),
// 3 tentativas, e as rotas numa ponte isolada (nada sai em impressora nenhuma).
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { contarEtiquetas, decidir, criar } = require('../src/arquivos');
const { subir } = require('./ponte-teste');

const T0 = Date.parse('2026-12-07T10:00:00Z');
const ev = (min) => ({ tipo: 'impressa', quando: new Date(T0 + min * 60000).toISOString() });
const PDF = Buffer.from('%PDF-1.4\n% cartinha\n');

(async () => {
  // 1) contagem: 1ª impressão dentro da janela, um por envio, só envio; reimpressão não conta de novo
  const pedidos = [
    { id: 'A', tipo: 'envio + Danfe', impressoes: 1, eventos: [ev(10)] },
    { id: 'A', tipo: 'envio + Danfe', impressoes: 1, eventos: [ev(20)] }, // mesmo envio duas vezes
    { id: 'B', tipo: 'envio + Danfe (TikTok)', impressoes: 2, eventos: [ev(-120), ev(30)] }, // 1ª antes: reimpressão
    { id: 'C', tipo: 'fiscal', impressoes: 1, eventos: [ev(15)] },
    { id: 'D', tipo: 'envio + DACE', impressoes: 0, eventos: [] },
    { id: 'E', tipo: 'envio', impressoes: 1, impressaEm: new Date(T0 + 40 * 60000).toISOString() },
  ];
  assert.equal(contarEtiquetas(pedidos, T0, T0 + 3600e3), 2, 'A e E');
  assert.equal(contarEtiquetas(pedidos, T0 - 3 * 3600e3, T0 + 3600e3), 3, 'B entra pela 1ª impressão');

  // 2) decidir: antes do horário nada; no horário roda; uma vez por dia; depois de 12:00 pula
  const ag = { ligado: true, hora: '07:00', acompanha: 'x', ultima: null };
  const d = (h, m, dia = 7) => new Date(2026, 11, dia, h, m);
  assert.equal(decidir(ag, d(6, 59)), null);
  assert.equal(decidir(ag, d(7, 0)), 'rodar');
  assert.equal(decidir(ag, d(11, 59)), 'rodar', 'Mac ligado às 11:59: ainda roda');
  assert.equal(decidir(ag, d(12, 0)), 'pular');
  assert.equal(decidir({ ...ag, ultima: { dia: '2026-12-07' } }, d(8, 0)), null, 'já rodou hoje');
  assert.equal(decidir({ ...ag, ultima: { dia: '2026-12-06' } }, d(8, 0)), 'rodar');
  assert.equal(decidir({ ...ag, ligado: false }, d(8, 0)), null);
  assert.equal(decidir({ ...ag, acompanha: '' }, d(8, 0)), null);

  // 3) serviço: cartinha de Downloads entra sozinha; roda uma vez, grava antes; 0 etiquetas não imprime; 3 tentativas
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'arquivos-teste-'));
  const downloads = path.join(base, 'Downloads'); fs.mkdirSync(downloads);
  fs.writeFileSync(path.join(downloads, 'cartinha_trendtoy_10x15cm.pdf'), PDF);
  let agora = new Date(2026, 11, 7, 7, 1);
  let lista = [{ id: 'X1', tipo: 'envio', impressoes: 1, impressaEm: new Date(agora.getTime() - 3600e3).toISOString() },
    { id: 'X2', tipo: 'envio', impressoes: 1, impressaEm: new Date(agora.getTime() - 7200e3).toISOString() }];
  const feitos = []; let falhas = 0; const esperas = [];
  const folha = { imprimirArquivo: async (c, nome, fila, o) => { if (falhas) { falhas--; throw new Error('lp caiu'); } feitos.push({ fila, ...o }); return { fila, copias: o.copias, trabalho: 'J-1', situacao: 'fila' }; } };
  const novo = () => criar({ dados: path.join(base, 'dados'), downloads, folha, pedidos: () => lista, filaPadrao: () => 'Brother', agora: () => agora, esperar: async (ms) => { esperas.push(ms); } });
  let s = novo();
  assert.equal(s.estado().arquivos.length, 1, 'cartinha carregada de Downloads');
  assert(s.estado().agenda.acompanha, 'e marcada para acompanhar');
  assert.equal(s.estado().previa, 2);
  await s.tique();
  assert.deepEqual(feitos, [{ fila: 'Brother', copias: 2, rascunho: true }], '2 cópias, rascunho');
  s = novo(); // reiniciou a ponte
  await s.tique();
  assert.equal(feitos.length, 1, 'não repete no mesmo dia depois de reiniciar');
  assert.equal(s.estado().agenda.ultima.qtd, 2);
  // dia seguinte: conta só desde a última execução
  agora = new Date(2026, 11, 8, 7, 5);
  lista.push({ id: 'X3', tipo: 'envio', impressoes: 1, impressaEm: new Date(2026, 11, 7, 15, 0).toISOString() });
  falhas = 2;
  await s.tique();
  assert.equal(feitos.length, 2); assert.equal(feitos[1].copias, 1, 'só X3');
  assert.deepEqual(esperas, [2000, 4000], 'espera crescente entre tentativas');
  // dia sem etiqueta: não imprime
  agora = new Date(2026, 11, 9, 7, 0);
  await s.tique();
  assert.equal(feitos.length, 2); assert.equal(s.estado().agenda.ultima.situacao, 'nada');
  // falha nas 3 tentativas: marca falhou e não fica tentando no mesmo dia
  agora = new Date(2026, 11, 10, 7, 0);
  lista.push({ id: 'X4', tipo: 'envio', impressoes: 1, impressaEm: new Date(2026, 11, 9, 18, 0).toISOString() });
  falhas = 3;
  await s.tique(); await s.tique();
  assert.equal(s.estado().agenda.ultima.situacao, 'falhou'); assert.equal(feitos.length, 2);
  // Mac ligado só à tarde: pula e registra
  agora = new Date(2026, 11, 11, 13, 0);
  await s.tique();
  assert.equal(s.estado().agenda.ultima.situacao, 'pulado');
  assert(/pulado/.test(fs.readFileSync(path.join(base, 'dados', 'logs', 'arquivos.log'), 'utf8')), 'log com o motivo');
  assert.throws(() => s.salvarAgenda({ hora: '7h' }), /horário inválido/);
  assert.throws(() => s.adicionar('x.exe', PDF), /PDF, PNG ou JPG/);

  // 4) rotas numa ponte isolada: envia, imprime 3 cópias em rascunho, remove
  const p = await subir();
  try {
    let r = await p.pedir('POST', '/api/arquivos/enviar', { nome: 'folheto.pdf', base64: PDF.toString('base64') });
    assert.equal(r.status, 200, r.txt);
    const id = r.json.arquivos.find((a) => a.nome === 'folheto.pdf').id;
    r = await p.pedir('GET', `/api/arquivos/ver?id=${id}`);
    assert.equal(r.status, 200); assert(r.txt.startsWith('%PDF-'));
    r = await p.pedir('POST', '/api/arquivos/imprimir', { id, copias: 3, fila: 'Brother_Teste' });
    assert.equal(r.status, 200, r.txt);
    assert(r.json.args.includes('cupsPrintQuality=Draft') && r.json.args.includes('3'), 'rascunho e 3 cópias');
    assert(p.impressos().some((f) => /^arquivo-Brother_Teste-3x-/.test(f)), 'foi para a impressora de folha, nunca a térmica');
    r = await p.pedir('POST', '/api/arquivos/remover', { id });
    assert(!r.json.arquivos.some((a) => a.id === id));
  } finally { await p.parar(); }

  console.log('OK arquivos fixos: contagem, 07:00 uma vez por dia, até 12:00, 3 tentativas, rotas e rascunho');
  process.exit(0);
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
