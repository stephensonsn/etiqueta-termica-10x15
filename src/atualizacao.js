// Atualização do programa pelo painel (17/12/2026): mostra a versão instalada, procura a última publicada no
// GitHub, mostra as novidades e pede a instalação ao atualizador do sistema.
// - A ponte NÃO roda o atualizador como processo filho: a instalação derruba a ponte e o filho iria junto.
//   Ela grava logs/atualizar-pedido.json e aciona o serviço de atualização do próprio sistema
//   (Mac: LaunchAgent br.local.etiqueta-ml.atualizar; Windows: tarefa "Etiqueta Termica 10x15 - atualizar").
// - Quem instala é scripts/atualizar-mac.sh ou windows/atualizar.ps1; eles escrevem o passo em
//   logs/atualizar-estado.json, que a tela lê.
// - Arquivo de soma que ainda não existe (404) = ainda não há versão nova para este sistema; não é erro.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { execFile } = require('child_process');

const SITE = 'https://github.com/stephensonsn/etiqueta-termica-10x15/releases';
const API = 'https://api.github.com/repos/stephensonsn/etiqueta-termica-10x15/releases/latest';
const SEIS_HORAS = 6 * 60 * 60 * 1000;
const ROTULO_MAC = 'br.local.etiqueta-ml.atualizar';
const TAREFA_WINDOWS = 'Etiqueta Termica 10x15 - atualizar';

// "0.5.12" > "0.5.9"
function comparar(a, b) {
  const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0), pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}

// lê a soma publicada: { versao, soma } ou null
function lerSoma(txt, windows) {
  const re = windows ? /([0-9a-fA-F]{64})\s+\*?EtiquetaTermica-Setup-(\d+\.\d+\.\d+)\.exe/ : /([0-9a-fA-F]{64})\s+\*?EtiquetaTermica-(\d+\.\d+\.\d+)\.dmg/;
  const m = String(txt || '').match(re);
  return m ? { soma: m[1].toLowerCase(), versao: m[2] } : null;
}

