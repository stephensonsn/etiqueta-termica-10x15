// Watchdog (doc/WATCHDOG.md): uma falha de 02/12/2026 por check, com relógio falso.
// Cada caso falha sem o watchdog: hoje nada avisava.
'use strict';
const assert = require('assert');
const { criarWatchdog } = require('../src/watchdog');

const MIN = 60 * 1000;
function montar(estadoInicial) {
  const relogio = { t: 1_800_000_000_000 };
  const avisos = [];
  const kicks = [];
  let s = { ble: { quando: relogio.t, conectada: true }, usaBluetooth: true, conectorInstalado: true, conectorRodando: true, pedidos: [], imprimirDireto: true, temTrabalho: false, automacaoLigada: true, automacaoTikTok: false, ...estadoInicial };
  const w = criarWatchdog({ ler: () => s, agora: () => relogio.t, notificar: (titulo, texto, ruim) => avisos.push({ titulo, ruim }), reiniciarConector: () => kicks.push(relogio.t) });
  const passar = (ms) => { for (let x = 0; x < ms; x += 30000) { relogio.t += 30000; if (s.ble.manterVivo) s.ble.quando = relogio.t; w.rodar(); } };
  return { w, relogio, avisos, kicks, mudar: (m) => { s = { ...s, ...m, ble: { ...s.ble, ...(m.ble || {}) } }; }, passar };
}
const ruins = (a) => a.filter((x) => x.ruim);

// 1) térmica desconectada com etiqueta esperando: alerta depois de 3 min, repete em 15 min, avisa a volta
{
  const m = montar({ ble: { quando: 0, conectada: false, manterVivo: true }, temTrabalho: true });
  m.passar(2 * MIN);
  assert.strictEqual(ruins(m.avisos).length, 0, 'antes de 3 min não avisa');
  m.passar(2 * MIN);
  assert.strictEqual(ruins(m.avisos).length, 1, 'desconectada há 3 min: um alerta');
  assert.match(m.avisos[0].titulo, /desconectada/);
  m.passar(10 * MIN);
  assert.strictEqual(ruins(m.avisos).length, 1, 'não repete antes de 15 min');
  m.passar(6 * MIN);
  assert.strictEqual(ruins(m.avisos).length, 2, 'repete depois de 15 min');
  m.mudar({ ble: { conectada: true } });
  m.passar(30000);
  assert.ok(!m.avisos.some((x) => !x.ruim), 'volta ao normal só depois de 2 min estável');
  m.passar(2 * MIN);
  assert.ok(m.avisos.some((x) => !x.ruim && /normal/i.test(x.titulo)), 'avisa que voltou ao normal');
  assert.ok(m.w.detalhe().ok, 'detalhe volta a ok');
}

// 03/12/2026: longe de casa (automação ligada, nada esperando): um aviso só, sem repetir a cada 15 min
{
  const m = montar({ ble: { quando: 0, conectada: false, manterVivo: true } });
  m.passar(4 * MIN);
  assert.strictEqual(ruins(m.avisos).length, 1, 'avisa uma vez que a térmica sumiu');
  m.passar(3 * 60 * MIN);
  assert.strictEqual(ruins(m.avisos).length, 1, 'fora de casa por 3 h: não repete');
  m.mudar({ temTrabalho: true });
  m.passar(30000);
  assert.strictEqual(ruins(m.avisos).length, 2, 'chegou etiqueta para imprimir: avisa de novo');
}

// 03/12/2026: sinal fraco que vai e volta não alterna "desconectada" e "voltou ao normal"
{
  const m = montar({ ble: { quando: 0, conectada: false, manterVivo: true } });
  m.passar(4 * MIN);
  for (let i = 0; i < 6; i++) { m.mudar({ ble: { conectada: true } }); m.passar(MIN); m.mudar({ ble: { conectada: false } }); m.passar(MIN); }
  assert.strictEqual(m.avisos.length, 1, `um aviso só em 12 min de vai e volta (teve ${m.avisos.map((a) => a.titulo).join(' | ')})`);
}

// 03/12/2026: o Mac dormiu (tampa fechada): ao acordar não acusa conector nem extensão parados
{
  const m = montar({ ble: { quando: 1_800_000_000_000, conectada: true }, automacaoTikTok: true });
  m.w.receberPulso({ automacao: true, sinalAba: m.relogio.t, conferencia: 'ok' });
  m.passar(30000);
  m.relogio.t += 45 * MIN; // dormindo: nada roda, nada informa
  m.passar(30000); // 1ª rodada ao acordar: conector e extensão ainda não falaram
  m.passar(30000);
  m.mudar({ ble: { manterVivo: true, quando: m.relogio.t } }); // voltam logo depois
  m.w.receberPulso({ automacao: true, sinalAba: m.relogio.t, conferencia: 'ok' });
  m.passar(3 * MIN);
  assert.strictEqual(m.kicks.length, 0, 'não reinicia o conector só porque o Mac dormiu');
  assert.strictEqual(ruins(m.avisos).length, 0, `nenhum alerta ao acordar (teve ${m.avisos.map((a) => a.titulo).join(' | ')})`);
  m.mudar({ ble: { manterVivo: false } });
  m.passar(5 * MIN);
  assert.ok(m.kicks.length >= 1, 'depois de acordar, conector mudo de verdade ainda é reiniciado');
}

