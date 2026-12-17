// Servidor só para a bancada de vídeo (07/12/2026). A bancada roda em outro computador da rede e precisa do
// lote do dia (comprador, pedido, itens) e de avisar "embalado". Regras de segurança:
//  - desligado até o dono ligar no painel;
//  - escuta só no IP da rede local do Mac (10.x, 172.16-31.x, 192.168.x), nunca em 0.0.0.0;
//  - toda rota pede login (usuário e senha cadastrados pelo administrador, guardados como hash scrypt);
//  - sessão com token aleatório de 12 h; no máximo 5 tentativas de login por minuto por IP;
//  - pedido com cabeçalho Origin (página de navegador) é recusado: só o programa da bancada fala aqui.
// 17/12/2026: modo "local" (bancada no mesmo computador): escuta só em 127.0.0.1. No modo "rede" a bancada acha a
// ponte varrendo a própria rede no 9180: /bancada/saude sem login responde 401 com o nome do computador, e só isso.
// A credencial do Google (App para computador) fica em <dados>/google-cliente.json e só sai com login.
// 17/12/2026: "receber impressões" (desligado por padrão). Outro computador da casa entra com um usuário marcado
// "pode imprimir aqui" e manda as etiquetas já montadas (PNG 1 bit) para a fila deste Mac: POST /imprimir/receber.
// 17/12/2026 (0.5.10): "esqueci a senha". Cada usuário pode ter um e-mail; a ponte manda pelo Resend um código de
// 6 dígitos (vale 15 min, 5 tentativas, guardado só como hash). A chave do Resend fica em <dados>/resend.json.
'use strict';
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORTA_PADRAO = 9180;
const SESSAO_MS = 12 * 3600 * 1000;
const TENTATIVAS_MIN = 5;
const CODIGO_MS = 15 * 60 * 1000;
const CODIGO_ERROS = 5;
const IMPRIMIR_MAX = 8 * 1024 * 1024; // corpo de /imprimir/receber (até 50 etiquetas em PNG base64)
const IMPRIMIR_ITENS = 50;
const URL_RESEND = 'https://api.resend.com/emails';
const emailValido = (s) => /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[^\s@<>]{2,}$/.test(String(s || ''));
// j***@g***.com: mostra para quem pediu o código sem expor o endereço inteiro
function mascarar(email) {
  const [loc, dom = ''] = String(email || '').split('@');
  const i = dom.lastIndexOf('.');
  const nomeDom = i > 0 ? dom.slice(0, i) : dom, fim = i > 0 ? dom.slice(i) : '';
  return `${loc.slice(0, 1)}***@${nomeDom.slice(0, 1)}***${fim}`;
}
// Remetente do Resend: "Nome <email@dominio>" ou só o e-mail
function remetenteValido(s) {
  const t = String(s || '').trim();
  const m = /^(.{0,60}?)\s*<([^<>]+)>$/.exec(t);
  return emailValido(m ? m[2] : t) && t.length <= 120;
}

function ipPrivado(ip) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(String(ip || ''));
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// IP da rede local do Mac: prefere en0 (Wi-Fi/cabo do Mac), depois qualquer IPv4 privado
function ipDaRede(interfaces = os.networkInterfaces()) {
  const lista = [];
  for (const [nome, ends] of Object.entries(interfaces || {})) {
    for (const e of ends || []) if ((e.family === 'IPv4' || e.family === 4) && !e.internal && ipPrivado(e.address)) lista.push({ nome, ip: e.address });
  }
  lista.sort((x, y) => (x.nome === 'en0' ? -1 : 0) - (y.nome === 'en0' ? -1 : 0));
  return lista.length ? lista[0].ip : '';
}

