// Configurações > Atualização (17/12/2026): versão instalada, versão nova publicada, novidades e "Atualizar agora".
// Quem instala é o atualizador do sistema (Mac: serviço diário; Windows: tarefa diária), pedido pela ponte. A ponte
// reinicia no meio da instalação: a tela mostra "Reiniciando" até ela voltar e confere a versão.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, ChevronDown, CircleAlert, Clock, Download, Loader2, RefreshCw, ShieldCheck, Sparkles, Wrench } from 'lucide-react'
import { toast } from 'sonner'
import { dataHora } from '@/lib/formato'
import { type EstadoAtualizacao, instalarAtualizacao, procurarAtualizacao, salvarConfig, useAtualizacao } from '@/lib/ponte'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'

const ETAPAS = [
  { passo: 'baixando', titulo: 'Baixar', Icone: Download },
  { passo: 'conferindo', titulo: 'Conferir o arquivo', Icone: ShieldCheck },
  { passo: 'esperando', titulo: 'Esperar a impressão parar', Icone: Clock },
  { passo: 'instalando', titulo: 'Instalar', Icone: Wrench },
] as const
const ORDEM = ['pedido', 'procurando', 'baixando', 'conferindo', 'esperando', 'instalando', 'pronto']
const ATIVOS = ['pedido', 'procurando', 'baixando', 'conferindo', 'esperando', 'instalando']

const TEXTO_PASSO: Record<string, string> = {
  pedido: 'Pedido enviado. Começa em alguns segundos.',
  procurando: 'Procurando a versão nova…',
  baixando: 'Baixando a versão nova…',
  conferindo: 'Conferindo se o arquivo baixado é o publicado…',
  esperando: 'Esperando a impressão parar (5 minutos sem etiqueta) para instalar.',
  instalando: 'Instalando. A impressão para por cerca de 1 minuto.',
}

