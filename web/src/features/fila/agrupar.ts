import { diaIso } from '@/lib/formato'
import { type Pedido } from '@/lib/ponte'

export type Aba = 'fila' | 'falhas' | 'impressas' | 'descartadas'

export const FILTRO: Record<Aba, (p: Pedido) => boolean> = {
  fila: (p) => p.estado === 'aguardando' || p.estado === 'enviando',
  falhas: (p) => p.estado === 'erro',
  impressas: (p) => p.estado === 'impresso',
  descartadas: (p) => p.estado === 'descartado',
}

// "Hoje", "Ontem" ou "qui, 20/11", na ordem em que os pedidos vieram (mais novo primeiro).
export function agruparPorDia(pedidos: Pedido[], agora = new Date()) {
  const hoje = diaIso(agora)
  const ontem = diaIso(new Date(agora.getTime() - 864e5))
  const grupos: { dia: string; rotulo: string; itens: Pedido[] }[] = []
  for (const p of pedidos) {
    const dia = diaIso(new Date(p.hora))
    let g = grupos.find((x) => x.dia === dia)
    if (!g) {
      const rotulo = dia === hoje ? 'Hoje' : dia === ontem ? 'Ontem'
        : new Date(p.hora).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' })
      g = { dia, rotulo, itens: [] }
      grupos.push(g)
    }
    g.itens.push(p)
  }
  return grupos
}

// Impressão em lote: da mais antiga para a mais nova (a ordem em que chegaram do marketplace).
export const ordemDeImpressao = (selecionados: Pedido[]) => [...selecionados].sort((a, b) => (a.hora < b.hora ? -1 : a.hora > b.hora ? 1 : 0))

// Mesmo envio pode chegar mais de uma vez (baixou de novo): soma as impressões de todas as cópias.
export function vezesImpresso(p: Pedido, todos: Pedido[]) {
  if (!p.id) return p.impressoes ?? 0
  return todos.filter((x) => x.id === p.id).reduce((s, x) => s + (x.impressoes ?? 0), 0)
}

export function resumoLote(ok: number, falhas: number) {
  if (!falhas) return `${ok} ${ok === 1 ? 'etiqueta enviada' : 'etiquetas enviadas'} para a impressora`
  if (!ok) return `${falhas === 1 ? 'A etiqueta falhou' : `As ${falhas} etiquetas falharam`}`
  return `${ok} enviada(s) e ${falhas} com falha`
}

// Final em letra grande na etiqueta (5 do Mercado Livre, 4 do TikTok). É a chave para achar o pacote,
// então nunca pode servir para dois envios: se bater com outro, cresce até ficar único.
const codigoDe = (p: Pedido) => p.rastreio || (/^\d{8,}$/.test(p.id) ? p.id : '')
export function finalUnico(p: Pedido, todos: Pedido[]) {
  const c = codigoDe(p)
  if (!c) return ''
  const outros = new Set(todos.map(codigoDe).filter((x) => x && x !== c))
  const bate = (n: number) => [...outros].some((x) => x.endsWith(c.slice(-n)))
  let n = p.rastreio ? 4 : 5
  while (n < c.length && bate(n)) n++
  return c.slice(-n)
}

// Enviadas nas últimas 24 h que ninguém confirmou no papel; suspeitas primeiro, depois as últimas que saíram.
export const impressaEm = (p: Pedido) => p.impressaEm ?? [...(p.eventos ?? [])].reverse().find((e) => e.tipo === 'impressa')?.quando ?? p.hora
export function aConferir(pedidos: Pedido[], agora = new Date()) {
  return pedidos
    .filter((p) => p.estado === 'impresso' && !p.conferido && agora.getTime() - new Date(impressaEm(p)).getTime() < 864e5)
    .sort((a, b) => Number(!!b.suspeita) - Number(!!a.suspeita) || (impressaEm(a) > impressaEm(b) ? -1 : 1))
}

// Busca da Fila: nome, comprador, apelido, final, envio, rastreio, número do pedido ou do pacote.
// Número colado do site pode vir com "#", espaço, ponto ou hífen.
const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
export function combina(p: Pedido, busca: string, origem = '') {
  const q = semAcento(busca.trim())
  if (!q) return true
  const alvo = semAcento([p.nome, p.comprador, p.nick, p.id, p.rastreio, ...(p.vendas ?? []), ...(p.chaves ?? []), p.origem, p.tipo, origem].filter(Boolean).join(' '))
  const numero = q.replace(/[#\s.-]/g, '')
  return alvo.includes(q) || (/^\d{4,}$/.test(numero) && alvo.includes(numero))
}
