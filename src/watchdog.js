// Watchdog da impressão: health checks a cada 30 s, com alerta visível e autorrecuperação.
// Origem (02/12/2026): um pedido do TikTok ficou 4 h sem etiqueta porque quatro coisas falharam
// juntas (extensão sem falar com a ponte, aba parada em página de erro, conferência dizendo
// "Tudo em dia" sem conferir, térmica travada) e nenhuma avisou ninguém. Regra: nenhuma falha passa
// mais de alguns minutos sem alerta com instrução; o que dá para consertar sozinho é consertado.
//
// Cada check devolve { ok, texto, instrucao, repetir? }. A mudança de estado tem histerese: avisa ao
// entrar em falha, repete a cada 15 min enquanto continuar (a térmica fora de alcance só repete se houver
// etiqueta esperando) e avisa a volta só depois de 2 min estável.
// 03/12/2026: longe de casa a notificação aparecia o tempo todo: repetia a térmica a cada 15 min sem
// nada para imprimir, o sinal fraco alternava "desconectada"/"voltou ao normal" e, ao acordar o Mac,
// avisava que o conector e a extensão tinham parado (eles só estavam dormindo junto).
'use strict';
const fs = require('fs');
const path = require('path');

const MIN = 60 * 1000;
const LIMITES = {
  desconectada: 3 * MIN,     // Bluetooth sem a impressora
  travadaAchados: 3,         // achados seguidos com "não aceita conexão"
  filaParada: 2 * MIN,       // etiqueta em erro ou esperando
  semPulso: 5 * MIN,         // extensão sem falar com a ponte (automação do TikTok ligada)
  abaParada: 6 * MIN,        // aba da automação sem sinal (o background já recarrega em 3 min)
  conferencia: 3 * MIN,      // automação sem conseguir conferir
  conectorMudo: 60 * 1000,   // conector Bluetooth sem informar
  kickstartIntervalo: 5 * MIN,
  repetir: 15 * MIN,
  estavel: 2 * MIN,          // tempo bom antes de avisar "voltou ao normal" (sinal que vai e volta)
  dormiu: 2 * MIN,           // intervalo entre rodadas maior que isto = o Mac dormiu
  acordando: 3 * MIN,        // depois de acordar, dá tempo do conector e da extensão voltarem
};

