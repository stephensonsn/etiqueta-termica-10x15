// O que muda entre Mac e Windows fica aqui: onde estão os programas nativos, como abrir um endereço,
// a pasta Downloads, onde procurar o Python e como reiniciar o conector Bluetooth.
// No Mac o comportamento é o mesmo de antes (mesmos comandos); no Windows os programas nativos são um
// só executável, nativo/etiqueta-nativo.exe, com um subcomando por função.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const WINDOWS = process.platform === 'win32';
const RAIZ = path.join(__dirname, '..');
const DADOS = process.env.ETIQUETA_DADOS ? path.resolve(process.env.ETIQUETA_DADOS) : RAIZ;
const NATIVO = path.join(RAIZ, 'nativo', 'etiqueta-nativo.exe');

// Programa nativo de cada função: { cmd, args } para usar em spawn/execFile (args vêm antes dos do chamador)
function programa(funcao) {
  if (WINDOWS) return { cmd: NATIVO, args: [funcao] };
  const pasta = { usb: 'conector-usb', bluetooth: 'conector-bluetooth', texto: 'leitor-texto' }[funcao];
  return { cmd: path.join(RAIZ, pasta, pasta), args: [] };
}
const existe = (funcao) => { try { return fs.existsSync(programa(funcao).cmd); } catch (_) { return false; } };

// Abre um endereço (painel, tela de ajustes) no programa padrão do sistema
function abrir(alvo) {
  if (WINDOWS) execFile('explorer.exe', [alvo], { windowsHide: true }, () => {}); // explorer sai com código 1 mesmo dando certo
  else execFile('/usr/bin/open', [alvo], () => {});
}

// Telas de ajustes do sistema que o painel manda abrir para a pessoa liberar algo
const TELAS = WINDOWS
  ? { bluetooth: 'ms-settings:privacy-radios', arquivos: 'ms-settings:privacy-documents', impressoras: 'ms-settings:printers', bluetoothLigar: 'ms-settings:bluetooth' }
  : {
    bluetooth: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Bluetooth',
    arquivos: 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
    impressoras: 'x-apple.systempreferences:com.apple.Print-Scan-Settings.extension',
    bluetoothLigar: 'x-apple.systempreferences:com.apple.BluetoothSettings',
  };

// Pasta Downloads. No Windows ela pode ter sido movida (outro disco, OneDrive): o caminho certo está no
// registro do usuário, em "User Shell Folders", com variáveis como %USERPROFILE% para expandir.
const GUID_DOWNLOADS = '{374DE290-123F-4565-9164-39C4925E467B}';
function expandir(txt) { return txt.replace(/%([^%]+)%/g, (m, v) => process.env[v] || process.env[v.toUpperCase()] || m); }
function lerDownloadsDoRegistro(saida) {
  const m = String(saida).match(new RegExp(`${GUID_DOWNLOADS.replace(/[{}]/g, '\\$&')}\\s+REG_(?:EXPAND_)?SZ\\s+(.+)`, 'i'));
  return m ? expandir(m[1].trim()) : '';
}
function pastaDownloads() {
  if (process.env.ETIQUETA_DOWNLOADS) return path.resolve(process.env.ETIQUETA_DOWNLOADS);
  const padrao = path.join(os.homedir(), 'Downloads');
  if (!WINDOWS) return padrao;
  try {
    const saida = execFileSync('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', '/v', GUID_DOWNLOADS],
      { timeout: 5000, windowsHide: true }).toString();
    const p = lerDownloadsDoRegistro(saida);
    if (p && fs.existsSync(p)) return p;
  } catch (_) { /* fica a padrão */ }
  return padrao;
}

// Pythons candidatos para a separação, na ordem de preferência (o primeiro com ReportLab vence)
function pythons(pasta) {
  if (WINDOWS) {
    return [process.env.SEPARACAO_PYTHON, path.join(RAIZ, 'runtime', 'python', 'python.exe'),
      path.join(pasta, '.venv', 'Scripts', 'python.exe')];
  }
  // runtime/python: o Python com ReportLab que vem no instalador do Mac (03/12/2026)
  return [process.env.SEPARACAO_PYTHON, path.join(RAIZ, 'runtime', 'python', 'bin', 'python3'), path.join(pasta, '.venv/bin/python3'),
    path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3'),
    '/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'];
}

// Reinicia o conector Bluetooth. Mac: serviço do launchd. Windows: o supervisor (etiqueta-nativo servico)
// vigia este arquivo-sinal e reinicia o conector quando ele aparece.
const ARQ_SINAL_BT = path.join(DADOS, 'logs', 'reiniciar-bluetooth.sinal');
function reiniciarConector(rotulo) {
  if (WINDOWS) { try { fs.writeFileSync(ARQ_SINAL_BT, String(Date.now())); } catch (_) { /* sem disco */ } return; }
  execFile('/bin/launchctl', ['kickstart', '-k', `gui/${process.getuid()}/${rotulo}`], () => {});
}

// Notificação do sistema (o watchdog decide quando avisar)
function notificar(titulo, texto, comSom) {
  if (WINDOWS) {
    if (!existe('avisar')) return;
    execFile(NATIVO, ['avisar', 'Etiqueta Térmica', String(titulo).slice(0, 200), String(texto).slice(0, 200)], { windowsHide: true, timeout: 15000 }, () => {});
    return;
  }
  const q = (x) => JSON.stringify(String(x).slice(0, 200));
  const som = comSom ? ' sound name "Basso"' : '';
  execFile('/usr/bin/osascript', ['-e', `display notification ${q(texto)} with title "Etiqueta Térmica" subtitle ${q(titulo)}${som}`], () => {});
}

const NOME_SISTEMA = WINDOWS ? 'Windows' : 'macOS';

module.exports = { WINDOWS, NOME_SISTEMA, NATIVO, programa, existe, abrir, TELAS, pastaDownloads, lerDownloadsDoRegistro, pythons, reiniciarConector, ARQ_SINAL_BT, notificar };
