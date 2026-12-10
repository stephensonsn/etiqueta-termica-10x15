import { diaIso } from '@/lib/formato'
import { type ItemSeparacao } from '@/lib/ponte'

export type Prazo = 'hoje' | 'futuro' | 'sem'

// Prazo vencido ou marcado como atrasado conta como de hoje (07/12/2026): a planilha exportada no sábado
// diz "despachar hoje" e a etiqueta já traz o prazo novo (seg, 16:00). Sem prazo reconhecido fica para conferir.
export function prazo(i: ItemSeparacao, hoje = diaIso()): Prazo {
  if (i.impressa) return 'hoje' // 10/12/2026: etiqueta já impressa vai hoje, mesmo com prazo futuro
  if (!i.ship_date) return 'sem'
  return i.ship_late || i.ship_date <= hoje ? 'hoje' : 'futuro'
}

export function gruposDoDia(itens: ItemSeparacao[], hoje = diaIso()) {
  const g = new Set<string>()
  for (const i of itens) if (prazo(i, hoje) === 'hoje') g.add(i.group)
  return g
}