function Etapas({ passo }: { passo: string }) {
  const atual = ORDEM.indexOf(passo)
  return (
    <ol className='grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4'>
      {ETAPAS.map((e) => {
        const i = ORDEM.indexOf(e.passo)
        const feito = atual > i
        const agora = atual === i
        return (
          <li key={e.passo} aria-current={agora ? 'step' : undefined}
            className={cn('flex h-full items-center gap-3 rounded-lg border px-4 py-3 text-sm',
              agora && 'border-primary/40 bg-primary/5', feito && 'border-emerald-600/30 bg-emerald-600/5')}>
            {feito ? <CheckCircle2 className='size-4 shrink-0 text-emerald-700 dark:text-emerald-400' aria-hidden='true' />
              : agora ? <Loader2 className='size-4 shrink-0 animate-spin text-primary' aria-hidden='true' />
                : <e.Icone className='size-4 shrink-0 text-muted-foreground' aria-hidden='true' />}
            <span className='min-w-0'>
              <span className='block font-medium'>{e.titulo}</span>
              <span className='block text-xs text-muted-foreground'>{feito ? 'Feito' : agora ? 'Agora' : 'A seguir'}</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

function Numero({ rotulo, valor, detalhe, destaque }: { rotulo: string; valor: string; detalhe: string; destaque?: boolean }) {
  return (
    <div className={cn('flex h-full flex-col gap-1 rounded-lg border px-4 py-3', destaque && 'border-emerald-600/30 bg-emerald-600/5')}>
      <span className='text-xs text-muted-foreground'>{rotulo}</span>
      <span className={cn('text-2xl font-semibold whitespace-nowrap tabular-nums', destaque && 'text-emerald-700 dark:text-emerald-400')}>{valor}</span>
      <span className='text-xs text-muted-foreground'>{detalhe}</span>
    </div>
  )
}

export function SecaoAtualizacao() {
  const qc = useQueryClient()
  const { data, isError, isLoading } = useAtualizacao()
  const d = data // com a ponte fora do ar, o react-query guarda a última resposta
  const atualizar = (e?: EstadoAtualizacao) => { if (e) qc.setQueryData(['atualizacao'], e); qc.invalidateQueries({ queryKey: ['atualizacao'] }) }
  const procurar = useMutation({
    mutationFn: procurarAtualizacao,
    onSuccess: (e) => { atualizar(e); if (e.erro) toast.error(e.erro); else toast.success(e.disponivel ? `Versão ${e.ultima} disponível` : 'Já está na última versão') },
    onError: (e: Error) => toast.error(e.message),
  })
  const instalar = useMutation({
    mutationFn: instalarAtualizacao,
    onSuccess: (e) => { atualizar(e); if (e.erro) toast.error(e.erro); else toast.success('Atualização pedida') },
    onError: (e: Error) => toast.error(e.message),
  })
  const sozinho = useMutation({
    mutationFn: (v: boolean) => salvarConfig({ atualizarSozinho: v }),
    onSuccess: () => { atualizar(); qc.invalidateQueries({ queryKey: ['estado'] }); toast.success('Salvo') },
  })
  if (isLoading && !d) return <Skeleton className='h-64 w-full' />
  if (!d) return <Alert variant='destructive'><CircleAlert aria-hidden='true' /><AlertDescription>A ponte não respondeu. Confira se o programa de etiquetas está aberto.</AlertDescription></Alert>

  const passo = d.andamento?.passo || ''
  const ativo = ATIVOS.includes(passo) || !!d.pedido
  const reiniciando = isError && passo === 'instalando' // a ponte sai do ar no meio da instalação
  const pronto = passo === 'pronto' && d.andamento?.versao === d.instalada
  const falhou = passo === 'erro' && d.andamento?.erro
  return (
    <div className='flex flex-col gap-6'>
      <Card className='gap-0 py-0'>
        <CardHeader className='border-b py-4'>
          <CardTitle className='text-base'>Versão do programa</CardTitle>
          <CardDescription>A versão nova é baixada do GitHub do projeto e conferida pela soma publicada antes de instalar.</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-4 py-5'>
          <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
            <Numero rotulo='Instalada neste computador' valor={d.instalada || '—'} detalhe={d.sistema === 'windows' ? 'Windows' : 'macOS'} />
            <Numero rotulo={d.disponivel ? 'Versão nova disponível' : 'Última publicada'} destaque={d.disponivel}
              valor={d.ultima || '—'}
              detalhe={d.procuradoEm ? `Procurado em ${dataHora(d.procuradoEm)}` : 'Ainda não procurado'} />
          </div>

          {reiniciando ? (
            <Alert><Loader2 className='animate-spin' aria-hidden='true' /><AlertDescription>Reiniciando a ponte com a versão nova. Leva cerca de 1 minuto.</AlertDescription></Alert>
          ) : ativo ? (
            <div className='flex flex-col gap-3'>
              <p className='text-sm' role='status'>{TEXTO_PASSO[passo] || TEXTO_PASSO.pedido}</p>
              <Etapas passo={passo || 'pedido'} />
            </div>
          ) : pronto ? (
            <Alert className='border-emerald-600/30 text-emerald-800 dark:text-emerald-300'><CheckCircle2 aria-hidden='true' /><AlertDescription>Atualizado para a versão {d.instalada}.</AlertDescription></Alert>
          ) : falhou ? (
            <Alert variant='destructive'><CircleAlert aria-hidden='true' /><AlertDescription>{d.andamento?.erro}</AlertDescription></Alert>
          ) : passo === 'adiado' ? (
            <Alert><Clock aria-hidden='true' /><AlertDescription>A impressão não parou por 3 horas; a versão nova fica para a próxima pausa.</AlertDescription></Alert>
          ) : d.erro ? (
            <Alert variant='destructive'><CircleAlert aria-hidden='true' /><AlertDescription>Não deu para procurar versão nova: {d.erro}</AlertDescription></Alert>
          ) : !d.disponivel && d.ultima ? (
            <p className='flex items-center gap-2 text-sm text-muted-foreground'><CheckCircle2 className='size-4 text-emerald-700 dark:text-emerald-400' aria-hidden='true' /> Este computador está na última versão.</p>
          ) : null}

          <div className='flex flex-wrap gap-2'>
            {d.disponivel && !ativo && !reiniciando && (
              <Button onClick={() => instalar.mutate()} disabled={instalar.isPending}>
                {instalar.isPending ? <Loader2 className='animate-spin' aria-hidden='true' /> : <Download aria-hidden='true' />}
                {falhou ? 'Tentar de novo' : `Atualizar para a ${d.ultima}`}
              </Button>
            )}
            <Button variant='outline' onClick={() => procurar.mutate()} disabled={procurar.isPending || ativo || reiniciando}>
              <RefreshCw className={cn(procurar.isPending && 'animate-spin')} aria-hidden='true' /> Procurar agora
            </Button>
          </div>
          {d.disponivel && !ativo && !reiniciando && (
            <p className='text-xs text-muted-foreground'>Instala quando a impressão estiver parada por 5 minutos. A configuração, o histórico e os dados da bancada ficam; se a versão nova não subir, a anterior volta sozinha.</p>
          )}
        </CardContent>
      </Card>

      {d.novidades.length > 0 && (
        <Card className='gap-0 py-0'>
          <CardHeader className='border-b py-4'>
            <CardTitle className='flex items-center gap-2 text-base'><Sparkles className='size-4 text-muted-foreground' aria-hidden='true' /> O que muda</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-4 py-5'>
            {d.novidades.map((n) => (
              <section key={n.versao} className='flex flex-col gap-2'>
                <h3 className='text-sm font-medium'>Versão {n.versao}</h3>
                <ul className='flex list-disc flex-col gap-1.5 ps-5 text-sm text-muted-foreground'>
                  {n.itens.map((t, i) => <li key={i}>{t}</li>)}
                </ul>
              </section>
            ))}
          </CardContent>
        </Card>
      )}

      <Card className='gap-0 py-0'>
        <div className='flex items-center justify-between gap-4 px-5 py-4'>
          <div className='min-w-0'>
            <Label htmlFor='atualizar-sozinho' className='text-sm font-medium'>Atualizar o programa sozinho</Label>
            <p className='mt-0.5 text-xs text-muted-foreground'>Procura versão nova todo dia às 8h e instala quando a impressora está parada</p>
          </div>
          <Switch id='atualizar-sozinho' checked={d.sozinho} disabled={sozinho.isPending} onCheckedChange={(v) => sozinho.mutate(v)} />
        </div>
      </Card>

      <Collapsible>
        <CollapsibleTrigger className='group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground'>
          <ChevronDown className='size-3.5 transition-transform group-data-[state=open]:rotate-180' aria-hidden='true' /> Detalhes técnicos
        </CollapsibleTrigger>
        <CollapsibleContent className='mt-2 flex flex-col gap-1 text-xs text-muted-foreground'>
          <span>Registro da atualização: logs/atualizar.log, na pasta do programa</span>
          {d.andamento?.em && <span>Último passo: {d.andamento.passo} em {dataHora(d.andamento.em)}</span>}
          {d.semPublicacao && <span>Ainda não há instalador publicado para este sistema na última versão.</span>}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