// "## Novidade da X" das notas da versão: as versões depois da instalada, até a última, no máximo 3.
// Sem a seção (notas curtas), devolve lista vazia.
function novidades(notas, instalada, ultima, max = 3) {
  const secoes = [];
  let atual = null;
  for (const linha of String(notas || '').split(/\r?\n/)) {
    const m = linha.match(/^##\s+Novidades?\s+da\s+(\d+\.\d+\.\d+)\s*$/i);
    if (m) { atual = { versao: m[1], itens: [] }; secoes.push(atual); continue; }
    if (/^#{1,2}\s/.test(linha)) { atual = null; continue; }
    if (!atual) continue;
    const limpo = linha.replace(/\*\*/g, '').replace(/`/g, '');
    if (/^- /.test(limpo)) atual.itens.push(limpo.slice(2).trim());
    else if (/^\s+- /.test(limpo) && atual.itens.length) atual.itens[atual.itens.length - 1] += ' ' + limpo.trim().slice(2).trim();
    else if (limpo.trim() && atual.itens.length) atual.itens[atual.itens.length - 1] += ' ' + limpo.trim();
  }
  return secoes
    .filter((s) => comparar(s.versao, instalada) > 0 && (!ultima || comparar(s.versao, ultima) <= 0) && s.itens.length)
    .sort((a, b) => comparar(b.versao, a.versao))
    .slice(0, max)
    .map((s) => ({ versao: s.versao, itens: s.itens.slice(0, 8).map((t) => (t.length > 400 ? t.slice(0, 397) + '…' : t)) }));
}

// GET com redirecionamento (o latest/download do GitHub manda para outro endereço); 404 vira { status: 404 }
function baixarTexto(url, { limite = 15000, saltos = 5 } = {}) {
  return new Promise((ok, erro) => {
    const mod = url.startsWith('https:') ? https : http;
    const req = mod.get(url, { headers: { 'User-Agent': 'etiqueta-termica-atualizacao', Accept: '*/*' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && saltos > 0) {
        res.resume();
        return ok(baixarTexto(new URL(res.headers.location, url).toString(), { limite, saltos: saltos - 1 }));
      }
      const partes = []; let tam = 0;
      res.on('data', (d) => { tam += d.length; if (tam > 2 * 1024 * 1024) { req.destroy(new Error('resposta grande demais')); return; } partes.push(d); });
      res.on('end', () => ok({ status: res.statusCode, txt: Buffer.concat(partes).toString('utf8') }));
    });
    req.on('error', erro);
    req.setTimeout(limite, () => req.destroy(new Error(`sem resposta em ${Math.round(limite / 1000)} s`)));
  });
}

// 3 tentativas com espera crescente; 404 não tenta de novo
async function comTentativas(fn, { tentativas = 3, espera = 2000, dormir = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let ultimo;
  for (let i = 1; i <= tentativas; i++) {
    try {
      const r = await fn();
      if (r.status === 404 || (r.status >= 200 && r.status < 300)) return r;
      ultimo = new Error(`o GitHub respondeu ${r.status}`);
    } catch (e) { ultimo = e; }
    if (i < tentativas) await dormir(espera * i);
  }
  throw ultimo;
}

function criar({ raiz, dados, cfg, log = () => {}, windows = process.platform === 'win32', site = process.env.ETIQUETA_ATUALIZACAO_URL || SITE,
  api = process.env.ETIQUETA_ATUALIZACAO_API || (process.env.ETIQUETA_ATUALIZACAO_URL ? '' : API), baixar = baixarTexto, acionar, dormir } = {}) {
  const logs = path.join(dados, 'logs');
  const ARQ = path.join(logs, 'atualizacao.json');
  const PEDIDO = path.join(logs, 'atualizar-pedido.json');
  const ANDAMENTO = path.join(logs, 'atualizar-estado.json');
  const lerJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
  const gravar = (f, o) => { fs.mkdirSync(logs, { recursive: true }); const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(o, null, 2)); fs.renameSync(tmp, f); };
  const instalada = () => { try { return JSON.parse(fs.readFileSync(path.join(raiz, 'package.json'), 'utf8')).version || ''; } catch (_) { return ''; } };
  let info = lerJson(ARQ) || {};
  let procurando = null;

  async function procurar() {
    if (procurando) return procurando;
    procurando = (async () => {
      const agora = new Date().toISOString();
      const versaoLocal = instalada();
      try {
        const r = await comTentativas(() => baixar(`${site}/latest/download/SHA256-${windows ? 'windows' : 'mac'}.txt`), { dormir });
        if (r.status === 404) {
          info = { ...info, instalada: versaoLocal, ultima: '', soma: '', novidades: [], procuradoEm: agora, erro: '', semPublicacao: true };
        } else {
          const s = lerSoma(r.txt, windows);
          if (!s) throw new Error('o arquivo de soma da versão nova não foi reconhecido');
          let notas = info.notasVersao === s.versao ? info.notas : '';
          if (!notas && api) {
            try { const n = await comTentativas(() => baixar(api), { dormir }); if (n.status === 200) notas = String((JSON.parse(n.txt) || {}).body || '').slice(0, 200000); } catch (_) { /* sem novidades: segue */ }
          }
          info = { instalada: versaoLocal, ultima: s.versao, soma: s.soma, notas, notasVersao: s.versao, novidades: novidades(notas, versaoLocal, s.versao), procuradoEm: agora, erro: '', semPublicacao: false };
        }
      } catch (e) {
        info = { ...info, instalada: versaoLocal, procuradoEm: agora, erro: e.message };
        log(`atualização: não deu para procurar versão nova (${e.message})`);
      }
      try { gravar(ARQ, info); } catch (_) { /* só cache */ }
      return estado();
    })();
    try { return await procurando; } finally { procurando = null; }
  }

  function estado() {
    const versaoLocal = instalada();
    const and = lerJson(ANDAMENTO);
    const pedido = lerJson(PEDIDO);
    // andamento só vale se for recente (o atualizador grava a cada passo) ou se ainda houver pedido
    const recente = and && and.em && Date.now() - Date.parse(and.em) < 4 * 60 * 60 * 1000;
    const disponivel = !!info.ultima && comparar(info.ultima, versaoLocal) > 0;
    return {
      instalada: versaoLocal, ultima: info.ultima || '', disponivel,
      novidades: disponivel ? novidades(info.notas || '', versaoLocal, info.ultima) : [],
      procuradoEm: info.procuradoEm || '', erro: info.erro || '', semPublicacao: !!info.semPublicacao,
      sozinho: cfg ? cfg.atualizarSozinho !== false : true, sistema: windows ? 'windows' : 'mac',
      pedido: pedido ? { em: pedido.em, versao: pedido.versao } : null,
      andamento: recente || pedido ? and : null,
    };
  }

  function acionarSistema() {
    return new Promise((ok, erro) => {
      const fim = (e) => (e ? erro(new Error(windows ? 'A tarefa de atualização não está instalada neste computador. Rode o instalador novo uma vez.' : 'O serviço de atualização não está instalado neste Mac. Rode o instalador novo (.dmg) uma vez.')) : ok());
      if (windows) {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Start-ScheduledTask -TaskName '${TAREFA_WINDOWS}'`], { timeout: 30000, windowsHide: true }, fim);
      } else {
        // ETIQUETA_ROTULO: instalação com outro rótulo (o instalar.sh aceita ROTULO; usado na prova de ponta a ponta)
        const rotulo = process.env.ETIQUETA_ROTULO ? `${process.env.ETIQUETA_ROTULO}.atualizar` : ROTULO_MAC;
        execFile('launchctl', ['kickstart', `gui/${process.getuid()}/${rotulo}`], { timeout: 30000 }, fim);
      }
    });
  }

  async function instalar() {
    const e = estado();
    if (!e.disponivel) return { ...e, erro: `já está na última versão (${e.instalada})` };
    const em = new Date().toISOString();
    gravar(PEDIDO, { em, versao: e.ultima, quem: 'painel' });
    gravar(ANDAMENTO, { passo: 'pedido', versao: e.ultima, em, erro: '' });
    try { await (acionar || acionarSistema)(); } catch (err) {
      try { fs.rmSync(PEDIDO, { force: true }); } catch (_) { /* nada */ }
      gravar(ANDAMENTO, { passo: 'erro', versao: e.ultima, em: new Date().toISOString(), erro: err.message });
      log(`atualização: ${err.message}`);
      return { ...estado(), erro: err.message };
    }
    log(`atualização: pedida a versão ${e.ultima} (instala quando a impressão estiver parada)`);
    return estado();
  }

  // procura ao subir (depois de 1 min) e a cada 6 h; nos testes sem endereço próprio, não procura
  let timer = null;
  function iniciar() {
    if (process.env.ETIQUETA_SAIDA_TESTE && !process.env.ETIQUETA_ATUALIZACAO_URL) return;
    setTimeout(() => procurar().catch(() => {}), 60000).unref();
    timer = setInterval(() => procurar().catch(() => {}), SEIS_HORAS); timer.unref();
  }
  return { procurar, estado, instalar, iniciar };
}

module.exports = { criar, comparar, lerSoma, novidades, comTentativas, ROTULO_MAC, TAREFA_WINDOWS };
