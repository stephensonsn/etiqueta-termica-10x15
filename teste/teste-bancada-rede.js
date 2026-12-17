// Bancada na rede: desligada por padrão, só IP de rede local, login com hash, limite de tentativas,
// token que vence, Origin recusado, lote agrupado por pacote e "embalado" repassado. Tudo em 127.0.0.1.
'use strict';
const assert = require('assert');
const http = require('http');
const { criar, ipPrivado, ipDaRede, montarLote } = require('../src/bancada-rede');
const { subir } = require('./ponte-teste');

assert(ipPrivado('192.168.15.18') && ipPrivado('10.0.0.5') && ipPrivado('172.20.1.1'));
assert(!ipPrivado('0.0.0.0') && !ipPrivado('8.8.8.8') && !ipPrivado('172.32.0.1') && !ipPrivado('127.0.0.1') && !ipPrivado(''));
assert.equal(ipDaRede({ lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }], utun3: [{ family: 'IPv4', address: '10.8.0.2', internal: false }], en0: [{ family: 'IPv4', address: '192.168.15.18', internal: false }] }), '192.168.15.18');
assert.equal(ipDaRede({ en0: [{ family: 'IPv4', address: '200.1.2.3', internal: false }] }), '', 'IP público nunca');

const ITENS = [
  { id: 'a', group: 'Mercado Livre:48700000001', channel: 'Mercado Livre', order: '2000001', buyer: 'Cliente A', code: '48700000001', title: 'Copo', variation: 'Azul', quantity: 2, final: '00001', ship_date: '2026-12-07' },
  { id: 'b', group: 'Mercado Livre:48700000001', channel: 'Mercado Livre', order: '2000001', buyer: 'Cliente A', code: '48700000001', title: 'Tampa', variation: '', quantity: 1, final: '00001', ship_date: '2026-12-07' },
  { id: 'c', group: 'TikTok Shop:330000000000001', channel: 'TikTok Shop', order: '5770001', buyer: 'Cliente B', tracking: '330000000000001', title: 'Pote', quantity: 1, final: '0001', ship_date: '2026-12-20' },
  { id: 'd', group: 'TikTok Shop:330000000000002', channel: 'TikTok Shop', order: '5770002', buyer: 'Cliente C', title: 'Pote', quantity: 3, final: '0002', ship_date: '2026-12-01', ship_late: true, embalado: { video: 'v1', operador: 'ana' } },
];
const lote = montarLote(ITENS, '2026-12-07');
assert.equal(lote.length, 2, 'o de 20/12 fica fora; atrasado entra');
assert.equal(lote[0].itens.length, 2, 'dois itens no mesmo pacote');
assert.equal(lote[1].embalado.video, 'v1');
const comEmb = montarLote({ items: ITENS, embalagens: { 'Mercado Livre:48700000001': { numero: 2, sigla: 'M', tipo: 'envelope', nome: 'Envelope M', volumes: 1, peso: 0.45 },
  'TikTok Shop:330000000000002': { numero: null, faltam: [{ titulo: 'Pote' }] } }, modalidades: { '48700000001': 'Flex' } }, '2026-12-07');
assert.equal(comEmb[0].embalagem.nome, 'Envelope M'); assert.equal(comEmb[0].embalagem.peso, 0.45); assert.equal(comEmb[0].modalidade, 'Flex');
assert.equal(comEmb[1].embalagem.falta, true, 'sem medida avisa o que falta');
const comCanc = montarLote({ items: ITENS, cancelados: [{ rastreio: '330000000000002', motivo: 'cliente desistiu', quando: 1 },
  { rastreio: '3300000041681', canal: 'TikTok', comprador: 'Cliente D', motivo: 'x' }] }, '2026-12-07');
assert.equal(comCanc.length, 3, 'cancelado fora da separação entra para a bancada reconhecer');
assert.equal(comCanc[1].cancelado.motivo, 'cliente desistiu', 'cancelado do lote fica marcado');
assert.equal(comCanc[2].final, '1681'); assert.ok(comCanc[2].cancelado); assert.ok(!comCanc[0].cancelado);
{
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'canc-'));
  let t = 1000;
  const c = require('../src/cancelados').criar({ dados, agora: () => t });
  assert.equal(c.registrar([{ rastreio: '3300000041681', comprador: 'Cliente D' }, { rastreio: 'x' }]), 1, 'rastreio inválido recusado');
  assert.equal(c.registrar([{ rastreio: '3300000041681' }]), 0, 'mesmo rastreio não duplica');
  assert.ok(c.tem('3300000041681')); assert.match(c.pendencias()[0].texto, /tire a etiqueta/);
  assert.equal(require('../src/cancelados').criar({ dados, agora: () => t }).todos().length, 1, 'fica em disco');
  t += 4 * 864e5; assert.equal(c.todos().length, 0, 'vence em 3 dias');
  fs.rmSync(dados, { recursive: true, force: true });
}