// impressora desligada sem trabalho e sem automação não é falha
{
  const m = montar({ ble: { quando: 0, conectada: false, manterVivo: true }, automacaoLigada: false });
  m.passar(20 * MIN);
  assert.strictEqual(ruins(m.avisos).length, 0, 'desligada à toa não alerta');
}

// 2) térmica travada: 3 achados seguidos com "não aceita conexão"
{
  const m = montar({ ble: { quando: 0, conectada: false, achadosSemConexao: 2, manterVivo: true }, automacaoLigada: false });
  m.passar(30000);
  assert.ok(!m.w.falhas().some((f) => f.check === 'impressora.travada'), '2 achados ainda não');
  m.mudar({ ble: { achadosSemConexao: 3 } });
  m.passar(30000);
  const f = m.w.falhas().find((x) => x.check === 'impressora.travada');
  assert.ok(f && /desligue e ligue/i.test(f.texto), 'travada pede para desligar e ligar');
}

// 3) etiqueta presa na fila há mais de 2 min
{
  const m = montar({ ble: { manterVivo: true } });
  m.mudar({ pedidos: [{ id: 'x1', nome: 'Isthefany', estado: 'erro', hora: new Date(m.relogio.t).toISOString() }] });
  m.passar(MIN);
  assert.ok(!m.w.falhas().some((f) => f.check === 'fila.parada'), 'erro recente ainda não');
  m.passar(2 * MIN);
  assert.ok(m.w.falhas().some((f) => f.check === 'fila.parada' && /Isthefany/.test(f.texto)), 'presa há 2 min alerta com o nome');
}

// 4) extensão sem pulso com automação do TikTok ligada (o CORS de 29/11)
{
  const m = montar({ ble: { manterVivo: true }, automacaoTikTok: true });
  m.w.receberPulso({ automacao: true, sinalAba: m.relogio.t, conferencia: 'ok' });
  m.passar(4 * MIN);
  assert.ok(!m.w.falhas().some((f) => f.check === 'extensao.pulso'), 'pulso recente ok');
  m.passar(2 * MIN);
  assert.ok(m.w.falhas().some((f) => f.check === 'extensao.pulso' && /extensão/.test(f.texto)), 'sem pulso há 5 min alerta');
  m.w.receberPulso({ automacao: true, sinalAba: m.relogio.t - 10 * MIN, conferencia: 'ok' });
  m.passar(30000);
  assert.ok(m.w.falhas().some((f) => f.check === 'extensao.pulso' && /aba/.test(f.texto)), 'pulso com aba parada alerta a aba');
}
{
  const m = montar({ ble: { manterVivo: true }, automacaoTikTok: false });
  m.passar(30 * MIN);
  assert.ok(!m.w.falhas().some((f) => f.check === 'extensao.pulso'), 'automação desligada não cobra pulso');
}

// 5) conferência que não confere (dizia "Tudo em dia")
{
  const m = montar({ ble: { manterVivo: true }, automacaoTikTok: true });
  const pulsar = () => m.w.receberPulso({ automacao: true, sinalAba: m.relogio.t, conferencia: 'sem-ponte' });
  pulsar(); m.passar(MIN); pulsar(); m.passar(MIN); pulsar(); m.passar(MIN); pulsar(); m.passar(MIN);
  assert.ok(m.w.falhas().some((f) => f.check === 'tiktok.conferencia'), 'sem conferir há 3 min alerta');
}

// 6) conector mudo: reinicia no máximo 1 vez a cada 5 min
{
  const m = montar({ ble: { quando: 1_800_000_000_000, conectada: true }, automacaoLigada: false });
  m.passar(90000);
  assert.strictEqual(m.kicks.length, 1, 'mudo há 60 s: reinicia o conector');
  m.passar(3 * MIN);
  assert.strictEqual(m.kicks.length, 1, 'não reinicia de novo antes de 5 min');
  assert.ok(m.w.falhas().some((f) => f.check === 'conector.rodando'), 'continua mudo: alerta');
  m.passar(2.5 * MIN);
  assert.strictEqual(m.kicks.length, 2, 'depois de 5 min tenta de novo');
}

// térmica solta de propósito (livre para outros aparelhos depois de 1 min parada): nunca alerta
{
  const m = montar({ temTrabalho: true });
  for (let i = 0; i < 60; i++) { m.mudar({ ble: { quando: m.relogio.t, conectada: false, solta: true } }); m.passar(30000); }
  assert.strictEqual(ruins(m.avisos).length, 0, 'solta para outros aparelhos não é desconectada');
}

console.log('ok watchdog: alerta, repete só com etiqueta esperando, volta estável, ignora o Mac dormindo e reinicia o conector com limite; solta para outros aparelhos é normal');
