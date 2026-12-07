// Impressora de folha (A4): manda o PDF da separação direto para a impressora do Mac (Brother, HP...),
// sem baixar. A térmica nunca entra nesta lista, e a etiqueta nunca vai para a impressora de folha.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const plataforma = require('./plataforma');

const SAIDA_TESTE = process.env.ETIQUETA_SAIDA_TESTE; // teste: grava o PDF e não imprime nada
const TERMICA = /etiqueta|label|t[eé]rmica|thermal|zebra|oia|argox|elgin|tsc|9x20|100x150|10x15/i;
const rodar = (bin, args, ms = 15000) => new Promise((ok, erro) => execFile(bin, args, { timeout: ms, windowsHide: true, env: { ...process.env, LANG: 'C', LC_ALL: 'C' } },
  (e, so, se) => (e ? erro(new Error(String(se || e.message).trim().split('\n')[0].slice(0, 200))) : ok(String(so)))));

// filas do macOS que são impressora de folha; a ordem põe a Brother e a padrão na frente
function ordenar(filas, padrao = '') {
  const nota = (f) => (/brother/i.test(f) ? 2 : 0) + (f === padrao ? 1 : 0);
  return filas.filter((f) => f && !TERMICA.test(f)).sort((a, b) => nota(b) - nota(a));
}
async function impressoras(escolhida = '') {
  if (SAIDA_TESTE) return { filas: ['Brother_Teste', 'HP_Teste'], escolhida: escolhida || 'Brother_Teste' };
  let filas, padrao;
  if (plataforma.WINDOWS) {
    // impressoras do Windows pelo etiqueta-nativo: { filas: [...], padrao }
    const p = plataforma.programa('impressoras');
    const r = JSON.parse(await rodar(p.cmd, p.args).catch(() => '{}') || '{}');
    filas = Array.isArray(r.filas) ? r.filas.map(String) : []; padrao = String(r.padrao || '');
  } else {
    filas = (await rodar('/usr/bin/lpstat', ['-e']).catch(() => '')).split('\n').map((l) => l.trim());
    padrao = ((await rodar('/usr/bin/lpstat', ['-d']).catch(() => '')).match(/:\s*(\S+)\s*$/) || [])[1] || '';
  }
  const lista = ordenar(filas, padrao);
  return { filas: lista, escolhida: lista.includes(escolhida) ? escolhida : lista[0] || '' };
}

// Padrão: frente e verso virando pelo lado maior (como folha de livro); a tela pode trocar a cada impressão.
const LADOS = { longo: 'two-sided-long-edge', curto: 'two-sided-short-edge', frente: 'one-sided' };
// Windows: SumatraPDF portátil imprime o PDF sem abrir janela, em A4, sem escala e com o lado pedido
const SUMATRA = require('path').join(__dirname, '..', 'runtime', 'sumatra', 'SumatraPDF.exe');
const LADOS_WIN = { longo: 'duplexlong', curto: 'duplexshort', frente: 'simplex' };
const argsSumatra = (fila, arq, lados = 'longo') => ['-print-to', fila, '-print-settings', `${LADOS_WIN[lados] || LADOS_WIN.longo},paper=A4,noscale`, '-silent', '-exit-when-done', arq];
const argsLp = (fila, arq, lados = 'longo') => ['-d', fila, '-t', 'Separação do dia', '-o', 'media=A4', '-o', `sides=${LADOS[lados] || LADOS.longo}`, '-o', 'print-scaling=none', arq];

// Devolve { fila, trabalho, situacao }: "impresso" quando o macOS terminou de mandar; "fila" se ainda espera.
async function imprimirPdf(pdf, fila, lados = 'longo') {
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('o checklist não veio em PDF');
  const { filas } = await impressoras();
  if (!filas.includes(fila)) throw new Error(`escolha uma impressora de folha instalada neste ${plataforma.WINDOWS ? 'computador' : 'Mac'}`);
  if (SAIDA_TESTE) { fs.writeFileSync(path.join(SAIDA_TESTE, `folha-${fila}-${Date.now()}.pdf`), pdf); return { fila, trabalho: `${fila}-1`, situacao: 'impresso', args: argsLp(fila, 'x.pdf', lados) }; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'separacao-'));
  const arq = path.join(dir, 'Separacao.pdf');
  try {
    fs.writeFileSync(arq, pdf, { mode: 0o600 });
    if (plataforma.WINDOWS) {
      // o SumatraPDF só sai depois de entregar o trabalho ao spooler do Windows
      await rodar(SUMATRA, argsSumatra(fila, arq, lados), 120000);
      return { fila, trabalho: '', situacao: 'impresso' };
    }
    const saida = await rodar('/usr/bin/lp', argsLp(fila, arq, lados), 30000);
    const trabalho = (saida.match(/\b(\S+-\d+)\b/) || [])[1] || '';
    for (let i = 0; i < 20 && trabalho; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const abertos = await rodar('/usr/bin/lpstat', ['-W', 'not-completed', '-o', fila]).catch(() => trabalho);
      if (!abertos.includes(trabalho)) return { fila, trabalho, situacao: 'impresso' };
    }
    return { fila, trabalho, situacao: 'fila' };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Arquivo fixo (cartinha, folheto) na impressora de folha: o arquivo sai como é, N cópias, em rascunho
// (cupsPrintQuality=Draft: mais rápido e gasta menos tinta). PDF ou imagem; nunca na térmica.
const argsLpArquivo = (fila, arq, copias = 1, rascunho = true) => ['-d', fila, '-t', 'Arquivo fixo', '-n', String(copias),
  ...(rascunho ? ['-o', 'cupsPrintQuality=Draft', '-o', 'print-quality=3'] : []), '-o', 'print-scaling=none', arq];
async function imprimirArquivo(conteudo, nome, fila, { copias = 1, rascunho = true } = {}) {
  const n = Math.max(1, Math.min(500, Math.floor(Number(copias) || 1)));
  const { filas } = await impressoras();
  if (!filas.includes(fila)) throw new Error(`escolha uma impressora de folha instalada neste ${plataforma.WINDOWS ? 'computador' : 'Mac'}`);
  const ext = (path.extname(String(nome)).toLowerCase().match(/^\.(pdf|png|jpe?g)$/) || ['.pdf'])[0];
  if (SAIDA_TESTE) { fs.writeFileSync(path.join(SAIDA_TESTE, `arquivo-${fila}-${n}x-${Date.now()}${ext}`), conteudo); return { fila, copias: n, trabalho: `${fila}-1`, situacao: 'impresso', args: argsLpArquivo(fila, 'x' + ext, n, rascunho) }; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arquivo-'));
  const arq = path.join(dir, 'Arquivo' + ext);
  try {
    fs.writeFileSync(arq, conteudo, { mode: 0o600 });
    if (plataforma.WINDOWS) {
      await rodar(SUMATRA, ['-print-to', fila, '-print-settings', `${n}x,noscale`, '-silent', '-exit-when-done', arq], 120000);
      return { fila, copias: n, trabalho: '', situacao: 'impresso' };
    }
    const saida = await rodar('/usr/bin/lp', argsLpArquivo(fila, arq, n, rascunho), 30000);
    return { fila, copias: n, trabalho: (saida.match(/\b(\S+-\d+)\b/) || [])[1] || '', situacao: 'fila' };
  } finally { setTimeout(() => fs.rmSync(dir, { recursive: true, force: true }), 60000).unref(); }
}

module.exports = { impressoras, imprimirPdf, imprimirArquivo, ordenar, argsLp, argsLpArquivo, argsSumatra, LADOS };