function pedir(porta, metodo, rota, corpo, cab = {}) {
  return new Promise((ok, falha) => {
    const dados = corpo ? Buffer.from(JSON.stringify(corpo)) : null;
    const r = http.request({ host: '127.0.0.1', port: porta, method: metodo, path: rota, headers: { 'Content-Type': 'application/json', ...(dados ? { 'Content-Length': dados.length } : {}), ...cab } }, (res) => {
      const p = []; res.on('data', (d) => p.push(d));
      res.on('end', () => { const txt = Buffer.concat(p).toString(); let json = null; try { json = JSON.parse(txt); } catch (_) { /* */ } ok({ status: res.statusCode, json, txt }); });
    });
    r.on('error', falha); if (dados) r.write(dados); r.end();
  });
}

(async () => {
  let relogio = Date.parse('2026-12-07T10:00:00');
  const cfg = {}; let gravado = 0; const marcados = [];
  const b = criar({
    cfg, salvar: () => { gravado++; }, log: () => {}, agora: () => relogio, permitirLocal: true, ip: () => '127.0.0.1',
    lote: async () => ITENS, marcarEmbalado: async (x) => { marcados.push(x); return { ok: true, itens: 2 }; },
  });
  // desligada por padrão: não escuta nada
  let e = await b.aplicar();
  assert.equal(e.ligado, false); assert.equal(e.endereco, '');
  // sem permitirLocal, 127.0.0.1 não serve (só rede local)
  const outra = criar({ cfg: { bancadaRede: { ligado: true, porta: 9181 } }, salvar: () => {}, log: () => {}, ip: () => '127.0.0.1', lote: async () => [], marcarEmbalado: async () => ({}) });
  e = await outra.aplicar();
  assert.equal(e.endereco, ''); assert(/rede local/.test(e.erro));

  await assert.rejects(b.configurar({ usuario: 'ana', senha: 'curta' }), /8 caracteres/);
  await assert.rejects(b.configurar({ usuario: 'A B', senha: '12345678' }), /usuário/);
  const SENHA = require('crypto').randomBytes(9).toString('base64');
  await b.configurar({ usuario: 'ana', senha: SENHA, nome: 'Ana' });
  assert(!JSON.stringify(cfg).includes(SENHA), 'senha nunca em texto no config');
  assert(cfg.bancadaRede.usuarios[0].hash && cfg.bancadaRede.usuarios[0].sal);
  cfg.bancadaRede.porta = 9183;
  e = await b.configurar({ ligado: true });
  assert.equal(e.endereco, 'http://127.0.0.1:9183');
  assert.equal(gravado, 2, "grava ao cadastrar e ao ligar; o que foi recusado não grava");
  const P = 9183;

  let r = await pedir(P, 'GET', '/bancada/lote');
  assert.equal(r.status, 401, 'sem login: 401');
  r = await pedir(P, 'POST', '/bancada/entrar', { usuario: 'ana', senha: SENHA }, { Origin: 'http://192.168.15.50' });
  assert.equal(r.status, 403, 'página de navegador não entra');
  r = await pedir(P, 'POST', '/bancada/entrar', { usuario: 'ana', senha: 'errada123' });
  assert.equal(r.status, 401);
  r = await pedir(P, 'POST', '/bancada/entrar', { usuario: 'ana', senha: SENHA });
  assert.equal(r.status, 200, r.txt);
  const token = r.json.token;
  const auth = { Authorization: `Bearer ${token}` };
  r = await pedir(P, 'GET', '/bancada/lote', null, auth);
  assert.equal(r.status, 200); assert.equal(r.json.total, 2); assert.equal(r.json.embalados, 1);
  assert.equal(r.json.pacotes[0].comprador, 'Cliente A'); assert.equal(r.json.pacotes[0].itens[0].quantidade, 2);
  r = await pedir(P, 'POST', '/bancada/embalado', { group: 'Mercado Livre:48700000001', video: 'v2', operador: 'outro' }, auth);
  assert.equal(r.status, 200); assert.equal(marcados[0].operador, 'ana', 'quem embalou vem do login, não do corpo');
  assert.equal(b.estado().usuarios[0].visto.ip, '127.0.0.1');

  // limite: 5 tentativas por minuto por IP (já foram 3, uma recusada pelo Origin não conta)
  for (let i = 0; i < 3; i++) await pedir(P, 'POST', '/bancada/entrar', { usuario: 'ana', senha: 'errada123' });
  r = await pedir(P, 'POST', '/bancada/entrar', { usuario: 'ana', senha: SENHA });
  assert.equal(r.status, 429, 'sexta tentativa no minuto é barrada');
  relogio += 61000;
  r = await pedir(P, 'POST', '/bancada/entrar', { usuario: 'ana', senha: SENHA });
  assert.equal(r.status, 200, 'depois de 1 minuto volta');

  // token vence em 12 h
  relogio += 12 * 3600 * 1000 + 1;
  r = await pedir(P, 'GET', '/bancada/saude', null, { Authorization: `Bearer ${r.json.token}` });
  assert.equal(r.status, 401, 'token vencido');
  // desativar derruba a sessão
  relogio += 61000;
  r = await pedir(P, 'POST', '/bancada/entrar', { usuario: 'ana', senha: SENHA });
  const t2 = { Authorization: `Bearer ${r.json.token}` };
  await b.configurar({ usuario: 'ana', ativo: false });
  r = await pedir(P, 'GET', '/bancada/saude', null, t2);
  assert.equal(r.status, 401, 'desativado sai na hora');
  await b.configurar({ ligado: false });
  await assert.rejects(pedir(P, 'GET', '/bancada/saude'), (x) => ['ECONNREFUSED', 'ECONNRESET'].includes(x.code), 'desligada: porta fechada');

  // 17/12/2026: saúde sem login só diz que é a ponte e o nome (a bancada acha a ponte na rede por isso);
  // modo local escuta só em 127.0.0.1; credencial do Google só com login e só do tipo App para computador
  {
    const fs = require('fs'); const os = require('os'); const path = require('path');
    const { lerCredencial } = require('../src/bancada-rede');
    const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'brede-'));
    const cfg2 = { bancadaRede: { ligado: false, porta: 9185, usuarios: [] } };
    const b2 = criar({ cfg: cfg2, salvar: () => {}, log: () => {}, ip: () => '', dados, nome: () => 'computador-teste', lote: async () => [], marcarEmbalado: async () => ({}) });
    await b2.configurar({ usuario: 'bia', senha: 'senha-de-teste-1' });
    let e = await b2.configurar({ ligado: true });
    assert.ok(e.erro && !e.endereco, 'modo rede sem IP de rede não liga');
    e = await b2.configurar({ modo: 'local' });
    assert.equal(e.endereco, 'http://127.0.0.1:9185', 'modo local escuta só em 127.0.0.1');
    let r = await pedir(9185, 'GET', '/bancada/saude');
    assert.equal(r.status, 401); assert.equal(r.json.ponte, 'etiqueta'); assert.equal(r.json.nome, 'computador-teste');
    assert.equal(r.json.lote, undefined);
    r = await pedir(9185, 'GET', '/bancada/google-cliente');
    assert.equal(r.status, 401, 'credencial pede login');
    assert.throws(() => lerCredencial('{"web":{"client_id":"1-a.apps.googleusercontent.com"}}'), /App para computador/);
    assert.throws(() => lerCredencial('{"installed":{"client_id":"qualquer"}}'), /client_id/);
    assert.throws(() => lerCredencial('não é json'), /JSON/);
    e = await b2.configurar({ googleCliente: JSON.stringify({ installed: { client_id: '123-abcdef123456.apps.googleusercontent.com', client_secret: 'segredo-de-teste' } }) });
    assert.equal(e.google.final, '123456', 'o painel mostra só o final');
    assert.ok(!JSON.stringify(e).includes('segredo-de-teste'), 'o segredo não aparece no painel');
    r = await pedir(9185, 'POST', '/bancada/entrar', { usuario: 'bia', senha: 'senha-de-teste-1' });
    r = await pedir(9185, 'GET', '/bancada/google-cliente', null, { Authorization: `Bearer ${r.json.token}` });
    assert.equal(r.status, 200); assert.equal(r.json.client_secret, 'segredo-de-teste');
    e = await b2.configurar({ googleCliente: null });
    assert.equal(e.google, null);
    await assert.rejects(b2.configurar({ modo: 'outro' }), /modo/);
    await b2.configurar({ ligado: false });
    fs.rmSync(dados, { recursive: true, force: true });
  }

  // 17/12/2026 (0.5.10): esqueci a senha. Código pelo Resend (falso aqui), resposta igual para qualquer usuário,
  // código vale 15 min e 5 tentativas, troca derruba as sessões, chave nunca aparece no painel nem no log.
  {
    const fs = require('fs'); const os = require('os'); const path = require('path');
    const { mascarar, remetenteValido } = require('../src/bancada-rede');
    assert.equal(mascarar('joana@gmail.com'), 'j***@g***.com');
    assert.ok(remetenteValido('Bancada <nao-responda@exemplo.test>') && remetenteValido('nao-responda@exemplo.test'));
    assert.ok(!remetenteValido('Bancada') && !remetenteValido('<x>'));
    const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'bsenha-'));
    let t = Date.parse('2026-12-17T10:00:00');
    const logs = []; const enviados = []; let falhar = 0;
    const CHAVE = 're_teste_' + require('crypto').randomBytes(6).toString('hex');
    const buscar = async (url, op) => {
      assert.equal(url, 'https://api.resend.com/emails');
      if (falhar > 0) { falhar--; return { ok: false, status: 500, json: async () => ({ message: 'instável' }) }; }
      enviados.push({ auth: op.headers.Authorization, ...JSON.parse(op.body) });
      return { ok: true, status: 200, json: async () => ({ id: 'x' }) };
    };
    const cfg3 = { bancadaRede: { ligado: false, porta: 9186, usuarios: [], modo: 'local' } };
    const b3 = criar({ cfg: cfg3, salvar: () => {}, log: (m) => logs.push(m), ip: () => '', dados, agora: () => t, buscar, esperar: async () => {}, lote: async () => [], marcarEmbalado: async () => ({}) });
    await b3.configurar({ usuario: 'caio', senha: 'senha-antiga-1', email: 'caio@exemplo.test', nome: 'Caio' });
    await b3.configurar({ usuario: 'duda', senha: 'senha-antiga-2' });
    await assert.rejects(b3.configurar({ usuario: 'duda', email: 'sem-arroba' }), /e-mail inválido/);
    await b3.configurar({ ligado: true });
    const P3 = 9186;
    // sem Resend: manda pedir ao administrador
    let r = await pedir(P3, 'POST', '/bancada/esqueci', { usuario: 'caio' });
    assert.equal(r.status, 200); assert.ok(r.json.semEmail); assert.match(r.json.mensagem, /administrador/);
    await assert.rejects(b3.configurar({ resend: { chave: 'errada', remetente: 'a@exemplo.test' } }), /re_/);
    await assert.rejects(b3.configurar({ resend: { chave: CHAVE, remetente: 'Bancada' } }), /remetente/);
    let e = await b3.configurar({ resend: { chave: CHAVE, remetente: 'Bancada <nao-responda@exemplo.test>' } });
    assert.equal(e.resend.final, CHAVE.slice(-4)); assert.ok(!JSON.stringify(e).includes(CHAVE), 'chave não vai ao painel');
    assert.equal(e.usuarios.find((u) => u.usuario === 'caio').email, 'caio@exemplo.test');
    e = await b3.configurar({ resend: { remetente: 'Outro <nao-responda@exemplo.test>' } });
    assert.equal(e.resend.remetente, 'Outro <nao-responda@exemplo.test>', 'trocar o remetente mantém a chave');
    await b3.configurar({ resendTeste: 'adm@exemplo.test' });
    assert.equal(enviados.pop().to[0], 'adm@exemplo.test');
    // resposta igual para quem não existe e quem não tem e-mail
    const r1 = await pedir(P3, 'POST', '/bancada/esqueci', { usuario: 'ninguem' });
    const r2 = await pedir(P3, 'POST', '/bancada/esqueci', { usuario: 'duda' });
    assert.equal(r1.json.mensagem, r2.json.mensagem); assert.equal(enviados.length, 0, 'nada enviado sem e-mail');
    // o Resend falha 2 vezes e passa na 3ª
    falhar = 2;
    r = await pedir(P3, 'POST', '/bancada/esqueci', { usuario: 'Caio' });
    assert.equal(r.status, 200, r.txt); assert.equal(r.json.para, 'c***@e***.test'); assert.equal(r.json.mensagem, r1.json.mensagem);
    assert.equal(enviados.length, 1); assert.equal(enviados[0].auth, `Bearer ${CHAVE}`);
    const codigo = /(\d{6})/.exec(enviados[0].text)[1];
    assert.ok(enviados[0].html.includes(codigo) && /15 minutos/.test(enviados[0].text));
    // pedir de novo no mesmo minuto não manda outro
    r = await pedir(P3, 'POST', '/bancada/esqueci', { usuario: 'caio' });
    assert.equal(enviados.length, 1, 'um pedido por minuto por usuário');
    // sessão aberta antes cai depois da troca
    t += 61000;
    r = await pedir(P3, 'POST', '/bancada/entrar', { usuario: 'caio', senha: 'senha-antiga-1' });
    const antiga = { Authorization: `Bearer ${r.json.token}` };
    t += 61000;
    const errado = codigo === '000000' ? '111111' : '000000';
    r = await pedir(P3, 'POST', '/bancada/redefinir', { usuario: 'caio', codigo: errado, senha: 'senha-nova-123' });
    assert.equal(r.status, 400); assert.match(r.json.erro, /faltam 4/);
    r = await pedir(P3, 'POST', '/bancada/redefinir', { usuario: 'caio', codigo, senha: 'curta' });
    assert.match(r.json.erro, /8 caracteres/);
    r = await pedir(P3, 'POST', '/bancada/redefinir', { usuario: 'caio', codigo, senha: 'senha-nova-123' });
    assert.equal(r.status, 200, r.txt);
    r = await pedir(P3, 'GET', '/bancada/saude', null, antiga);
    assert.equal(r.status, 401, 'sessão antiga caiu');
    t += 61000;
    r = await pedir(P3, 'POST', '/bancada/entrar', { usuario: 'caio', senha: 'senha-nova-123' });
    assert.equal(r.status, 200, 'entra com a senha nova');
    r = await pedir(P3, 'POST', '/bancada/redefinir', { usuario: 'caio', codigo, senha: 'outra-senha-9' });
    assert.match(r.json.erro, /vencido ou inválido/, 'código só vale uma vez');
    // 5 erros anulam; código vencido não serve
    t += 61000; enviados.length = 0;
    await pedir(P3, 'POST', '/bancada/esqueci', { usuario: 'caio' });
    const c2 = /(\d{6})/.exec(enviados[0].text)[1]; const e2 = c2 === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) await pedir(P3, 'POST', '/bancada/redefinir', { usuario: 'caio', codigo: e2, senha: 'senha-nova-456' });
    t += 61000;
    r = await pedir(P3, 'POST', '/bancada/redefinir', { usuario: 'caio', codigo: e2, senha: 'senha-nova-456' });
    assert.match(r.json.erro, /muitas vezes/);
    r = await pedir(P3, 'POST', '/bancada/redefinir', { usuario: 'caio', codigo: c2, senha: 'senha-nova-456' });
    assert.match(r.json.erro, /vencido ou inválido/, 'anulado depois de 5 erros');
    t += 61000; enviados.length = 0;
    await pedir(P3, 'POST', '/bancada/esqueci', { usuario: 'caio' });
    const c3 = /(\d{6})/.exec(enviados[0].text)[1];
    t += 16 * 60000;
    r = await pedir(P3, 'POST', '/bancada/redefinir', { usuario: 'caio', codigo: c3, senha: 'senha-nova-789' });
    assert.match(r.json.erro, /vencido/, 'vence em 15 minutos');
    // o Resend fora do ar: erro claro, sem derrubar nada
    t += 61000; falhar = 3;
    r = await pedir(P3, 'POST', '/bancada/esqueci', { usuario: 'caio' });
    assert.equal(r.status, 502); assert.match(r.json.erro, /tente de novo/);
    assert.ok(!logs.join('\n').includes(CHAVE) && !logs.join('\n').includes(codigo), 'log sem chave e sem código');
    if (process.platform !== 'win32') assert.equal((fs.statSync(path.join(dados, 'resend.json')).mode & 0o777), 0o600, 'chave só para o dono'); // Windows não tem permissão Unix
    e = await b3.configurar({ resend: null });
    assert.equal(e.resend, null);
    await b3.configurar({ ligado: false });
    fs.rmSync(dados, { recursive: true, force: true });
  }

  // na ponte: rota do painel existe e começa desligada
  const p = await subir();
  try {
    const s = await p.pedir('GET', '/api/bancada-rede');
    assert.equal(s.status, 200); assert.equal(s.json.ligado, false); assert.deepEqual(s.json.usuarios, []);
  } finally { await p.parar(); }
  console.log('ok: bancada na rede (login, limite, token, origem, lote, embalado, desligada por padrão)');
})().catch((e) => { console.error(e); process.exit(1); });
