// Padrão único de endereço das etiquetas: o mesmo do Mercado Livre, para todas as plataformas.
//   Nome do destinatário (usuario)
//   Endereço: Rua Número, Bairro
//   CEP: 00000000
//   Cidade de destino: Cidade, Estado
//   Complemento: ...
// Só texto: não conhece imagem nem impressora.
'use strict';

const UFS = { AC: 'Acre', AL: 'Alagoas', AP: 'Amapá', AM: 'Amazonas', BA: 'Bahia', CE: 'Ceará', DF: 'Distrito Federal', ES: 'Espírito Santo', GO: 'Goiás', MA: 'Maranhão', MT: 'Mato Grosso', MS: 'Mato Grosso do Sul', MG: 'Minas Gerais', PA: 'Pará', PB: 'Paraíba', PR: 'Paraná', PE: 'Pernambuco', PI: 'Piauí', RJ: 'Rio de Janeiro', RN: 'Rio Grande do Norte', RS: 'Rio Grande do Sul', RO: 'Rondônia', RR: 'Roraima', SC: 'Santa Catarina', SP: 'São Paulo', SE: 'Sergipe', TO: 'Tocantins' };
const semAcento = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, '');
const limpo = (v, max = 120) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f^~\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const maiuscula = (t) => t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1);

// "SP", "sao paulo" ou "Sã oPaulo" -> "São Paulo"; '' se não for estado do Brasil
function estado(v) {
  const s = semAcento(v || '');
  for (const [uf, nome] of Object.entries(UFS)) if (s === uf.toLowerCase() || s === semAcento(nome)) return nome;
  return '';
}

function linhasEndereco(c) {
  const linhas = [
    `Endereço: ${[[maiuscula(c.rua), c.numero].filter(Boolean).join(' '), c.bairro && maiuscula(c.bairro)].filter(Boolean).join(', ')}`,
    `CEP: ${c.cep}`,
    `Cidade de destino: ${c.cidade}, ${estado(c.uf) || c.uf}`,
  ];
  if (c.complemento) linhas.push(`Complemento: ${c.complemento}`);
  return linhas;
}

function linhaNome(c, comUsuario = true) {
  const u = (c.usuario || c.nick || '').replace(/^@/, '');
  return comUsuario && u && u.toLowerCase() !== c.nome.toLowerCase() ? `${c.nome} (${u})` : c.nome;
}

// A iMile quebra a linha no meio da palavra ("penha ru" / "a kampala"). Junta de novo:
// com vírgula no fim, ou se a próxima letra ainda caberia na linha, o corte foi num espaço.
// linhas: [{ t, x1 }] com x1 em pontos; limite: até onde o texto pode ir na linha.
// Palavra inteira conhecida no fim da linha seguida de um começo de palavra: era espaço
const INTEIRAS = /(?:^|[\s,])(rua|avenida|travessa|alameda|estrada|rodovia|casa|apto|apartamento|bloco|torre|lote|quadra|fundos|jardim|jd|vila|parque|santa|santo|são|de|da|do|das|dos)$/i;
function juntarLinhas(linhas, limite, largLetra = 11) {
  let s = '';
  linhas.forEach((l, i) => {
    const t = l.t.trim();
    if (i) {
      const ant = linhas[i - 1];
      const fim = s.slice(-1), ini = t.charAt(0);
      const sobrava = ant.x1 + largLetra + 3 < limite;
      const palavraNova = /[a-zà-ú0-9]/.test(fim) && /[A-ZÀ-Ú]/.test(ini);
      const inteira = INTEIRAS.test(s) && /^[a-zà-ú]{3,}|^\d/i.test(t);
      s += ini !== ',' && (fim === ',' || sobrava || palavraNova || inteira) ? ' ' : '';
    }
    s += t;
  });
  return s.replace(/,(?=\S)/g, ', ').replace(/\s+/g, ' ').trim();
}

const VIA = '(?:rua|r\\.|avenida|av\\.?|travessa|tv\\.?|alameda|al\\.|estrada|estr\\.?|rodovia|rod\\.?)';
const VIA2 = '(?:praça|praca|largo|viela|beco|ladeira|passagem|servidão|servidao|quadra)';
// "complemento, Bairro Rua Nome 123, Cidade, Estado, CEP" (ordem da iMile) -> campos.
// Devolve null se não for esse desenho: quem chamou deixa a etiqueta como veio.
function separarTextoImile(texto) {
  const p = texto.split(',').map((x) => x.trim()).filter(Boolean);
  if (p.length < 4) return null;
  const cep = p.pop().replace(/[\s.-]/g, '');
  const uf = estado(p.pop());
  if (!/^\d{8}$/.test(cep) || !uf) return null;
  const cidade = p.pop();
  const trecho = p.pop();
  const complemento = p.join(', ');
  const num = trecho.match(/^(.*\D)\s+(\d+\s?[a-z]?|s\/?n[º°.]?)$/i);
  const semNum = num ? num[1].trim() : trecho;
  let bairro = '', rua = semNum;
  for (const v of [VIA, VIA2]) {
    const m = semNum.match(new RegExp(`^(?:(.*?)\\s+)?(${v}\\s+.+)$`, 'i'));
    if (m) { bairro = m[1] || ''; rua = m[2]; break; }
  }
  return { rua, numero: num ? num[2] : '', bairro, cidade, uf, cep, complemento };
}

// Parte do código que a etiqueta já imprime em letra grande: é por ela que se bate o olho.
// Mercado Livre: 5 últimos do envio; TikTok (iMile): 4 últimos do rastreio.
function finalVisivel(codigo, plataforma) {
  const d = String(codigo || '').replace(/\D/g, '');
  return d.length < 8 ? '' : d.slice(plataforma === 'TikTok' ? -4 : -5);
}

module.exports = { UFS, estado, limpo, linhasEndereco, linhaNome, juntarLinhas, separarTextoImile, finalVisivel };
