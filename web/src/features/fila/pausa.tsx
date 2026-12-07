// Faixa da pausa por canal (07/12/2026): aparece no topo da Fila quando algum canal está com a
// impressão automática pausada. Mesmo controle do ícone da extensão: retomar um canal (as que
// esperaram continuam na fila) ou imprimir as que esperam daquele canal.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CirclePause, Play, Printer } from 'lucide-react'
import { toast } from 'sonner'
import { plural } from '@/lib/formato'
import { api } from '@/lib/ponte'
import { Button } from '@/components/ui/button'

type Canal = 'mercadoLivre' | 'tiktok' | 'shopee'
type Impressao = { pausa: Record<Canal, boolean>; esperando: Record<Canal, number>; conferirTudo: boolean }
const NOMES: Record<Canal, string> = { mercadoLivre: 'Mercado Livre', tiktok: 'TikTok', shopee: 'Shopee' }

export function FaixaPausa() {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['impressao'], queryFn: () => api<Impressao>('/api/impressao'), refetchInterval: 5000 })
  const atualizar = () => { qc.invalidateQueries({ queryKey: ['impressao'] }); qc.invalidateQueries({ queryKey: ['estado'] }) }
  const retomar = useMutation({
    mutationFn: (canal: Canal) => api<Impressao>('/api/impressao', { pausa: { [canal]: false } }),
    onSuccess: (_r, canal) => { atualizar(); toast.success(`${NOMES[canal]}: as novas etiquetas imprimem sozinhas`) },
    onError: (e) => toast.error((e as Error).message),
  })
  const imprimir = useMutation({
    mutationFn: (canal: Canal) => api<{ impressas: number }>('/api/impressao/imprimir-esperando', { canal }),
    onSuccess: (r) => { atualizar(); toast.success(`${plural(r.impressas, 'etiqueta enviada', 'etiquetas enviadas')} para a impressora`) },
    onError: (e) => toast.error((e as Error).message),
  })
  if (!data) return null
  const pausados = (Object.keys(NOMES) as Canal[]).filter((c) => data.pausa[c])
  if (!pausados.length) return null
  return (
    <section aria-label='Impressão automática pausada' className='flex flex-col gap-2 rounded-xl border border-orange-500/40 bg-orange-500/5 px-4 py-3'>
      {pausados.map((c) => {
        const n = data.esperando[c] || 0
        return (
          <div key={c} className='flex flex-wrap items-center gap-3 text-sm'>
            <CirclePause className='size-4 shrink-0 text-orange-600' aria-hidden='true' />
            <p className='min-w-0 flex-1'>
              <span className='font-medium text-orange-700 dark:text-orange-400'>Pausado: {NOMES[c]}</span>
              <span className='text-muted-foreground'> · {n ? `${plural(n, 'etiqueta esperando', 'etiquetas esperando')} na fila` : 'nenhuma esperando'}</span>
            </p>
            <div className='flex gap-2'>
              {n > 0 && (
                <Button size='sm' variant='outline' disabled={imprimir.isPending}
                  onClick={() => { if (confirm(`Imprimir as ${n} etiquetas do ${NOMES[c]} que esperam?`)) imprimir.mutate(c) }}>
                  <Printer aria-hidden='true' /> Imprimir as {n}
                </Button>
              )}
              <Button size='sm' disabled={retomar.isPending} onClick={() => retomar.mutate(c)}>
                <Play aria-hidden='true' /> Retomar
              </Button>
            </div>
          </div>
        )
      })}
    </section>
  )
}