function criarWatchdog({ ler, agora = () => Date.now(), notificar = () => {}, reiniciarConector = () => {}, registrar = () => {} }) {
  const mem = { desconectadaDesde: null, filaDesde: null, conferenciaDesde: null, inicio: agora(), kickstart: 0, acordou: 0, ultimaRodada: 0 };
  const estados = new Map(); // nome -> { ok, desde, avisado, texto, instrucao }
  let pulso = null; // último pulso da extensão

  const CHECKS = {
    'impressora.conexao': (s, t) => {
      if (!s.usaBluetooth || !s.conectorRodando) { mem.desconectadaDesde = null; return { ok: true }; }
      // solta de propósito (livre para outros aparelhos depois de 1 min parada) também é normal
      if (s.ble.conectada || s.ble.solta) { mem.desconectadaDesde = null; return { ok: true }; }
      mem.desconectadaDesde = mem.desconectadaDesde || t;
      const min = Math.floor((t - mem.desconectadaDesde) / MIN);
      // impressora desligada sem nada para imprimir e sem automação não é falha
      if (!(s.temTrabalho || s.automacaoLigada)) return { ok: true };
      // sinal que vai e volta: se já estava em falha, caiu de novo não espera outros 3 min
      const jaFalhando = (estados.get('impressora.conexao') || {}).ok === false;
      if (!jaFalhando && t - mem.desconectadaDesde < LIMITES.desconectada) return { ok: true };
      return { ok: false, texto: `Térmica desconectada há ${min} min`, instrucao: 'Confira se a OIA-8370-B está ligada e perto do computador.',
        repetir: !!s.temTrabalho }; // fora de casa sem etiqueta esperando: avisa uma vez só
    },
    'impressora.travada': (s) => {
      if (!s.usaBluetooth || s.ble.conectada || (s.ble.achadosSemConexao || 0) < LIMITES.travadaAchados) return { ok: true };
      return { ok: false, texto: 'Térmica travada: ela aparece no Bluetooth mas recusa a conexão', instrucao: 'Desligue e ligue a OIA-8370-B no botão.' };
    },
    'fila.parada': (s, t) => {
      const presas = s.pedidos.filter((p) => (p.estado === 'erro' || (p.estado === 'aguardando' && s.imprimirDireto)) && t - new Date(p.hora).getTime() > LIMITES.filaParada && t - new Date(p.hora).getTime() < 24 * 60 * MIN);
      if (!presas.length) return { ok: true };
      const nomes = presas.slice(0, 3).map((p) => p.nome || p.id).join(', ');
      return { ok: false, texto: `${presas.length} etiqueta(s) presa(s) na fila: ${nomes}${presas.length > 3 ? '…' : ''}`, instrucao: 'Abra a Fila no painel e reimprima ou descarte.' };
    },
    'extensao.pulso': (s, t) => {
      if (!s.automacaoTikTok) return { ok: true };
      const ultimo = Math.max(pulso ? pulso.quando : mem.inicio, mem.acordou);
      if (t - ultimo > LIMITES.semPulso) return { ok: false, texto: 'A extensão do Chrome parou de falar com a ponte', instrucao: 'Abra o Chrome; se já estiver aberto, recarregue a extensão em chrome://extensions.' };
      if (pulso && pulso.automacao && pulso.sinalAba && t - Math.max(pulso.sinalAba, mem.acordou) > LIMITES.abaParada) return { ok: false, texto: 'A aba da automação do TikTok está parada', instrucao: 'Confira a aba fixada do TikTok no Chrome (login ou página de erro).' };
      return { ok: true };
    },
    'tiktok.conferencia': (s, t) => {
      const ruim = pulso && pulso.automacao && pulso.conferencia && pulso.conferencia !== 'ok' && t - pulso.quando < LIMITES.semPulso;
      if (!ruim) { mem.conferenciaDesde = null; return { ok: true }; }
      mem.conferenciaDesde = mem.conferenciaDesde || t;
      if (t - mem.conferenciaDesde < LIMITES.conferencia) return { ok: true };
      return { ok: false, texto: 'A automação do TikTok não consegue conferir as etiquetas', instrucao: 'Recarregue a extensão em chrome://extensions e a aba fixada do TikTok.' };
    },
    'conector.rodando': (s, t) => {
      if (!s.usaBluetooth || !s.conectorInstalado) return { ok: true };
      const mudo = t - (s.ble.quando || 0) > LIMITES.conectorMudo;
      if (!mudo) return { ok: true };
      if (t - mem.acordou < LIMITES.acordando) return { ok: true }; // acabou de acordar: ele volta sozinho
      if (t - mem.kickstart > LIMITES.kickstartIntervalo) {
        mem.kickstart = t;
        registrar('conector Bluetooth sem informar: reiniciando o serviço');
        try { reiniciarConector(); } catch (e) { registrar(`não reiniciou o conector: ${e.message}`); }
      }
      if (t - Math.max(s.ble.quando || mem.inicio, mem.acordou) < 3 * MIN) return { ok: true }; // dá tempo de voltar sozinho
      return { ok: false, texto: 'O conector Bluetooth parou', instrucao: 'Reinicie o computador se não voltar em alguns minutos.' };
    },
  };

  function rodar() {
    const t = agora();
    // o Mac dormiu (rodadas a cada 30 s; aqui o intervalo foi bem maior): tudo parou junto com ele.
    // Recomeça as contagens em vez de acusar o conector e a extensão de terem parado.
    if (mem.ultimaRodada && t - mem.ultimaRodada > LIMITES.dormiu) {
      mem.acordou = t; mem.desconectadaDesde = null; mem.conferenciaDesde = null;
      registrar(`o computador ficou ${Math.round((t - mem.ultimaRodada) / MIN)} min sem rodar (dormiu); contagens recomeçadas`);
    }
    mem.ultimaRodada = t;
    let s;
    try { s = ler(); } catch (e) { registrar(`watchdog não leu o estado: ${e.message}`); return; }
    for (const [nome, check] of Object.entries(CHECKS)) {
      let r;
      try { r = check(s, t); } catch (e) { r = { ok: true }; registrar(`check ${nome} falhou: ${e.message}`); }
      const ant = estados.get(nome) || { ok: true };
      if (!r.ok) {
        const novo = ant.ok;
        const e = { ok: false, desde: novo ? t : ant.desde, avisado: ant.avisado || 0, texto: r.texto, instrucao: r.instrucao };
        if (novo || (r.repetir !== false && t - e.avisado >= LIMITES.repetir)) {
          e.avisado = t;
          registrar(`ALERTA ${nome}: ${r.texto}. ${r.instrucao}`);
          notificar(r.texto, r.instrucao, true);
        }
        estados.set(nome, e);
      } else if (!ant.ok) {
        // só avisa a volta depois de um tempo estável; se cair de novo antes, segue a mesma falha, sem
        // novo alerta (o sinal fraco alternava "desconectada" e "voltou ao normal")
        const okDesde = ant.okDesde || t;
        if (t - okDesde >= LIMITES.estavel) {
          registrar(`OK ${nome}: voltou ao normal (${ant.texto})`);
          notificar('Voltou ao normal', ant.texto, false);
          estados.set(nome, { ok: true, desde: t });
        } else estados.set(nome, { ...ant, okDesde });
      } else if (!estados.has(nome)) estados.set(nome, { ok: true, desde: t });
    }
  }

  return {
    rodar,
    receberPulso(p) { pulso = { ...p, quando: agora() }; },
    falhas: () => [...estados.entries()].filter(([, e]) => !e.ok).map(([nome, e]) => ({ tipo: 'saude', check: nome, texto: `${e.texto}. ${e.instrucao}` })),
    detalhe: () => ({
      ok: [...estados.values()].every((e) => e.ok),
      pulso,
      checks: Object.keys(CHECKS).map((nome) => ({ nome, ...(estados.get(nome) || { ok: true }) })),
    }),
    LIMITES,
  };
}

// Notificação do macOS com som (silenciosa entre 22h e 7h) e log em arquivo com data e hora.
function notificadorMac({ ativo }) {
  return (titulo, texto, ruim) => {
    if (!ativo) return;
    const h = new Date().getHours();
    const som = ruim && h >= 7 && h < 22 ? ' sound name "Basso"' : '';
    require('./plataforma').notificar(titulo, texto, !!som);
  };
}
function registradorArquivo(pasta, logGeral) {
  return (msg) => {
    const agora = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().replace('T', ' ').slice(0, 19);
    try { fs.appendFileSync(path.join(pasta, 'watchdog.log'), `${agora} ${msg}\n`); } catch (_) { /* sem disco */ }
    if (logGeral) logGeral(`watchdog: ${msg}`);
  };
}

module.exports = { criarWatchdog, notificadorMac, registradorArquivo, LIMITES };
