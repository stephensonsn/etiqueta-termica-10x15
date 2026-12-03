// Camada Mac/Windows: leitor de zip em JS, pasta Downloads do registro do Windows e impressão da folha.
// Roda igual no Mac e no Windows (não chama nada do sistema).
'use strict';
const assert = require('assert');
const zlib = require('zlib');
const zip = require('../src/zip');
const plataforma = require('../src/plataforma');
const { argsSumatra } = require('../src/folha');

// monta um .zip de verdade (um arquivo guardado, outro com deflate, uma pasta e nome em UTF-8)
function montarZip(arquivos) {
  const locais = [], centrais = [];
  let pos = 0;
  for (const a of arquivos) {
    const nome = Buffer.from(a.nome, 'utf8');
    const dados = Buffer.from(a.dados || '', 'utf8');
    const metodo = a.deflate ? 8 : 0;
    const comp = a.deflate ? zlib.deflateRawSync(dados) : dados;
    const crc = zlib.crc32 ? zlib.crc32(dados) : 0;
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(0x800, 6); l.writeUInt16LE(metodo, 8);
    l.writeUInt32LE(crc >>> 0, 14); l.writeUInt32LE(comp.length, 18); l.writeUInt32LE(dados.length, 22); l.writeUInt16LE(nome.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(metodo, 10);
    c.writeUInt32LE(crc >>> 0, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(dados.length, 24); c.writeUInt16LE(nome.length, 28); c.writeUInt32LE(pos, 42);
    locais.push(l, nome, comp); centrais.push(c, nome);
    pos += 30 + nome.length + comp.length;
  }
  const dir = Buffer.concat(centrais);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(dir.length, 12); fim.writeUInt32LE(pos, 16);
  return Buffer.concat([...locais, dir, fim]);
}

const zpl = '^XA^FO10,10^FDEnvio São Paulo^FS^XZ';
const z = montarZip([
  { nome: 'pasta/', dados: '' },
  { nome: 'Etiqueta de envio.txt', dados: zpl, deflate: true },
  { nome: 'declaração.pdf', dados: '%PDF-1.4 x' },
]);
assert.deepStrictEqual(zip.nomes(z), ['Etiqueta de envio.txt', 'declaração.pdf'], 'lista os arquivos sem a pasta, com acento');
assert.strictEqual(zip.extrair(z, 'Etiqueta de envio.txt').toString('utf8'), zpl, 'abre arquivo com deflate');
assert.strictEqual(zip.extrair(z, 'declaração.pdf').toString('utf8'), '%PDF-1.4 x', 'abre arquivo guardado sem compressão');
assert.strictEqual(zip.extrair(z).toString('utf8'), zpl + '%PDF-1.4 x', 'sem nome junta tudo, como unzip -p');
assert.throws(() => zip.nomes(Buffer.from('não é zip')), /zip inválido/, 'arquivo que não é zip dá erro claro');
console.log('  ok zip em JS: deflate, guardado, acento, pasta e arquivo inválido');

// registro do Windows: Downloads movida para o OneDrive (REG_EXPAND_SZ com variável)
process.env.ETIQUETA_TESTE_PERFIL = 'C:\\Users\\Ana';
const saidaReg = '\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders\r\n' +
  '    {374DE290-123F-4565-9164-39C4925E467B}    REG_EXPAND_SZ    %ETIQUETA_TESTE_PERFIL%\\OneDrive\\Downloads\r\n';
assert.strictEqual(plataforma.lerDownloadsDoRegistro(saidaReg), 'C:\\Users\\Ana\\OneDrive\\Downloads', 'Downloads do registro com variável expandida');
assert.strictEqual(plataforma.lerDownloadsDoRegistro('nada aqui'), '', 'sem a chave: vazio (fica a pasta padrão)');
console.log('  ok pasta Downloads lida do registro do Windows');

// folha A4 no Windows: SumatraPDF em A4, sem escala, frente e verso pelo lado maior por padrão
const a = argsSumatra('Brother DCP', 'C:\\t\\Separacao.pdf');
assert.deepStrictEqual(a.slice(0, 4), ['-print-to', 'Brother DCP', '-print-settings', 'duplexlong,paper=A4,noscale']);
assert.ok(a.includes('-silent') && a.includes('-exit-when-done') && a[a.length - 1] === 'C:\\t\\Separacao.pdf');
assert.strictEqual(argsSumatra('X', 'a.pdf', 'frente')[3], 'simplex,paper=A4,noscale');
assert.strictEqual(argsSumatra('X', 'a.pdf', 'curto')[3], 'duplexshort,paper=A4,noscale');
console.log('  ok folha A4 no Windows pelo SumatraPDF');

// programas nativos: no Windows um só executável com subcomando; no Mac um por pasta
const usb = plataforma.programa('usb');
if (plataforma.WINDOWS) assert.deepStrictEqual(usb.args, ['usb']);
else assert.ok(usb.cmd.endsWith('conector-usb/conector-usb') && !usb.args.length);
assert.ok(plataforma.pythons('/x').length >= 2, 'sempre há Pythons candidatos');
console.log('teste-plataforma: ok');
