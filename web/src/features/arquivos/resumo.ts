// Frases curtas de uma regra Quando / Se / Então (07/12/2026): o cartão e o rodapé do editor leem a mesma função.
import type { Acao, ArquivoFixo, Canal, RegraNova } from '@/lib/ponte'
import { nomeImpressora } from '@/lib/ponte'

export const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']
export const CANAL: Record<Canal, string> = { ml: 'Mercado Livre', tiktok: 'TikTok' }
const juntar = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`)

export function textoDias(dias: number[]) {
  const d = [...dias].sort()
  if (d.length === 7) return 'todos os dias'
  if (d.join() === '1,2,3,4,5') return 'de seg a sex'
  if (d.join() === '0,6') return 'no fim de semana'
  return juntar(d.map((x) => DIAS[x]))
}
export const textoQuando = (r: Pick<RegraNova, 'quando'>) => `${juntar([...r.quando.horarios].sort())}, ${textoDias(r.quando.dias)}`

export function textoSe(r: Pick<RegraNova, 'se'>) {
  const canais = r.se.canais.length && r.se.canais.length < 2 ? r.se.canais.map((c) => CANAL[c]) : []
  const contas = r.se.contas.length ? `conta ${juntar(r.se.contas)}` : ''
  const fora = r.se.lojasFora?.length ? `menos ${juntar(r.se.lojasFora)}` : ''
  const partes = [canais.length ? canais.join('') : 'qualquer canal', contas, fora].filter(Boolean)
  return partes.join(', ')
}

export function textoAcao(a: Acao, arquivos: ArquivoFixo[]) {
  const onde = a.fila ? nomeImpressora(a.fila) : 'impressora padrão'
  if (a.tipo === 'checklist') return `Checklist ${a.escopo === 'todos' ? 'do lote inteiro' : 'do dia'}${a.copias > 1 ? ` (${a.copias} cópias)` : ''}, ${onde}`
  const nome = (arquivos.find((x) => x.id === a.arquivo)?.nome || 'arquivo removido').replace(/\.(pdf|png|jpe?g)$/i, '')
  const qtd = a.copias.modo === 'fixo' ? `${a.copias.n} ${a.copias.n === 1 ? 'cópia' : 'cópias'}` : '1 por etiqueta'
  return `${nome}, ${qtd}, ${onde}, ${a.papel}${a.escala === 'real' ? ' tamanho real' : ''}, ${a.qualidade}`
}
export const textoEntao = (r: Pick<RegraNova, 'entao'>, arquivos: ArquivoFixo[]) => r.entao.map((a) => textoAcao(a, arquivos)).join('; ')

// frase inteira para o rodapé do editor
export function frase(r: RegraNova, arquivos: ArquivoFixo[]) {
  if (!r.quando.horarios.length || !r.quando.dias.length) return 'Escolha pelo menos um horário e um dia.'
  if (!r.entao.length) return 'Adicione pelo menos uma ação em "Então".'
  const se = r.se.canais.length === 1 || r.se.contas.length || r.se.lojasFora?.length ? `, se houver etiquetas de ${textoSe(r)}` : ''
  const acoes = r.entao.map((a) => {
    if (a.tipo === 'checklist') return `imprime o checklist ${a.escopo === 'todos' ? 'do lote inteiro' : 'do dia'}`
    const nome = (arquivos.find((x) => x.id === a.arquivo)?.nome || 'o arquivo').replace(/\.(pdf|png|jpe?g)$/i, '')
    return a.copias.modo === 'fixo' ? `imprime ${a.copias.n} ${a.copias.n === 1 ? 'cópia' : 'cópias'} de ${nome}` : `imprime 1 ${nome} por etiqueta`
  })
  return `Às ${textoQuando(r)}${se}, ${juntar(acoes)}.`
}
