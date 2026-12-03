// Leitor de .zip em JavaScript puro (sem o /usr/bin/unzip do Mac): serve no Mac e no Windows.
// Lê o diretório central e abre os arquivos guardados sem compressão (0) ou com deflate (8),
// que é o que o Mercado Livre, a Shopee e o TikTok mandam. Limites contra zip-bomba.
'use strict';
const fs = require('fs');
const zlib = require('zlib');

const LIMITE_TOTAL = 64 * 1024 * 1024; // mesmo teto do maxBuffer usado com o unzip

function fimDoDiretorio(buf) {
  // o registro final (PK\x05\x06) fica nos últimos 22 bytes + comentário de até 64 KB
  const ini = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= ini; i--) if (buf.readUInt32LE(i) === 0x06054b50) return i;
  throw new Error('zip inválido: fim do diretório não encontrado');
}

// Lista as entradas: [{ nome, metodo, tamanho, comprimido, local }]
function entradas(buf) {
  const fim = fimDoDiretorio(buf);
  const total = buf.readUInt16LE(fim + 10);
  let p = buf.readUInt32LE(fim + 16);
  const lista = [];
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip inválido: diretório central corrompido');
    const flags = buf.readUInt16LE(p + 8);
    const metodo = buf.readUInt16LE(p + 10);
    const comprimido = buf.readUInt32LE(p + 20);
    const tamanho = buf.readUInt32LE(p + 24);
    const nNome = buf.readUInt16LE(p + 28), nExtra = buf.readUInt16LE(p + 30), nCom = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const nome = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nNome);
    lista.push({ nome, metodo, tamanho, comprimido, local });
    p += 46 + nNome + nExtra + nCom;
  }
  return lista;
}

function conteudo(buf, e) {
  if (e.tamanho > LIMITE_TOTAL) throw new Error(`arquivo grande demais dentro do zip: ${e.nome}`);
  if (buf.readUInt32LE(e.local) !== 0x04034b50) throw new Error('zip inválido: cabeçalho local corrompido');
  const ini = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
  const dados = buf.subarray(ini, ini + e.comprimido);
  if (e.metodo === 0) return Buffer.from(dados);
  if (e.metodo === 8) return zlib.inflateRawSync(dados, { maxOutputLength: LIMITE_TOTAL });
  throw new Error(`compressão ${e.metodo} não suportada no zip (${e.nome})`);
}

const ler = (zip) => (Buffer.isBuffer(zip) ? zip : fs.readFileSync(zip));

// Nomes dos arquivos (sem pastas), como "unzip -Z1"
function nomes(zip) { return entradas(ler(zip)).filter((e) => !e.nome.endsWith('/')).map((e) => e.nome); }

// Conteúdo de um arquivo (ou de todos, juntos, como "unzip -p" sem nome)
function extrair(zip, nome) {
  const buf = ler(zip);
  const lista = entradas(buf).filter((e) => !e.nome.endsWith('/') && (nome === undefined || e.nome === nome));
  if (nome !== undefined && !lista.length) throw new Error(`${nome} não está no zip`);
  let total = 0;
  const partes = lista.map((e) => { const c = conteudo(buf, e); total += c.length; if (total > LIMITE_TOTAL) throw new Error('zip expandido grande demais'); return c; });
  return Buffer.concat(partes);
}

module.exports = { nomes, extrair };
