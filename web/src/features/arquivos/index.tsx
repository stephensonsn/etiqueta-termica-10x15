// Arquivos fixos (07/12/2026): cartinha da loja e outros arquivos guardados, impressos na impressora de folha
// (nunca na térmica) em rascunho. Um deles acompanha os pedidos: todo dia no horário sai uma cópia por
// etiqueta de envio impressa desde a última vez.
import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, ExternalLink, FileText, LoaderCircle, Printer, Trash2, TriangleAlert, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { numero, plural } from '@/lib/formato'
import { api, ErroPonte, type ArquivoFixo, type EstadoArquivos, nomeImpressora, useArquivos, useFolha } from '@/lib/ponte'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Pagina } from '@/components/layout/pagina'

const SITUACAO: Record<string, string> = { impresso: 'enviada para a impressora', enviando: 'enviando', nada: 'sem etiquetas, nada impresso', falhou: 'não saiu', pulado: 'pulado (computador desligado no horário)' }
const quando = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')
const lerBase64 = (f: File) => new Promise<string>((ok, erro) => {
  const r = new FileReader()
  r.onload = () => ok(String(r.result).split(',')[1])
  r.onerror = () => erro(new Error(`Não abriu ${f.name}`))
  r.readAsDataURL(f)
})

export function Arquivos() {
  const qc = useQueryClient()
  const { data, isLoading, isError, error } = useArquivos()
  const { data: folha } = useFolha()
  const entrada = useRef<HTMLInputElement>(null)
  const [remover, setRemover] = useState<ArquivoFixo | null>(null)
  const atualizar = (e: EstadoArquivos) => qc.setQueryData(['arquivos'], e)
  const erro = (e: Error) => toast.error(e instanceof ErroPonte ? e.message : 'A ponte não respondeu.')

  const enviar = useMutation({
    mutationFn: async (f: File) => api<EstadoArquivos>('/api/arquivos/enviar', { nome: f.name, base64: await lerBase64(f) }),
    onSuccess: (e) => { atualizar(e); toast.success('Arquivo guardado.') }, onError: erro,
  })
  const agenda = useMutation({
    mutationFn: (b: Partial<EstadoArquivos['agenda']>) => api<EstadoArquivos>('/api/arquivos/agenda', b),
    onSuccess: atualizar, onError: erro,
  })
  const agora = useMutation({
    mutationFn: () => api<EstadoArquivos>('/api/arquivos/agora', {}),
    onSuccess: (e) => { atualizar(e); const u = e.agenda.ultima; toast.success(u && u.qtd ? `${plural(u.qtd, 'cópia enviada', 'cópias enviadas')} para a impressora.` : 'Nenhuma etiqueta nova: nada impresso.') },
    onError: (e: Error) => { erro(e); qc.invalidateQueries({ queryKey: ['arquivos'] }) },
  })
  const apagar = useMutation({
    mutationFn: (id: string) => api<EstadoArquivos>('/api/arquivos/remover', { id }),
    onSuccess: (e) => { atualizar(e); toast.success('Arquivo removido.') }, onError: erro,
  })

  const ag = data?.agenda
  const filaAgenda = ag?.fila && folha?.filas.includes(ag.fila) ? ag.fila : folha?.escolhida || ''
  const acompanha = data?.arquivos.find((a) => a.id === ag?.acompanha)
  const u = ag?.ultima

  return (
    <Pagina
      titulo='Arquivos'
      descricao='Cartinha da loja e outros arquivos guardados, impressos na impressora de folha em rascunho.'
      acoes={
        <>
          <input ref={entrada} type='file' accept='application/pdf,image/png,image/jpeg' className='hidden'
            onChange={(e) => { const f = e.target.files?.[0]; if (f) enviar.mutate(f); e.target.value = '' }} />
          <Button onClick={() => entrada.current?.click()} disabled={enviar.isPending}>
            {enviar.isPending ? <LoaderCircle className='animate-spin' aria-hidden='true' /> : <Upload aria-hidden='true' />} Enviar arquivo
          </Button>
        </>
      }
    >
      {isError && (
        <Alert variant='destructive'>
          <TriangleAlert aria-hidden='true' />
          <AlertTitle>A ponte não respondeu</AlertTitle>
          <AlertDescription>{(error as Error).message}</AlertDescription>
        </Alert>
      )}
      {u?.situacao === 'falhou' && (
        <Alert variant='destructive'>
          <TriangleAlert aria-hidden='true' />
          <AlertTitle>A impressão agendada de {quando(u.em)} não saiu</AlertTitle>
          <AlertDescription>{u.erro} Confira a impressora e use Imprimir agora.</AlertDescription>
        </Alert>
      )}

      {/* agendamento: 4 números na mesma grade */}
      <Card>
        <CardHeader>
          <CardTitle className='flex items-center gap-2'><CalendarClock className='size-5' aria-hidden='true' /> Impressão agendada</CardTitle>
          <CardDescription>
            Todo dia no horário sai uma cópia de <b>{acompanha ? acompanha.nome : 'nenhum arquivo'}</b> por etiqueta de envio impressa desde a última vez.
            Se o computador estiver desligado no horário, sai quando ligar, até as {data?.limite || '12:00'}.
          </CardDescription>
        </CardHeader>
        <CardContent className='grid gap-4'>
          <div className='grid grid-cols-2 gap-4 xl:grid-cols-4'>
            <Resumo titulo='Sai na próxima vez' valor={isLoading ? '…' : numero(data?.previa ?? 0)} detalhe={plural(data?.previa ?? 0, 'cópia', 'cópias') + ' (etiquetas novas)'} />
            <Resumo titulo='Horário' valor={ag?.hora || '07:00'} detalhe={ag?.ligado ? 'ligado' : 'desligado'} alerta={!ag?.ligado} />
            <Resumo titulo='Última vez' valor={u ? numero(u.qtd) : '—'} detalhe={u ? `${quando(u.em) || u.dia}, ${SITUACAO[u.situacao] || u.situacao}` : 'ainda não rodou'} alerta={u?.situacao === 'falhou'} />
            <Resumo titulo='Impressora' valor={filaAgenda ? nomeImpressora(filaAgenda) : '—'} detalhe='rascunho, sem escala' />
          </div>
          <div className='grid grid-cols-1 items-end gap-4 sm:grid-cols-2 xl:grid-cols-4'>
            <div className='flex h-9 items-center gap-3'>
              <Switch id='agenda-ligada' checked={!!ag?.ligado} onCheckedChange={(v) => agenda.mutate({ ligado: v })} disabled={!data} />
              <Label htmlFor='agenda-ligada'>Imprimir todo dia</Label>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='agenda-hora'>Horário</Label>
              <Input id='agenda-hora' type='time' defaultValue={ag?.hora || '07:00'} key={ag?.hora} onBlur={(e) => e.target.value && e.target.value !== ag?.hora && agenda.mutate({ hora: e.target.value })} />
            </div>
            <div className='grid gap-1.5'>
              <Label>Impressora</Label>
              <Select value={filaAgenda} onValueChange={(v) => agenda.mutate({ fila: v })} disabled={!folha?.filas.length}>
                <SelectTrigger aria-label='Impressora do agendamento'><SelectValue placeholder='Nenhuma impressora de folha' /></SelectTrigger>
                <SelectContent>{(folha?.filas || []).map((f) => <SelectItem key={f} value={f}>{nomeImpressora(f)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Button variant='outline' onClick={() => agora.mutate()} disabled={!acompanha || agora.isPending}>
              {agora.isPending ? <LoaderCircle className='animate-spin' aria-hidden='true' /> : <Printer aria-hidden='true' />} Imprimir agora ({numero(data?.previa ?? 0)})
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* arquivos guardados: grade única, cartões da mesma altura */}
      <section className='grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3' aria-label='Arquivos guardados'>
        {isLoading && [0, 1, 2].map((i) => <Skeleton key={i} className='h-64' />)}
        {data?.arquivos.map((a) => (
          <CartaoArquivo key={a.id} a={a} acompanha={a.id === ag?.acompanha} filas={folha?.filas || []} filaPadrao={filaAgenda}
            onAcompanhar={() => agenda.mutate({ acompanha: a.id })} onRemover={() => setRemover(a)} onImpresso={atualizar} />
        ))}
        {data && !data.arquivos.length && (
          <Card className='md:col-span-2 xl:col-span-3'><CardContent className='py-10 text-center text-sm text-muted-foreground'>Nenhum arquivo guardado. Envie a cartinha em PDF ou imagem.</CardContent></Card>
        )}
      </section>

      <ConfirmDialog open={!!remover} onOpenChange={(v) => !v && setRemover(null)} title='Remover arquivo' destructive
        desc={remover ? `${remover.nome} sai da lista${remover.id === ag?.acompanha ? ' e a impressão agendada fica sem arquivo' : ''}.` : ''}
        confirmText='Remover' handleConfirm={() => { if (remover) apagar.mutate(remover.id); setRemover(null) }} />
    </Pagina>
  )
}

function CartaoArquivo({ a, acompanha, filas, filaPadrao, onAcompanhar, onRemover, onImpresso }: {
  a: ArquivoFixo; acompanha: boolean; filas: string[]; filaPadrao: string; onAcompanhar: () => void; onRemover: () => void; onImpresso: (e: EstadoArquivos) => void
}) {
  const [copias, setCopias] = useState(1)
  const [fila, setFila] = useState('')
  const destino = fila || filaPadrao
  const url = `/api/arquivos/ver?id=${a.id}`
  const imprimir = useMutation({
    mutationFn: () => api<{ copias: number; fila: string; estado: EstadoArquivos }>('/api/arquivos/imprimir', { id: a.id, copias, fila: destino }),
    onSuccess: (r) => { onImpresso(r.estado); toast.success(`${plural(r.copias, 'cópia enviada', 'cópias enviadas')} para ${nomeImpressora(r.fila)}.`) },
    onError: (e: Error) => toast.error(e instanceof ErroPonte ? e.message : 'A ponte não respondeu.'),
  })
  return (
    <Card className={cn('h-full gap-3 py-4', acompanha && 'ring-2 ring-primary/40')}>
      <CardContent className='grid h-full grid-rows-[auto_1fr_auto] gap-3 px-4'>
        <div className='flex items-start justify-between gap-2'>
          <div className='min-w-0'>
            <p className='truncate font-medium' title={a.nome}>{a.nome}</p>
            <p className='text-xs text-muted-foreground'>{Math.max(1, Math.round(a.bytes / 1024))} KB, guardado em {quando(a.em)}</p>
          </div>
          {acompanha && <Badge variant='secondary' className='shrink-0'>Acompanha os pedidos</Badge>}
        </div>
        <a href={url} target='_blank' rel='noreferrer' className='flex h-40 items-center justify-center overflow-hidden rounded-md border bg-muted/40' aria-label={`Abrir ${a.nome}`}>
          {a.tipo.startsWith('image/')
            ? <img src={url} alt={a.nome} className='h-full object-contain' />
            : <span className='flex flex-col items-center gap-1 text-sm text-muted-foreground'><FileText className='size-8' aria-hidden='true' /> PDF <ExternalLink className='size-3.5' aria-hidden='true' /></span>}
        </a>
        <div className='grid gap-2'>
          <div className='grid grid-cols-[5rem_1fr] gap-2'>
            <Input type='number' min={1} max={500} value={copias} onChange={(e) => setCopias(Math.max(1, Math.min(500, Number(e.target.value) || 1)))} aria-label='Quantidade de cópias' />
            <Select value={destino} onValueChange={setFila} disabled={!filas.length}>
              <SelectTrigger aria-label='Impressora'><SelectValue placeholder='Nenhuma impressora de folha' /></SelectTrigger>
              <SelectContent>{filas.map((f) => <SelectItem key={f} value={f}>{nomeImpressora(f)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className='grid grid-cols-3 gap-2'>
            <Button onClick={() => imprimir.mutate()} disabled={!destino || imprimir.isPending}>
              {imprimir.isPending ? <LoaderCircle className='animate-spin' aria-hidden='true' /> : <Printer aria-hidden='true' />} Imprimir
            </Button>
            <Button variant='outline' onClick={onAcompanhar} disabled={acompanha}>{acompanha ? 'Agendado' : 'Agendar'}</Button>
            <Button variant='outline' onClick={onRemover} aria-label={`Remover ${a.nome}`}><Trash2 aria-hidden='true' /> Remover</Button>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function Resumo({ titulo, valor, detalhe, alerta }: { titulo: string; valor: string; detalhe: string; alerta?: boolean }) {
  return (
    <Card className='h-full gap-1 py-4'>
      <CardContent className='px-4'>
        <p className='text-sm text-muted-foreground'>{titulo}</p>
        <p className='truncate text-2xl font-semibold tabular-nums whitespace-nowrap'>{valor}</p>
        <p className={cn('truncate text-xs', alerta ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground')}>{detalhe}</p>
      </CardContent>
    </Card>
  )
}
