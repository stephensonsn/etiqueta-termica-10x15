// Etiqueta do Mercado Livre com a rua no lugar do nome (14/12/2026): entra o nome do comprador, só naquela linha.
'use strict';
const assert = require('assert');
const { renderizar } = require('../src/etiqueta');
const { nomeEhEndereco, trocarNome } = require('../src/endereco/destinatario');
const etiqueta = (nome) => renderizar(`^XA^CI28^FO56,690^GB688,3,3^FS^FO56,716^A0N,25,25^FD${nome}^FS^FO56,752^A0N,25,25^FDEndereco: Rua das Flores 10^FS^FO600,726^BQN,2,5^FDQA,teste^FS^FO56,970^GB688,3,3^FS^XZ`, 800, 1200);
(async () => {
  for (const n of ['Av Central', 'Avenida Brasil 10', 'Rua das Flores', 'R. Sete', 'Travessa Um']) assert(nomeEhEndereco(n), n);
  for (const n of ['Ruan Teste', 'Alana Rua', 'Avelino Souza', 'Rosa Praca', 'Maria Estrada', 'Al Pacino', '']) assert(!nomeEhEndereco(n), n);
  const img = await etiqueta('Rua das Flores (USUARIO1)');
  const dados = { nome: 'Rua das Flores', nick: 'USUARIO1', comprador: 'Pessoa de Teste' };
  const nova = await trocarNome(img, dados);
  assert(nova, 'trocou');
  let dif = 0;
  for (let i = 0; i < img.bits.length; i++) if (img.bits[i] !== nova.bits[i]) { dif++; const y = Math.floor(i / img.l), x = i % img.l; assert(y >= 712 && y <= 745 && x < 600, `só a linha do nome muda (${x},${y})`); }
  assert(dif > 200);
  assert.strictEqual(await trocarNome(img, { ...dados, comprador: '' }), null, 'sem comprador não troca');
  assert.strictEqual(await trocarNome(await etiqueta('Outra Pessoa Qualquer'), dados), null, 'linha diferente não é apagada');
  assert.strictEqual(await trocarNome(img, { ...dados, nome: 'Ana Teste' }), null, 'nome de gente fica');
  console.log('ok: rua no lugar do nome vira o nome do comprador, só naquela linha');
})().catch((e) => { console.error(e); process.exit(1); });
