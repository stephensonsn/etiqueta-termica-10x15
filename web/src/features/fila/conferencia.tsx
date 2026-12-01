import { useState } from 'react'
import { CircleCheck, CircleHelp, Printer, TriangleAlert } from 'lucide-react'
import { hora, plural } from '@/lib/formato'
import { type Pedido } from '@/lib/ponte'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { finalUnico, impressaEm } from './agrupar'
import { tituloDoEnvio } from './detalhe'

// A impressora não confirma o papel: a Fila pergunta, e reimprime só o que a pessoa marcar.
export function ConferenciaPapel({ itens, todos, ocupado, onCertas, onFalharam }: {
  itens: Pedido[]; todos: Pedido[]; ocupado: boolean
  onCertas: (itens: Pedido[]) => void
  onFalharam: (falhas: Pedido[], imprimir: boolean) => void
}) {
  const [aberto, setAberto] = useState(false)
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set())
  if (!itens.length) return null
  const suspeitas = itens.filter((p) => p.suspeita)
  const falhas = itens.filter((p) => marcadas.has(p.jid))
  const concluir = (imprimir: boolean) => { onFalharam(falhas, imprimir); setAberto(false) }
  return (
    <section aria-label='Conferência do papel' className='flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3'>
      {suspeitas.length ? <TriangleAlert className='size-5 shrink-0 text-amber-700 dark:text-amber-300' aria-hidden='true' /> : <CircleHelp className='size-5 shrink-0 text-amber-700 dark:text-amber-300' aria-hidden='true' />}
      <div className='min-w-56 flex-1'>
        <p className='font-medium'>{itens.length === 1 ? 'A etiqueta saiu certa no papel?' : `As ${itens.length} etiquetas saíram certas no papel?`}</p>
        <p className='text-sm text-muted-foreground'>
          {suspeitas.length ? `${plural(suspeitas.length, 'pode ter falhado', 'podem ter falhado')}: ${suspeitas[0].suspeita}.` : 'A impressora não avisa a ponte quando falha; só você vê o papel.'}
        </p>
      </div>
      <div className='grid w-full grid-cols-2 gap-2 sm:w-auto'>
        <Button variant='outline' disabled={ocupado} onClick={() => onCertas(itens)}><CircleCheck aria-hidden='true' /> Saíram certas</Button>
        <Button disabled={ocupado} onClick={() => { setMarcadas(new Set(suspeitas.map((p) => p.jid))); setAberto(true) }}><TriangleAlert aria-hidden='true' /> Alguma falhou</Button>
      </div>

      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className='flex max-h-[90svh] flex-col sm:max-w-lg'>
          <DialogHeader>
            <DialogTitle>Quais saíram com erro?</DialogTitle>
            <DialogDescription>Marque pelo final em letra grande da etiqueta. As outras continuam esperando a sua resposta.</DialogDescription>
          </DialogHeader>
          <ul className='min-h-0 flex-1 overflow-y-auto rounded-md border'>
            {itens.map((p) => (
              <li key={p.jid} className='border-b last:border-b-0'>
                <label className='flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-muted/40'>
                  <Checkbox checked={marcadas.has(p.jid)} aria-label={`Saiu com erro: ${tituloDoEnvio(p)}`}
                    onCheckedChange={(v) => setMarcadas((s) => { const n = new Set(s); if (v) n.add(p.jid); else n.delete(p.jid); return n })} />
                  <span className='min-w-16 shrink-0 text-center text-lg font-bold tabular-nums'>{finalUnico(p, todos)}</span>
                  <span className='min-w-0 flex-1'>
                    <span className='line-clamp-2 font-medium'>{tituloDoEnvio(p)}</span>
                    <span className='block text-xs text-muted-foreground'>{p.suspeita ? `Pode ter falhado: ${p.suspeita}` : `Enviada às ${hora(impressaEm(p))}`}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <DialogFooter className='grid grid-cols-1 gap-2 sm:grid-cols-2'>
            <Button variant='outline' disabled={!falhas.length || ocupado} onClick={() => concluir(false)}>Só marcar como falha</Button>
            <Button disabled={!falhas.length || ocupado} onClick={() => concluir(true)}><Printer aria-hidden='true' /> Imprimir de novo ({falhas.length})</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
