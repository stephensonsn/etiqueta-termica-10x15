// Atualização pelo painel (17/12/2026): procura da versão nova, novidades, 404 = nada publicado, novas tentativas,
// pedido ao atualizador do sistema (sem rodar nada de verdade) e as rotas da ponte (só o painel deste computador).
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { criar, comparar, lerSoma, novidades, comTentativas } = require('../src/atualizacao');
const { subir, RAIZ } = require('./ponte-teste');

const SOMA = 'a'.repeat(64);
const NOTAS = [
  'Instaladores para macOS e Windows.',
  '## O que vem no instalador',
  '- **Ponte.** algo',
  '## Novidade da 9.9.2',
  '- **Coisa nova.** Linha mais',
  '  comprida que continua.',
  '- Segunda coisa',
  '  - detalhe da segunda',
  '## Novidade da 9.9.1',
  '- Correção A',
  '## Novidade da 0.0.1',
  '- Antiga',
].join('\n');

(async () => {
  // ---------- funções puras ----------
  assert.equal(comparar('0.5.12', '0.5.9'), 1);
  assert.equal(comparar('0.5.9', '0.5.12'), -1);
  assert.equal(comparar('1.0.0', '1.0.0'), 0);
  assert.deepEqual(lerSoma(`${SOMA}  EtiquetaTermica-1.2.3.dmg\n${'b'.repeat(64)}  conector-bluetooth`, false), { soma: SOMA, versao: '1.2.3' });
  assert.deepEqual(lerSoma(`${SOMA} *EtiquetaTermica-Setup-1.2.3.exe`, true), { soma: SOMA, versao: '1.2.3' });
  assert.equal(lerSoma('lixo', false), null);
  assert.equal(lerSoma(`${SOMA}  EtiquetaTermica-1.2.3.dmg`, true), null, 'soma do Mac não vale no Windows');
  const nv = novidades(NOTAS, '9.9.0', '9.9.2');
  assert.deepEqual(nv.map((s) => s.versao), ['9.9.2', '9.9.1'], 'só as versões depois da instalada, mais nova primeiro');
  assert.equal(nv[0].itens[0], 'Coisa nova. Linha mais comprida que continua.', 'junta a continuação e tira o negrito');
  assert.equal(nv[0].itens[1], 'Segunda coisa detalhe da segunda');
  assert.deepEqual(novidades(NOTAS, '9.9.1', '9.9.2').map((s) => s.versao), ['9.9.2']);
  assert.deepEqual(novidades('Instaladores do macOS e do Windows.', '0.1.0', '9.9.2'), [], 'notas curtas: sem novidades, sem erro');
  let chamadas = 0;
  const r = await comTentativas(async () => { chamadas++; if (chamadas < 3) throw new Error('rede caiu'); return { status: 200, txt: 'ok' }; }, { dormir: async () => {} });
  assert.equal(r.txt, 'ok'); assert.equal(chamadas, 3, 'tenta de novo até a terceira');
  chamadas = 0;
  await assert.rejects(comTentativas(async () => { chamadas++; return { status: 500 }; }, { dormir: async () => {} }));
  assert.equal(chamadas, 3);
  chamadas = 0;
  assert.equal((await comTentativas(async () => { chamadas++; return { status: 404 }; }, { dormir: async () => {} })).status, 404);
  assert.equal(chamadas, 1, '404 não tenta de novo');

  // ---------- módulo com GitHub inventado ----------
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'etiqueta-atualizacao-'));
  const raiz = path.join(base, 'app'); const dados = path.join(base, 'dados');
  fs.mkdirSync(raiz, { recursive: true }); fs.mkdirSync(dados, { recursive: true });
  fs.writeFileSync(path.join(raiz, 'package.json'), JSON.stringify({ version: '9.9.0' }));
  let resposta = { status: 200, txt: `${SOMA}  EtiquetaTermica-9.9.2.dmg` };
  const pedidos = [];
  const baixar = async (url) => { pedidos.push(url); if (url.startsWith('https://api')) return { status: 200, txt: JSON.stringify({ body: NOTAS }) }; return resposta; };
  let acionado = 0; let falharAcionar = false;
  const cfg = { atualizarSozinho: true };
  const a = criar({ raiz, dados, cfg, windows: false, site: 'https://x/releases', api: 'https://api/latest', baixar, dormir: async () => {}, acionar: async () => { acionado++; if (falharAcionar) throw new Error('serviço ausente'); } });
  let e = await a.procurar();
  assert.equal(pedidos[0], 'https://x/releases/latest/download/SHA256-mac.txt');
  assert.equal(e.instalada, '9.9.0'); assert.equal(e.ultima, '9.9.2'); assert.equal(e.disponivel, true);
  assert.deepEqual(e.novidades.map((s) => s.versao), ['9.9.2', '9.9.1']);
  assert.equal(e.sistema, 'mac'); assert.equal(e.sozinho, true);
  assert.ok(fs.existsSync(path.join(dados, 'logs', 'atualizacao.json')), 'guarda o que achou');
  // pedido de instalação: grava o pedido e aciona o serviço do sistema (que aqui é falso)
  e = await a.instalar();
  assert.equal(acionado, 1);
  assert.ok(fs.existsSync(path.join(dados, 'logs', 'atualizar-pedido.json')), 'pedido gravado para o atualizador');
  assert.equal(e.andamento.passo, 'pedido'); assert.equal(e.pedido.versao, '9.9.2');
  // serviço ausente: tira o pedido e mostra o erro
  fs.rmSync(path.join(dados, 'logs', 'atualizar-pedido.json'));
  falharAcionar = true;
  e = await a.instalar();
  assert.match(e.erro, /serviço ausente/);
  assert.equal(fs.existsSync(path.join(dados, 'logs', 'atualizar-pedido.json')), false, 'sem serviço, não fica pedido pendurado');
  assert.equal(e.andamento.passo, 'erro');
  // 404: ainda não publicado para este sistema; não é erro e nada fica disponível
  resposta = { status: 404, txt: 'Not Found' };
  e = await a.procurar();
  assert.equal(e.erro, ''); assert.equal(e.disponivel, false); assert.equal(e.semPublicacao, true);
  // soma malformada: erro guardado, sem quebrar
  resposta = { status: 200, txt: 'lixo' };
  e = await a.procurar();
  assert.match(e.erro, /não foi reconhecido/);
  // já na última: instalar não faz nada
  fs.writeFileSync(path.join(raiz, 'package.json'), JSON.stringify({ version: '9.9.2' }));
  resposta = { status: 200, txt: `${SOMA}  EtiquetaTermica-9.9.2.dmg` };
  e = await a.procurar();
  assert.equal(e.disponivel, false);
  acionado = 0; falharAcionar = false;
  e = await a.instalar();
  assert.equal(acionado, 0); assert.match(e.erro, /última versão/);
  // Windows lê o arquivo de soma do Windows
  const w = criar({ raiz, dados: path.join(base, 'dw'), cfg: { atualizarSozinho: false }, windows: true, site: 'https://x/releases', api: '', baixar: async (u) => { pedidos.push(u); return { status: 200, txt: `${SOMA} *EtiquetaTermica-Setup-9.9.3.exe` }; }, dormir: async () => {} });
  e = await w.procurar();
  assert.equal(pedidos[pedidos.length - 1], 'https://x/releases/latest/download/SHA256-windows.txt');
  assert.equal(e.ultima, '9.9.3'); assert.equal(e.sozinho, false); assert.deepEqual(e.novidades, [], 'sem notas, sem novidades');
  fs.rmSync(base, { recursive: true, force: true });

  // ---------- rotas da ponte, com um "GitHub" local ----------
  const versao = JSON.parse(fs.readFileSync(path.join(RAIZ, 'package.json'), 'utf8')).version;
  const gh = http.createServer((req, res) => {
    if (req.url === '/releases/latest/download/SHA256-mac.txt' || req.url === '/releases/latest/download/SHA256-windows.txt') {
      res.writeHead(302, { Location: '/releases/download/vX/soma.txt' }); return res.end();
    }
    if (req.url === '/releases/download/vX/soma.txt') { res.writeHead(200); return res.end(`${SOMA}  EtiquetaTermica-${versao}.dmg\n${SOMA} *EtiquetaTermica-Setup-${versao}.exe\n`); }
    res.writeHead(404); res.end();
  });
  await new Promise((ok) => gh.listen(0, '127.0.0.1', ok));
  process.env.ETIQUETA_ATUALIZACAO_URL = `http://127.0.0.1:${gh.address().port}/releases`;
  const p = await subir();
  try {
    let rr = await p.pedir('GET', '/api/atualizacao');
    assert.equal(rr.status, 200); assert.equal(rr.json.instalada, versao);
    assert.equal((await p.pedir('GET', '/api/atualizacao', undefined, { origin: 'https://site-qualquer.com' })).status, 403, 'site de fora não lê');
    assert.equal((await p.pedir('POST', '/api/atualizacao/instalar', {}, { origin: 'https://site-qualquer.com', 'x-ponte': '1' })).status, 403, 'site de fora não instala');
    assert.equal((await p.pedir('POST', '/api/atualizacao/instalar', {})).status, 403, 'sem o cabeçalho do painel, não instala');
    assert.equal((await p.pedir('POST', '/api/atualizacao/instalar', {}, { origin: 'chrome-extension://gnlbmakkaeblkpldbimblkgjoldhnjkl', 'x-ponte': '1' })).status, 403, 'extensão não instala');
    rr = await p.pedir('POST', '/api/atualizacao/procurar', {}, { 'x-ponte': '1' });
    assert.equal(rr.status, 200); assert.equal(rr.json.ultima, versao, 'segue o redirecionamento do latest'); assert.equal(rr.json.disponivel, false);
    rr = await p.pedir('POST', '/api/atualizacao/instalar', {}, { 'x-ponte': '1' });
    assert.equal(rr.status, 200); assert.match(rr.json.erro, /última versão/, 'já na última: não pede nada ao sistema');
  } finally { await p.parar(); gh.close(); delete process.env.ETIQUETA_ATUALIZACAO_URL; }
  console.log('ok: atualização pelo painel (versão nova, novidades, 404, tentativas, pedido ao sistema e rotas)');
})().catch((e) => { console.error(e); process.exit(1); });
