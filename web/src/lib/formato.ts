// Formatos brasileiros usados em todas as telas.
const fuso = 'America/Sao_Paulo'

export const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: fuso })

export const dataHora = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: fuso })

export const diaIso = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: fuso })

export const ehHoje = (iso: string) => diaIso(new Date(iso)) === diaIso()

export const numero = (n: number) => n.toLocaleString('pt-BR')

export const plural = (n: number, um: string, varios: string) => `${numero(n)} ${n === 1 ? um : varios}`

// Nome com a primeira letra maiúscula: nada de tudo maiúsculo ou tudo minúsculo.
const PARTICULAS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'di', 'del', 'della'])
export function nomeProprio(texto?: string) {
  const t = String(texto ?? '').trim()
  const tudoMaiusculo = t === t.toLocaleUpperCase('pt-BR')
  return t.split(/\s+/).map((p, n) => {
    const min = p.toLocaleLowerCase('pt-BR'), mai = p.toLocaleUpperCase('pt-BR')
    if (p === 'E' && !tudoMaiusculo) return p // pode ser inicial do nome
    if (n && PARTICULAS.has(min)) return min
    if (/^(?:II|III|IV|VI|VII|VIII)$/i.test(p)) return mai
    if (p !== min && p !== mai) return p // grafia mista (McDonald) fica como veio
    return min.replace(/(^|[-'’])(\p{L})/gu, (_, a: string, b: string) => a + b.toLocaleUpperCase('pt-BR'))
  }).join(' ')
}

// Comprador e quem recebe são a mesma pessoa quando primeiro e último nome batem (07/12/2026: Fernando Lobo
// = Fernando Henrique Liermann Lobo). Com um nome só (apelido), basta uma palavra em comum. Partículas e
// iniciais não contam. Exemplo de pessoas diferentes: Lucas Rezende comprou, a etiqueta saiu para Maria Beatriz.
const palavrasDoNome = (t?: string) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .split(/[^a-z0-9]+/).filter((p) => p.length >= 3 && !PARTICULAS.has(p))
export function nomesDiferentes(a?: string, b?: string) {
  const x = palavrasDoNome(a), y = palavrasDoNome(b)
  if (!x.length || !y.length) return false
  if (x.length >= 2 && y.length >= 2) return x[0] !== y[0] || x[x.length - 1] !== y[y.length - 1]
  return !x.some((p) => y.includes(p))
}