function gerarHash(senha, sal = crypto.randomBytes(16).toString('hex')) {
  return { sal, hash: crypto.scryptSync(String(senha), sal, 32).toString('hex') };
}
function confere(senha, u) {
  const h = gerarHash(senha, u ? u.sal : '0'.repeat(32)).hash; // usuário que não existe gasta o mesmo tempo
  if (!u) return false;
  const a = Buffer.from(h, 'hex'), b = Buffer.from(u.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const nomeValido = (s) => /^[a-z0-9._-]{3,32}$/.test(s);

// Pacotes do dia agrupados (um por etiqueta), com os itens. Mesmo filtro do checklist: atrasados + até hoje.
// Embalagem calculada pela separação (07/12/2026): nome, volumes, peso e medidas; ou o que falta medir.
function textoEmbalagem(e) {
  if (!e) return null;
  if (!e.numero && e.faltam) return { nome: 'Sem medida', falta: true, produtos: e.faltam.map((f) => f.titulo).slice(0, 3) };
  return { nome: e.nome || '', sigla: e.sigla || '', tipo: e.tipo || '', volumes: Number(e.volumes) || 1, peso: e.peso ?? null, medidas: e.medidas || null };
}

// O que se pega na prateleira (igual à separação, pedidos.chave_produto): o SKU; sem SKU, o anúncio e a variação.
// A visão da bancada usa essa chave para achar as fotos do produto no catálogo.
const normal = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
function chaveProduto(i) {
  const sku = String(i.sku || '').trim().toUpperCase();
  if (sku) return sku;
  const anuncio = String(i.product_id || '').trim();
  return anuncio ? `anuncio:${anuncio}|${normal(i.variation)}` : '';
}

function montarLote(entrada, hoje) {
  const { items, embalagens = {}, modalidades = {}, cancelados = [] } = Array.isArray(entrada) ? { items: entrada } : (entrada || {});
  const grupos = new Map();
  for (const i of items || []) {
    if (!(i.ship_late || (i.ship_date && i.ship_date <= hoje) || !i.ship_date)) continue;
    const g = i.group || i.id;
    if (!grupos.has(g)) {
      grupos.set(g, {
        group: g, canal: i.channel || '', pedido: i.order || '', pacote: i.package || '', comprador: i.buyer || i.comprador || '',
        recebe: i.recebe || '', final: i.final || '', rastreio: i.tracking || '', codigo: i.code || '', conta: i.nick || '',
        atrasado: !!i.ship_late, data: i.ship_date || '', embalado: null, itens: [],
        embalagem: textoEmbalagem(embalagens[g]), modalidade: modalidades[i.code] || modalidades[i.tracking] || '',
      });
    }
    const p = grupos.get(g);
    p.itens.push({ titulo: i.title || '', variacao: i.variation || '', quantidade: Number(i.quantity) || 1, sku: chaveProduto(i) });
    if (i.embalado && !p.embalado) p.embalado = i.embalado;
  }
  // cancelado depois de impresso: a bancada mostra "CANCELADO: não embale" ao ler a etiqueta, mesmo que a
  // separação já tenha tirado o pedido do lote
  const porCodigo = new Map();
  for (const p of grupos.values()) for (const k of [p.rastreio, p.codigo, String(p.group).split(":").pop()]) if (k) porCodigo.set(String(k).toUpperCase(), p);
  for (const c of cancelados) {
    const p = porCodigo.get(String(c.rastreio).toUpperCase());
    if (p) { p.cancelado = { motivo: c.motivo || '', quando: c.quando || 0 }; continue; }
    grupos.set(`cancelado:${c.rastreio}`, {
      group: `cancelado:${c.rastreio}`, canal: c.canal || '', pedido: c.pedido || '', pacote: '', comprador: c.comprador || '', recebe: '',
      final: String(c.rastreio).slice(-4), rastreio: c.rastreio, codigo: c.rastreio, conta: '', atrasado: false, data: '', embalado: null,
      itens: [], embalagem: null, modalidade: '', cancelado: { motivo: c.motivo || '', quando: c.quando || 0 },
    });
  }
  return [...grupos.values()];
}

// Credencial OAuth "App para computador" baixada do Google Cloud: só o tipo installed, com client_id do Google
function lerCredencial(texto) {
  let j;
  try { j = JSON.parse(String(texto || '')); } catch (_) { throw new Error('o arquivo não é um JSON'); }
  const d = j && j.installed;
  if (!d) throw new Error('credencial de outro tipo: crie um ID do cliente OAuth do tipo "App para computador"');
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(String(d.client_id || ''))) throw new Error('client_id do Google não reconhecido');
  return { client_id: d.client_id, client_secret: String(d.client_secret || '') };
}
const nomeDoComputador = () => String(os.hostname() || '').replace(/\.local$/i, '').slice(0, 60);

function criar({ cfg, salvar, log, lote, marcarEmbalado, imprimirRecebido = null, ip = ipDaRede, agora = Date.now, permitirLocal = false, dados = '', nome = nomeDoComputador,
  buscar = (...a) => fetch(...a), esperar = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  if (!cfg.bancadaRede || typeof cfg.bancadaRede !== 'object') cfg.bancadaRede = {};
  const c = cfg.bancadaRede;
  if (typeof c.ligado !== 'boolean') c.ligado = false;
  if (!Number.isInteger(c.porta)) c.porta = PORTA_PADRAO;
  if (!Array.isArray(c.usuarios)) c.usuarios = [];
  if (c.modo !== 'local' && c.modo !== 'rede') c.modo = 'rede';
  if (typeof c.receberImpressoes !== 'boolean') c.receberImpressoes = false;
  const arqGoogle = dados ? path.join(dados, 'google-cliente.json') : '';
  const google = () => { try { return arqGoogle ? JSON.parse(fs.readFileSync(arqGoogle, 'utf8')) : null; } catch (_) { return null; } };
  const arqResend = dados ? path.join(dados, 'resend.json') : '';
  const resend = () => { try { return arqResend ? JSON.parse(fs.readFileSync(arqResend, 'utf8')) : null; } catch (_) { return null; } };
  const sessoes = new Map(); // token -> { usuario, expira }
  const codigos = new Map(); // usuario -> { sal, hash, expira, erros, pedidoEm } (só memória)
  const tentativas = new Map(); // ip -> [instantes]
  const vistos = {}; // usuario -> { quando, ip } (memória; o painel mostra)
  let srv = null, escutando = '', erro = '';

  const usuario = (nome) => c.usuarios.find((u) => u.usuario === nome);
  const resp = (res, cod, obj) => { res.writeHead(cod, { 'Content-Type': 'application/json;charset=UTF-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(obj)); };
  const lerCorpo = (req, limite = 64 * 1024) => new Promise((ok, falha) => {
    const partes = []; let total = 0;
    req.on('data', (d) => { total += d.length; if (total > limite) { falha(new Error('corpo grande demais')); req.destroy(); } else partes.push(d); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(partes).toString('utf8') || '{}')); } catch (_) { falha(new Error('JSON inválido')); } });
    req.on('error', falha);
  });
  const podeTentar = (quem) => {
    const t = agora(), lista = (tentativas.get(quem) || []).filter((x) => t - x < 60000);
    lista.push(t); tentativas.set(quem, lista);
    return lista.length <= TENTATIVAS_MIN;
  };
  const derrubar = (nome) => {
    for (const [t, s] of sessoes) if (s.usuario === nome) sessoes.delete(t);
    const u = usuario(nome);
    if (u && Array.isArray(u.aparelhos) && u.aparelhos.length) { u.aparelhos = []; log(`bancada na rede: aparelhos pareados de ${nome} cancelados`); }
  };
  // Aparelho pareado (computador que imprime aqui): chave longa, guardada só como SHA-256; vale até ser
  // removida no painel, a senha ser trocada ou o usuário perder "pode imprimir aqui".
  const hashAparelho = (k) => crypto.createHash('sha256').update(k).digest('hex');
  function parear(u, nomeAparelho) {
    const chave = crypto.randomBytes(32).toString('hex');
    if (!Array.isArray(u.aparelhos)) u.aparelhos = [];
    u.aparelhos.push({ id: crypto.randomBytes(4).toString('hex'), nome: String(nomeAparelho || '').replace(/[^\w .-]/g, '').slice(0, 40) || 'computador', hash: hashAparelho(chave), criadoEm: agora() });
    while (u.aparelhos.length > 5) u.aparelhos.shift();
    salvar();
    return chave;
  }

  // Envio pelo Resend: 10 s por tentativa, até 3 tentativas com espera crescente; erro de configuração (4xx) não repete.
  // O log nunca leva a chave nem o código.
  async function enviarEmail(para, assunto, texto, html) {
    const r = resend();
    if (!r) throw new Error('o e-mail de recuperação (Resend) não está configurado no painel');
    let ultimo = null;
    for (let i = 0; i < 3; i++) {
      if (i) await esperar(1000 * 2 ** (i - 1));
      try {
        const res = await buscar(URL_RESEND, {
          method: 'POST', signal: AbortSignal.timeout(10000),
          headers: { Authorization: `Bearer ${r.chave}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: r.remetente, to: [para], subject: assunto, text: texto, html }),
        });
        if (res.ok) { log(`bancada na rede: e-mail enviado para ${mascarar(para)}`); return true; }
        let msg = '';
        try { msg = String((await res.json()).message || ''); } catch (_) { /* corpo sem JSON */ }
        ultimo = new Error(`o Resend recusou (${res.status})${msg ? `: ${msg.slice(0, 160)}` : ''}`);
        if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
      } catch (e) { ultimo = new Error(`sem resposta do Resend (${e.name === 'TimeoutError' ? 'passou de 10 s' : e.message})`); }
      log(`bancada na rede: envio de e-mail falhou (tentativa ${i + 1}): ${ultimo.message}`);
    }
    throw ultimo;
  }

  const textoCodigo = (u, codigo) => ({
    assunto: 'Código para criar uma senha nova na bancada',
    texto: `Olá, ${u.nome || u.usuario}.\n\nSeu código para criar uma senha nova na bancada de vídeo é: ${codigo}\n\n`
      + 'Ele vale 15 minutos e só pode ser usado uma vez.\nSe não foi você que pediu, ignore este e-mail: a senha atual continua valendo.\n',
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#111;line-height:1.5">`
      + `<p>Olá, ${String(u.nome || u.usuario).replace(/[<>&"]/g, '')}.</p><p>Seu código para criar uma senha nova na bancada de vídeo é:</p>`
      + `<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:16px 0">${codigo}</p>`
      + '<p>Ele vale 15 minutos e só pode ser usado uma vez.</p>'
      + '<p style="color:#555">Se não foi você que pediu, ignore este e-mail: a senha atual continua valendo.</p></div>',
  });

  // "Esqueci a senha": a resposta não diz se o usuário existe. Um pedido por minuto por usuário.
  async function esqueci(b) {
    if (!resend()) return { ok: true, semEmail: true, mensagem: 'Peça ao administrador para trocar a senha no painel do Mac.' };
    const nomeU = String(b.usuario || '').toLowerCase().trim();
    const u = usuario(nomeU);
    const geral = { ok: true, mensagem: 'Se o usuário tiver e-mail cadastrado, enviamos um código. Ele vale 15 minutos.' };
    if (!u || !u.ativo || !emailValido(u.email)) { log(`bancada na rede: pedido de código sem envio (${nomeU || 'vazio'})`); return geral; }
    const antes = codigos.get(nomeU);
    if (antes && agora() - antes.pedidoEm < 60000) return { ...geral, para: mascarar(u.email) };
    const codigo = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const t = textoCodigo(u, codigo);
    await enviarEmail(u.email, t.assunto, t.texto, t.html);
    codigos.set(nomeU, { ...gerarHash(codigo), expira: agora() + CODIGO_MS, erros: 0, pedidoEm: agora() });
    log(`bancada na rede: código de senha nova enviado para ${nomeU}`);
    return { ...geral, para: mascarar(u.email) };
  }

  function redefinir(b) {
    const nomeU = String(b.usuario || '').toLowerCase().trim();
    const cod = codigos.get(nomeU);
    const u = usuario(nomeU);
    if (!cod || !u || !u.ativo || cod.expira < agora()) { codigos.delete(nomeU); throw new Error('código vencido ou inválido; peça outro'); }
    const senha = String(b.senha || '');
    if (senha.length < 8) throw new Error('a senha precisa de pelo menos 8 caracteres');
    if (!confere(String(b.codigo || '').replace(/\D/g, ''), cod)) {
      cod.erros += 1;
      if (cod.erros >= CODIGO_ERROS) { codigos.delete(nomeU); log(`bancada na rede: código de ${nomeU} anulado por erros`); throw new Error('código errado muitas vezes; peça outro'); }
      throw new Error(`código errado; faltam ${CODIGO_ERROS - cod.erros} tentativas`);
    }
    Object.assign(u, gerarHash(senha));
    codigos.delete(nomeU);
    derrubar(nomeU);
    salvar();
    log(`bancada na rede: senha de ${nomeU} trocada pelo código do e-mail`);
    return { ok: true };
  }

  const sessao = (req) => {
    const ap = /^Aparelho ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
    if (ap) {
      const h = hashAparelho(ap[1]);
      for (const u of c.usuarios) {
        const a = u.ativo && Array.isArray(u.aparelhos) && u.aparelhos.find((x) => x.hash === h);
        if (a) { a.vistoEm = agora(); return { usuario: u.usuario, aparelho: a.nome, expira: 0 }; }
      }
      return null;
    }
    const m = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
    const s = m && sessoes.get(m[1]);
    if (!s) return null;
    if (s.expira < agora()) { sessoes.delete(m[1]); return null; }
    const u = usuario(s.usuario);
    if (!u || !u.ativo) { sessoes.delete(m[1]); return null; }
    return s;
  };

  async function atender(req, res) {
    const rota = req.url.split('?')[0];
    const quem = req.socket.remoteAddress || '';
    try {
      if (req.headers.origin) return resp(res, 403, { erro: 'acesso só pelo programa da bancada' });
      if (req.method === 'POST' && rota === '/bancada/entrar') {
        if (!podeTentar(quem)) { log(`bancada na rede: muitas tentativas de ${quem}`); return resp(res, 429, { erro: 'muitas tentativas; espere 1 minuto' }); }
        const b = await lerCorpo(req);
        const u = usuario(String(b.usuario || '').toLowerCase().trim());
        if (!confere(String(b.senha || ''), u) || !u.ativo) { log(`bancada na rede: login recusado (${quem})`); return resp(res, 401, { erro: 'usuário ou senha não conferem' }); }
        const token = crypto.randomBytes(32).toString('hex');
        sessoes.set(token, { usuario: u.usuario, expira: agora() + SESSAO_MS });
        vistos[u.usuario] = { quando: agora(), ip: quem, bancada: String(b.bancada || '').slice(0, 60) };
        log(`bancada na rede: ${u.usuario} entrou (${quem})`);
        if (b.aparelho !== undefined) {
          if (!u.podeImprimir) return resp(res, 403, { erro: `o usuário ${u.usuario} não pode imprimir aqui (marque "pode imprimir aqui" no painel do Mac)` });
          const chave = parear(u, b.aparelho);
          log(`bancada na rede: ${u.usuario} pareou o computador ${String(b.aparelho).slice(0, 40)} para imprimir aqui (${quem})`);
          return resp(res, 200, { aparelho: chave, usuario: u.usuario, nome: nome() });
        }
        return resp(res, 200, { token, usuario: u.usuario, nome: u.nome || u.usuario, expira: agora() + SESSAO_MS });
      }
      if (req.method === 'POST' && (rota === '/bancada/esqueci' || rota === '/bancada/redefinir')) {
        if (!podeTentar(quem)) { log(`bancada na rede: muitas tentativas de ${quem}`); return resp(res, 429, { erro: 'muitas tentativas; espere 1 minuto' }); }
        const b = await lerCorpo(req);
        if (rota === '/bancada/redefinir') return resp(res, 200, redefinir(b));
        try { return resp(res, 200, await esqueci(b)); } catch (e) {
          log(`ERRO na bancada na rede: ${e.message}`);
          return resp(res, 502, { erro: 'não consegui enviar o e-mail agora; tente de novo em alguns minutos ou peça ao administrador' });
        }
      }
      const s = sessao(req);
      if (!s && req.method === 'GET' && rota === '/bancada/saude') return resp(res, 401, { erro: 'entre de novo', ponte: 'etiqueta', nome: nome() });
      if (!s) return resp(res, 401, { erro: 'entre de novo' });
      vistos[s.usuario] = { ...(vistos[s.usuario] || {}), quando: agora(), ip: quem };
      if (req.method === 'GET' && rota === '/bancada/saude') return resp(res, 200, { ok: true, usuario: s.usuario, expira: s.expira, nome: nome(), recebeImpressoes: !!c.receberImpressoes });
      if (s.aparelho && rota !== '/imprimir/receber') return resp(res, 403, { erro: 'aparelho pareado só imprime' });
      if (req.method === 'GET' && rota === '/bancada/google-cliente') {
        const g = google();
        return g ? resp(res, 200, g) : resp(res, 404, { erro: 'a credencial do Google ainda não foi enviada no painel' });
      }
      if (req.method === 'GET' && rota === '/bancada/lote') {
        const d = new Date(agora());
        const hoje = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const pacotes = montarLote(await lote(), hoje);
        const validos = pacotes.filter((p) => !p.cancelado); // cancelado não conta no "x de y embalados"
        return resp(res, 200, { hoje, pacotes, embalados: validos.filter((p) => p.embalado).length, total: validos.length });
      }
      if (req.method === 'POST' && rota === '/bancada/embalado') {
        const b = await lerCorpo(req);
        const r = await marcarEmbalado({ group: String(b.group || ''), video: String(b.video || ''), link: String(b.link || ''), operador: s.usuario, quando: Number(b.quando) || agora() / 1000 });
        return resp(res, 200, r);
      }
      if (req.method === 'POST' && rota === '/imprimir/receber') {
        const u = usuario(s.usuario);
        if (!c.receberImpressoes || !imprimirRecebido) return resp(res, 403, { erro: 'este computador não está recebendo impressões (painel do Mac: Bancada na rede)' });
        if (!u || !u.podeImprimir) return resp(res, 403, { erro: `o usuário ${s.usuario} não pode imprimir aqui (marque "pode imprimir aqui" no painel do Mac)` });
        let b;
        try { b = await lerCorpo(req, IMPRIMIR_MAX); } catch (e) { return resp(res, 413, { erro: e.message }); }
        const itens = Array.isArray(b.etiquetas) ? b.etiquetas : [];
        if (!itens.length || itens.length > IMPRIMIR_ITENS) return resp(res, 400, { erro: `mande de 1 a ${IMPRIMIR_ITENS} etiquetas por vez` });
        const r = await imprimirRecebido(itens, { usuario: s.usuario, ip: quem, computador: String(b.computador || '').replace(/[^\w .-]/g, '').slice(0, 40) || quem });
        return resp(res, r.semImpressora ? 503 : 200, r);
      }
      return resp(res, 404, { erro: 'rota desconhecida' });
    } catch (e) {
      log(`ERRO na bancada na rede: ${e.message}`);
      return resp(res, 400, { erro: e.message });
    }
  }

  function parar() {
    return new Promise((ok) => {
      if (!srv) return ok();
      const s = srv; srv = null; escutando = '';
      sessoes.clear();
      s.close(() => ok());
      s.closeAllConnections && s.closeAllConnections();
    });
  }

  async function aplicar() {
    await parar();
    erro = '';
    if (!c.ligado) return estadoPainel();
    const endereco = c.modo === 'local' ? '127.0.0.1' : (c.ip || ip());
    if (!endereco || !(ipPrivado(endereco) || ((permitirLocal || c.modo === 'local') && endereco === '127.0.0.1'))) {
      erro = 'o Mac não está numa rede local (Wi-Fi ou cabo)';
      log(`bancada na rede: não liguei, ${erro}`);
      return estadoPainel();
    }
    await new Promise((ok) => {
      const s = http.createServer(atender);
      s.requestTimeout = 30000; s.headersTimeout = 10000;
      s.on('error', (e) => { erro = e.message; log(`ERRO na bancada na rede: ${e.message}`); ok(); });
      s.listen(c.porta, endereco, () => { srv = s; escutando = `http://${endereco}:${c.porta}`; log(`bancada na rede: escutando em ${escutando}`); ok(); });
    });
    return estadoPainel();
  }

  function estadoPainel() {
    return {
      ligado: c.ligado, porta: c.porta, endereco: escutando, receberImpressoes: c.receberImpressoes, ipRede: c.ip || ip(), erro, modo: c.modo, nome: nome(),
      google: (() => { const g = google(); return g ? { final: g.client_id.split('.')[0].slice(-6) } : null; })(),
      resend: (() => { const r = resend(); return r ? { final: String(r.chave).slice(-4), remetente: r.remetente } : null; })(),
      usuarios: c.usuarios.map((u) => ({ usuario: u.usuario, nome: u.nome || '', email: u.email || '', ativo: !!u.ativo, podeImprimir: !!u.podeImprimir, aparelhos: (u.aparelhos || []).map((a) => ({ id: a.id, nome: a.nome, criadoEm: a.criadoEm, vistoEm: a.vistoEm || 0 })), criadoEm: u.criadoEm || 0, visto: vistos[u.usuario] || null })),
    };
  }

  // Painel (só no próprio Mac): ligar, cadastrar, trocar senha, ativar/desativar
  async function configurar(b) {
    if (b.usuario !== undefined) {
      const nome = String(b.usuario || '').toLowerCase().trim();
      if (!nomeValido(nome)) throw new Error('usuário: 3 a 32 letras minúsculas, números, ponto, hífen ou sublinhado');
      let u = usuario(nome);
      if (b.senha !== undefined) {
        const senha = String(b.senha || '');
        if (senha.length < 8) throw new Error('a senha precisa de pelo menos 8 caracteres');
        const novo = !u;
        if (novo) { u = { usuario: nome, ativo: true, criadoEm: agora() }; c.usuarios.push(u); }
        Object.assign(u, gerarHash(senha));
        derrubar(nome); // trocou a senha: entra de novo
        codigos.delete(nome);
        log(`bancada na rede: senha de ${nome} ${novo ? 'cadastrada' : 'trocada'}`);
      }
      if (!u) throw new Error('usuário não encontrado');
      if (typeof b.nome === 'string') u.nome = b.nome.slice(0, 60);
      if (typeof b.email === 'string') {
        const email = b.email.trim().toLowerCase();
        if (email && !emailValido(email)) throw new Error('e-mail inválido');
        u.email = email;
      }
      if (typeof b.removerAparelho === 'string') {
        u.aparelhos = (u.aparelhos || []).filter((a) => a.id !== b.removerAparelho);
        log(`bancada na rede: aparelho ${b.removerAparelho} de ${nome} removido`);
      }
      if (typeof b.podeImprimir === 'boolean') {
        u.podeImprimir = b.podeImprimir;
        if (!b.podeImprimir) u.aparelhos = [];
        log(`bancada na rede: ${nome} ${b.podeImprimir ? 'pode' : 'não pode mais'} imprimir neste computador`);
      }
      if (typeof b.ativo === 'boolean') {
        u.ativo = b.ativo;
        if (!b.ativo) derrubar(nome);
        log(`bancada na rede: ${nome} ${b.ativo ? 'ativado' : 'desativado'}`);
      }
      if (b.remover === true) {
        c.usuarios = c.usuarios.filter((x) => x.usuario !== nome);
        derrubar(nome);
        log(`bancada na rede: ${nome} removido`);
      }
    }
    if (b.resend !== undefined) {
      if (!arqResend) throw new Error('sem pasta de dados');
      if (b.resend === null) { fs.rmSync(arqResend, { force: true }); log('bancada na rede: Resend removido'); }
      else {
        const atual = resend() || {};
        const chave = String(b.resend.chave || '').trim() || atual.chave || '';
        const remetente = String(b.resend.remetente || '').trim();
        if (!/^re_[A-Za-z0-9_]{8,}$/.test(chave)) throw new Error('chave do Resend: começa com re_ (Resend → API Keys)');
        if (!remetenteValido(remetente)) throw new Error('remetente: e-mail de um domínio verificado no Resend, ex.: Bancada <nao-responda@seudominio.com.br>');
        const tmp = `${arqResend}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ chave, remetente }), { mode: 0o600 }); fs.renameSync(tmp, arqResend);
        log('bancada na rede: Resend guardado');
      }
    }
    if (b.resendTeste !== undefined) {
      const para = String(b.resendTeste || '').trim();
      if (!emailValido(para)) throw new Error('e-mail do teste inválido');
      await enviarEmail(para, 'Teste da bancada de vídeo', 'Este é um teste do e-mail de recuperação de senha da bancada. Chegou: está tudo certo.\n',
        '<p style="font-family:Arial,sans-serif">Este é um teste do e-mail de recuperação de senha da bancada. Chegou: está tudo certo.</p>');
    }
    if (b.googleCliente !== undefined) {
      if (!arqGoogle) throw new Error('sem pasta de dados');
      if (b.googleCliente === null) { fs.rmSync(arqGoogle, { force: true }); log('bancada na rede: credencial do Google removida'); }
      else {
        const g = lerCredencial(b.googleCliente);
        const tmp = `${arqGoogle}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(g), { mode: 0o600 }); fs.renameSync(tmp, arqGoogle);
        log('bancada na rede: credencial do Google guardada');
      }
    }
    let religar = false;
    if (b.modo !== undefined) {
      if (b.modo !== 'local' && b.modo !== 'rede') throw new Error('modo: local ou rede');
      if (b.modo !== c.modo) { c.modo = b.modo; religar = true; }
    }
    if (typeof b.receberImpressoes === 'boolean' && b.receberImpressoes !== c.receberImpressoes) {
      c.receberImpressoes = b.receberImpressoes;
      log(`bancada na rede: receber impressões de outros computadores ${c.receberImpressoes ? 'ligado' : 'desligado'}`);
    }
    if (typeof b.ligado === 'boolean' && b.ligado !== c.ligado) { c.ligado = b.ligado; religar = true; }
    if (b.porta !== undefined) {
      const p = Number(b.porta);
      if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new Error('porta entre 1024 e 65535');
      if (p !== c.porta) { c.porta = p; religar = true; }
    }
    salvar();
    if (religar) return aplicar();
    return estadoPainel();
  }

  return { aplicar, parar, configurar, estado: estadoPainel };
}

module.exports = { chaveProduto, criar, ipPrivado, ipDaRede, montarLote, gerarHash, confere, lerCredencial, mascarar, emailValido, remetenteValido, PORTA_PADRAO };
