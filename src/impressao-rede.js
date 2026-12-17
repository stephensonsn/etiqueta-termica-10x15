// Imprimir em outro computador da casa (17/12/2026). Este computador (ex.: o notebook) não tem a térmica;
// o outro (ex.: o Mac com a térmica no Bluetooth) recebe as etiquetas prontas pela rede e imprime.
// Lado de quem manda. O lado de quem recebe é bancada-rede.js (/imprimir/receber), com login e só na rede local.
//  - achar(): procura na rede local quem responde na 9180 como ponte de etiquetas;
//  - parear(): entra uma vez com usuário e senha cadastrados lá e guarda só a chave do aparelho (a senha não fica);
//  - enviar(): manda a etiqueta (PNG 1 bit) com uma chave única; reenviar a mesma não duplica do outro lado.
// Tudo com tempo-limite pelo tamanho, até 3 tentativas com espera crescente e registro no log da ponte.
'use strict';
const os = require('os');

const PORTA = 9180;
const ipPrivado = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(String(ip || ''));

function criar({ cfg, salvar, log, buscar = (...a) => fetch(...a), esperar = (ms) => new Promise((ok) => setTimeout(ok, ms)), agora = Date.now, interfaces = os.networkInterfaces, permitirLocal = false }) {
  const cx = () => cfg.conexao || {};
  const destino = () => (cx().computador && typeof cx().computador === 'object' ? cx().computador : null);
  let vivoEm = 0, motivo = 'ainda não conferi o outro computador';

  const url = (d, rota) => `http://${d.host}:${d.porta || PORTA}${rota}`;
  const meuNome = () => String(os.hostname() || 'computador').replace(/\.local$/i, '').slice(0, 40);

  // Quem responde como ponte de etiquetas na rede local (sem login a saúde diz 401 com o nome do computador)
  async function achar({ porta = PORTA, tempo = 900, paralelo = 48 } = {}) {
    const meus = [];
    for (const ends of Object.values(interfaces() || {})) for (const e of ends || []) if ((e.family === 'IPv4' || e.family === 4) && !e.internal && ipPrivado(e.address)) meus.push(e.address);
    const alvos = [];
    for (const ip of meus) { const base = ip.split('.').slice(0, 3).join('.'); for (let i = 1; i < 255; i++) { const a = `${base}.${i}`; if (a !== ip && !alvos.includes(a)) alvos.push(a); } }
    const achados = [];
    let i = 0;
    async function trabalhar() {
      while (i < alvos.length) {
        const host = alvos[i++];
        try {
          const r = await buscar(`http://${host}:${porta}/bancada/saude`, { signal: AbortSignal.timeout(tempo) });
          const j = await r.json().catch(() => ({}));
          if (j && j.ponte === 'etiqueta') achados.push({ host, porta, nome: String(j.nome || host).slice(0, 60) });
        } catch (_) { /* ninguém nesse endereço */ }
      }
    }
    await Promise.all(Array.from({ length: Math.min(paralelo, alvos.length) }, trabalhar));
    log(`rede: procurei ${alvos.length} endereço(s); ${achados.length} computador(es) com a ponte`);
    return achados.sort((a, b) => a.nome.localeCompare(b.nome));
  }

  async function parear({ host, porta = PORTA, usuario, senha, nome = '' }) {
    if (!ipPrivado(host) && !(permitirLocal && host === '127.0.0.1')) throw new Error('o endereço precisa ser da rede local (10.x, 172.16-31.x ou 192.168.x)');
    const r = await buscar(`http://${host}:${porta}/bancada/entrar`, {
      method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario, senha, aparelho: meuNome() }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.aparelho) throw new Error(j.erro || `o outro computador recusou (${r.status})`);
    cfg.conexao = { ...cx(), tipo: 'computador', computador: { host, porta, nome: String(j.nome || nome || host).slice(0, 60), usuario: j.usuario, chave: j.aparelho, pareadoEm: agora() } };
    salvar();
    log(`rede: pareado com ${cfg.conexao.computador.nome} (${host}) como ${j.usuario}`);
    vivoEm = 0; await conferir();
    return estado();
  }

  function esquecer() {
    if (cx().computador) { cfg.conexao = { ...cx(), computador: null, tipo: cx().tipo === 'computador' ? 'ble' : cx().tipo }; salvar(); log('rede: pareamento com o outro computador apagado daqui'); }
    vivoEm = 0; motivo = 'sem computador pareado';
    return estado();
  }

  // O outro computador responde e aceita impressões? Guardado por 45 s para conexoesDisponiveis (que é síncrona)
  async function conferir() {
    const d = destino();
    if (!d || cx().tipo !== 'computador') { vivoEm = 0; motivo = 'sem computador pareado'; return false; }
    try {
      const r = await buscar(url(d, '/bancada/saude'), { headers: { Authorization: `Aparelho ${d.chave}` }, signal: AbortSignal.timeout(4000) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { vivoEm = 0; motivo = `${d.nome} não reconhece mais este computador: pareie de novo`; return false; }
      if (!r.ok) throw new Error(`respondeu ${r.status}`);
      if (!j.recebeImpressoes) { vivoEm = 0; motivo = `${d.nome} está com "receber impressões" desligado`; return false; }
      vivoEm = agora(); motivo = ''; return true;
    } catch (e) {
      vivoEm = 0; motivo = `${d.nome} não respondeu na rede (desligado ou em outra rede)`; return false;
    }
  }
  const vivo = () => !!destino() && cx().tipo === 'computador' && agora() - vivoEm < 45000;

  async function enviar(etiqueta) {
    const d = destino();
    if (!d) throw new Error('sem computador pareado para imprimir');
    const corpo = JSON.stringify({ computador: meuNome(), etiquetas: [etiqueta] });
    const tempo = Math.min(15000 + Math.ceil(corpo.length / 1024) * 40, 120000); // base + por KB, com teto
    let ultimo = null;
    for (let t = 0; t < 3; t++) {
      if (t) await esperar(1500 * 2 ** (t - 1));
      try {
        const r = await buscar(url(d, '/imprimir/receber'), { method: 'POST', signal: AbortSignal.timeout(tempo), headers: { 'Content-Type': 'application/json', Authorization: `Aparelho ${d.chave}` }, body: corpo });
        const j = await r.json().catch(() => ({}));
        const um = (j.etiquetas || [])[0];
        if (r.ok && um && um.ok) { vivoEm = agora(); return { computador: d.nome, repetida: !!um.repetida }; }
        ultimo = new Error((um && um.erro) || j.erro || `${d.nome} recusou (${r.status})`);
        if (r.status === 401) { vivoEm = 0; motivo = `${d.nome} não reconhece mais este computador: pareie de novo`; break; }
        if (r.status === 403 || r.status === 413 || (r.ok && um && !um.ok) || r.status === 503) break; // não adianta repetir agora
      } catch (e) {
        ultimo = new Error(`${d.nome} não respondeu na rede (${e.name === 'TimeoutError' ? 'passou do tempo' : 'desligado ou em outra rede'})`);
      }
      log(`rede: envio para ${d.nome} falhou (tentativa ${t + 1}): ${ultimo.message}`);
    }
    vivoEm = 0; motivo = ultimo.message;
    throw ultimo;
  }

  function estado() {
    const d = destino();
    return { ativo: cx().tipo === 'computador', computador: d ? { host: d.host, porta: d.porta || PORTA, nome: d.nome, usuario: d.usuario, pareadoEm: d.pareadoEm || 0 } : null, vivo: vivo(), motivo: vivo() ? '' : motivo };
  }

  return { achar, parear, esquecer, conferir, vivo, enviar, estado, motivo: () => motivo };
}

module.exports = { criar, PORTA };
