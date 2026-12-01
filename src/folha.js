// Impressora de folha (A4): manda o PDF da separação direto para a impressora do Mac (Brother, HP...),
// sem baixar. A térmica nunca entra nesta lista, e a etiqueta nunca vai para a impressora de folha.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const SAIDA_TESTE = process.env.ETIQUETA_SAIDA_TESTE; // teste: grava o PDF e não imprime nada
const TERMICA = /etiqueta|label|t[eé]rmica|thermal|zebra|oia|argox|elgin|tsc|9x20|100x150|10x15/i;
const rodar = (bin, args, ms = 15000) => new Promise((ok, erro) => execFile(bin, args, { timeout: ms, env: { ...process.env, LANG: 'C', LC_ALL: 'C' } },
  (e, so, se) => (e ? erro(new Error(String(se || e.message).trim().split('\n')[0].slice(0, 200))) : ok(String(so)))));

// filas do macOS que são impressora de folha; a ordem põe a Brother e a padrão na frente
function ordenar(filas, padrao = '') {
  const nota = (f) => (/brother/i.test(f) ? 2 : 0) + (f === padrao ? 1 : 0);
  return filas.filter((f) => f && !TERMICA.test(f)).sort((a, b) => nota(b) - nota(a));
}
async function impressoras(escolhida = '') {
  if (SAIDA_TESTE) return { filas: ['Brother_Teste', 'HP_Teste'], escolhida: escolhida || 'Brother_Teste' };
  const filas = (await rodar('/usr/bin/lpstat', ['-e']).catch(() => '')).split('\n').map((l) => l.trim());
  const padrao = ((await rodar('/usr/bin/lpstat', ['-d']).catch(() => '')).match(/:\s*(\S+)\s*$/) || [])[1] || '';
  const lista = ordenar(filas, padrao);
  return { filas: lista, escolhida: lista.includes(escolhida) ? escolhida : lista[0] || '' };
}

// Padrão: frente e verso virando pelo lado maior (como folha de livro); a tela pode trocar a cada impressão.
const LADOS = { longo: 'two-sided-long-edge', curto: 'two-sided-short-edge', frente: 'one-sided' };
const argsLp = (fila, arq, lados = 'longo') => ['-d', fila, '-t', 'Separação do dia', '-o', 'media=A4', '-o', `sides=${LADOS[lados] || LADOS.longo}`, '-o', 'print-scaling=none', arq];

// Devolve { fila, trabalho, situacao }: "impresso" quando o macOS terminou de mandar; "fila" se ainda espera.
async function imprimirPdf(pdf, fila, lados = 'longo') {
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('o checklist não veio em PDF');
  const { filas } = await impressoras();
  if (!filas.includes(fila)) throw new Error('escolha uma impressora de folha instalada neste Mac');
  if (SAIDA_TESTE) { fs.writeFileSync(path.join(SAIDA_TESTE, `folha-${fila}-${Date.now()}.pdf`), pdf); return { fila, trabalho: `${fila}-1`, situacao: 'impresso', args: argsLp(fila, 'x.pdf', lados) }; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'separacao-'));
  const arq = path.join(dir, 'Separacao.pdf');
  try {
    fs.writeFileSync(arq, pdf, { mode: 0o600 });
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

module.exports = { impressoras, imprimirPdf, ordenar, argsLp, LADOS };
