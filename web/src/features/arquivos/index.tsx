// Arquivos fixos + regras Quando / Se / Então (07/12/2026). Arquivos guardados (cartinha da loja, folheto)
// saem na impressora de folha, nunca na térmica. Regras: horário e dias (Quando), canal e conta (Se),
// imprimir arquivo e/ou checklist (Então). Referências do Mobbin: Productboard (passos) e Employment Hero (cartão).
import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, Copy, ExternalLink, FileText, Filter, ListChecks, LoaderCircle, Pencil, Play, Plus, Printer, Trash2, TriangleAlert, Upload, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import { numero, plural } from '@/lib/formato'
import { api, ErroPonte, type ArquivoFixo, type EstadoArquivos, type Execucao, nomeImpressora, type Regra, type RegraNova, useArquivos, useFolha } from '@/lib/ponte'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Pagina } from '@/components/layout/pagina'
import { EditorRegra } from './editor-regra'
import { textoAcao, textoQuando, textoSe } from './resumo'

const SITUACAO: Record<string, string> = { impresso: 'impresso', enviando: 'enviando', nada: 'nada a imprimir', falhou: 'não saiu', pulado: 'pulado' }
const quando = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')
const lerBase64 = (f: File) => new Promise<string>((ok, erro) => {
  const r = new FileReader()
  r.onload = () => ok(String(r.result).split(',')[1])
  r.onerror = () => erro(new Error(`Não abriu ${f.name}`))
  r.readAsDataURL(f)
})
const msgErro = (e: Error) => toast.error(e instanceof ErroPonte ? e.message : 'A ponte não respondeu.')

export function Arquivos() {
  const qc = useQueryClient()
  const { data, isLoading, isError, error } = useArquivos()
  const { data: folha } = useFolha()
  const entrada = useRef<HTMLInputElement>(null)
  const [remover, setRemover] = useState<ArquivoFixo | null>(null)
  const [excluir, setExcluir] = useState<Regra | null>(null)
  const [editando, setEditando] = useState<{ regra: RegraNova | null } | null>(null)
  const atualizar = (e: EstadoArquivos) => qc.setQueryData(['arquivos'], e)
  const filas = folha?.filas || []

  const enviar = useMutation({
    mutationFn: async (f: File) => api<EstadoArquivos>('/api/arquivos/enviar', { nome: f.name, base64: await lerBase64(f) }),
    onSuccess: (e) => { atualizar(e); toast.success('Arquivo guardado.') }, onError: msgErro,
  })
  const apagar = useMutation({ mutationFn: (id: string) => api<EstadoArquivos>('/api/arquivos/remover', { id }), onSuccess: (e) => { atualizar(e); toast.success('Arquivo removido.') }, onError: msgErro })
  const salvar = useMutation({
    mutationFn: (r: RegraNova) => api<{ estado: EstadoArquivos }>('/api/arquivos/regra', r),
    onSuccess: (x) => { atualizar(x.estado); setEditando(null); toast.success('Regra salva.') }, onError: msgErro,
  })
  const acao = useMutation({
    mutationFn: ({ rota, id, ligada }: { rota: string; id: string; ligada?: boolean }) => api<EstadoArquivos>(`/api/arquivos/regra/${rota}`, { id, ligada }),
    onSuccess: atualizar, onError: msgErro,
  })
  const executar = useMutation({
    mutationFn: (id: string) => api<{ execucao: Execucao; estado: EstadoArquivos }>('/api/arquivos/regra/executar', { id }),
    onSuccess: (x) => { atualizar(x.estado); toast.success(resumoExecucao(x.execucao)) },
    onError: (e: Error) => { msgErro(e); qc.invalidateQueries({ queryKey: ['arquivos'] }) },
  })

  const regras = data?.regras || []
  const ligadas = regras.filter((r) => r.ligada)
  const prox = ligadas.map((r) => ({ r, t: r.proxima })).filter((x) => x.t).sort((a, b) => String(a.t).localeCompare(String(b.t)))[0]
  const ult = data?.historico[0] || regras.filter((r) => r.ultima).map((r) => ({ ...r.ultima!, nome: r.nome })).sort((a, b) => String(b.em).localeCompare(String(a.em)))[0]
  const falhou = regras.filter((r) => r.ultima?.situacao === 'falhou')

  return (
    <Pagina
      titulo='Arquivos'
      descricao='Arquivos guardados e regras que imprimem sozinhas na impressora de folha: Quando, Se, Então.'
      acoes={
        <div className='flex flex-wrap gap-2'>
          <input ref={entrada} type='file' accept='application/pdf,image/png,image/jpeg' className='hidden'
            onChange={(e) => { const f = e.target.files?.[0]; if (f) enviar.mutate(f); e.target.value = '' }} />
          <Button variant='outline' onClick={() => entrada.current?.click()} disabled={enviar.isPending}>
            {enviar.isPending ? <LoaderCircle className='animate-spin' aria-hidden='true' /> : <Upload aria-hidden='true' />} Enviar arquivo
          </Button>
          <Button onClick={() => setEditando({ regra: null })} disabled={!data}><Plus aria-hidden='true' /> Nova regra</Button>
        </div>
      }
    >
      {isError && (
        <Alert variant='destructive'><TriangleAlert aria-hidden='true' /><AlertTitle>A ponte não respondeu</AlertTitle><AlertDescription>{(error as Error).message}</AlertDescription></Alert>
      )}
      {falhou.map((r) => (
        <Alert key={r.id} variant='destructive'>
          <TriangleAlert aria-hidden='true' />
          <AlertTitle>A regra "{r.nome}" não imprimiu em {quando(r.ultima?.em)}</AlertTitle>
          <AlertDescription>{r.ultima?.erro} Confira a impressora e use Executar agora.</AlertDescription>
        </Alert>
      ))}

      {/* 4 números, mesma grade */}
      <div className='grid grid-cols-2 gap-4 xl:grid-cols-4'>
        <Resumo titulo='Regras ligadas' valor={isLoading ? '…' : `${ligadas.length} de ${regras.length}`} detalhe={regras.length ? 'rodam sozinhas no horário' : 'crie a primeira regra'} />
        <Resumo titulo='Próxima execução' valor={prox ? new Date(prox.t!).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—'} detalhe={prox ? `${quando(prox.t).split(',')[0]}, ${prox.r.nome}` : 'nenhuma agendada'} />
        <Resumo titulo='Última execução' valor={ult ? SITUACAO[ult.situacao] || ult.situacao : '—'} detalhe={ult ? `${quando(ult.em)}, ${ult.nome}` : 'ainda não rodou'} alerta={ult?.situacao === 'falhou'} />
        <Resumo titulo='Sairia agora' valor={numero(ligadas.reduce((s, r) => s + r.copiasAgora, 0))} detalhe='cópias, pelas etiquetas novas' />
      </div>

      {/* regras: cartões iguais, 3 linhas curtas (Quando / Se / Então) */}
      <section className='grid gap-3' aria-labelledby='titulo-regras'>
        <h2 id='titulo-regras' className='flex items-center gap-2 text-lg font-semibold'><Workflow className='size-5' aria-hidden='true' /> Regras</h2>
        <div className='grid grid-cols-1 gap-4 lg:grid-cols-2'>
          {isLoading && [0, 1].map((i) => <Skeleton key={i} className='h-56' />)}
          {regras.map((r) => (
            <CartaoRegra key={r.id} r={r} arquivos={data?.arquivos || []} rodando={executar.isPending && executar.variables === r.id}
              onLigar={(v) => acao.mutate({ rota: 'ligar', id: r.id, ligada: v })} onEditar={() => setEditando({ regra: r })}
              onExecutar={() => executar.mutate(r.id)} onDuplicar={() => acao.mutate({ rota: 'duplicar', id: r.id })} onExcluir={() => setExcluir(r)} />
          ))}
          {data && !regras.length && (
            <Card className='lg:col-span-2'><CardContent className='py-10 text-center text-sm text-muted-foreground'>Nenhuma regra. Use Nova regra para imprimir a cartinha no horário.</CardContent></Card>
          )}
        </div>
      </section>

      {/* biblioteca: grade única, cartões da mesma altura, botões quebram linha dentro do cartão */}
      <section className='grid gap-3' aria-labelledby='titulo-biblioteca'>
        <h2 id='titulo-biblioteca' className='flex items-center gap-2 text-lg font-semibold'><FileText className='size-5' aria-hidden='true' /> Biblioteca</h2>
        <div className='grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-4'>
          {isLoading && [0, 1, 2].map((i) => <Skeleton key={i} className='h-72' />)}
          {data?.arquivos.map((a) => (
            <CartaoArquivo key={a.id} a={a} filas={filas} filaPadrao={folha?.escolhida || ''} onRemover={() => setRemover(a)} onImpresso={atualizar} />
          ))}
          {data && !data.arquivos.length && (
            <Card><CardContent className='py-10 text-center text-sm text-muted-foreground'>Nenhum arquivo guardado. Envie a cartinha em PDF ou imagem.</CardContent></Card>
          )}
        </div>
      </section>

      {!!data?.historico.length && (
        <Card>
          <CardHeader>
            <CardTitle className='flex items-center gap-2'><ListChecks className='size-5' aria-hidden='true' /> Histórico</CardTitle>
            <CardDescription>Últimas execuções das regras. Detalhes com data e hora no log da ponte (logs/arquivos.log).</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader><TableRow><TableHead>Quando</TableHead><TableHead>Regra</TableHead><TableHead className='text-right'>Etiquetas</TableHead><TableHead>Resultado</TableHead></TableRow></TableHeader>
              <TableBody>
                {data.historico.map((h, i) => (
                  <TableRow key={i}>
                    <TableCell className='whitespace-nowrap tabular-nums'>{quando(h.em)}</TableCell>
                    <TableCell className='max-w-56 truncate'>{h.nome}<span className='text-muted-foreground'>{/manual/.test(h.chave) ? ', à mão' : ''}</span></TableCell>
                    <TableCell className='text-right tabular-nums'>{numero(h.qtd || 0)}</TableCell>
                    <TableCell><Situacao s={h.situacao} /> <span className='text-xs text-muted-foreground'>{h.erro || resumoAcoes(h)}</span></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <EditorRegra aberto={!!editando} inicial={editando?.regra || null} dados={data} filas={filas} salvando={salvar.isPending}
        onFechar={() => setEditando(null)} onSalvar={(r) => salvar.mutate(r)} />
      <ConfirmDialog open={!!remover} onOpenChange={(v) => !v && setRemover(null)} title='Remover arquivo' destructive
        desc={remover ? `${remover.nome} sai da biblioteca.` : ''} confirmText='Remover' handleConfirm={() => { if (remover) apagar.mutate(remover.id); setRemover(null) }} />
      <ConfirmDialog open={!!excluir} onOpenChange={(v) => !v && setExcluir(null)} title='Excluir regra' destructive
        desc={excluir ? `A regra "${excluir.nome}" para de imprimir e sai da lista. O histórico fica.` : ''} confirmText='Excluir'
        handleConfirm={() => { if (excluir) acao.mutate({ rota: 'excluir', id: excluir.id }); setExcluir(null) }} />
    </Pagina>
  )
}

const resumoAcoes = (e: Execucao) => (e.acoes || []).map((a) => (a.tipo === 'checklist' ? `checklist ${a.itens ? `(${a.itens} itens)` : SITUACAO[a.situacao]}` : a.copias ? plural(a.copias, 'cópia', 'cópias') : SITUACAO[a.situacao])).join(', ')
function resumoExecucao(e: Execucao) {
  if (e.situacao === 'nada') return 'Nenhuma etiqueta nova: nada impresso.'
  return `Enviado para a impressora: ${resumoAcoes(e)}.`
}

function Situacao({ s }: { s: string }) {
  const cor = s === 'impresso' ? 'border-emerald-600/40 text-emerald-700 dark:text-emerald-300' : s === 'falhou' ? 'border-destructive/50 text-destructive' : s === 'pulado' ? 'border-amber-600/40 text-amber-700 dark:text-amber-300' : ''
  return <Badge variant='outline' className={cor}>{SITUACAO[s] || s}</Badge>
}

function CartaoRegra({ r, arquivos, rodando, onLigar, onEditar, onExecutar, onDuplicar, onExcluir }: {
  r: Regra; arquivos: ArquivoFixo[]; rodando: boolean; onLigar: (v: boolean) => void; onEditar: () => void; onExecutar: () => void; onDuplicar: () => void; onExcluir: () => void
}) {
  return (
    <Card className={cn('h-full gap-4 py-4', !r.ligada && 'opacity-75')}>
      <CardContent className='grid h-full grid-rows-[auto_1fr_auto_auto] gap-4 px-4'>
        <div className='flex items-start justify-between gap-3'>
          <div className='min-w-0'>
            <p className='truncate font-semibold' title={r.nome}>{r.nome}</p>
            <p className='text-xs text-muted-foreground'>{r.ligada ? (r.proxima ? `Próxima: ${quando(r.proxima)}` : 'sem próxima execução') : 'Desligada'}</p>
          </div>
          <Switch checked={r.ligada} onCheckedChange={onLigar} aria-label={`Regra ${r.nome} ligada`} />
        </div>
        <ol className='grid content-start gap-2 text-sm'>
          <Linha icone={<CalendarClock aria-hidden='true' />} rotulo='Quando' texto={textoQuando(r)} />
          <Linha icone={<Filter aria-hidden='true' />} rotulo='Se' texto={textoSe(r)} />
          {r.entao.map((a, i) => <Linha key={i} icone={<Printer aria-hidden='true' />} rotulo={i ? 'e' : 'Então'} texto={textoAcao(a, arquivos)} />)}
        </ol>
        <p className='text-xs text-muted-foreground'>
          {r.ultima ? <>Última: {quando(r.ultima.em)}, <Situacao s={r.ultima.situacao} /></> : 'Ainda não rodou.'} Agora sairiam {plural(r.copiasAgora, 'cópia', 'cópias')} ({plural(r.previa, 'etiqueta nova', 'etiquetas novas')}).
        </p>
        <div className='grid grid-cols-2 gap-2 sm:grid-cols-4'>
          <Button variant='outline' onClick={onEditar}><Pencil aria-hidden='true' /> Editar</Button>
          <Button onClick={onExecutar} disabled={rodando}>{rodando ? <LoaderCircle className='animate-spin' aria-hidden='true' /> : <Play aria-hidden='true' />} Executar</Button>
          <Button variant='outline' onClick={onDuplicar}><Copy aria-hidden='true' /> Duplicar</Button>
          <Button variant='outline' onClick={onExcluir}><Trash2 aria-hidden='true' /> Excluir</Button>
        </div>
      </CardContent>
    </Card>
  )
}

function Linha({ icone, rotulo, texto }: { icone: React.ReactNode; rotulo: string; texto: string }) {
  return (
    <li className='grid grid-cols-[1.75rem_4rem_1fr] items-start gap-2 rounded-md border bg-muted/30 px-2 py-1.5'>
      <span className='flex size-6 items-center justify-center rounded bg-primary/10 text-primary [&_svg]:size-3.5'>{icone}</span>
      <span className='pt-0.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground'>{rotulo}</span>
      <span className='min-w-0 pt-0.5 break-words'>{texto}</span>
    </li>
  )
}

function CartaoArquivo({ a, filas, filaPadrao, onRemover, onImpresso }: {
  a: ArquivoFixo; filas: string[]; filaPadrao: string; onRemover: () => void; onImpresso: (e: EstadoArquivos) => void
}) {
  const [copias, setCopias] = useState(1)
  const [fila, setFila] = useState('')
  const destino = fila || filaPadrao
  const url = `/api/arquivos/ver?id=${a.id}`
  const imprimir = useMutation({
    mutationFn: () => api<{ copias: number; fila: string; estado: EstadoArquivos }>('/api/arquivos/imprimir', { id: a.id, copias, fila: destino, papel: 'A4', escala: 'ajustar' }),
    onSuccess: (r) => { onImpresso(r.estado); toast.success(`${plural(r.copias, 'cópia enviada', 'cópias enviadas')} para ${nomeImpressora(r.fila)}, A4 ajustado.`) },
    onError: msgErro,
  })
  return (
    <Card className='h-full gap-3 py-4'>
      <CardContent className='grid h-full grid-rows-[auto_1fr_auto] gap-3 px-4'>
        <div className='min-w-0'>
          <p className='truncate font-medium' title={a.nome}>{a.nome}</p>
          <p className='truncate text-xs text-muted-foreground'>{Math.max(1, Math.round(a.bytes / 1024))} KB, {a.usadoEm.length ? `na regra ${a.usadoEm.join(', ')}` : 'sem regra'}</p>
        </div>
        <a href={url} target='_blank' rel='noreferrer' className='relative flex h-48 items-center justify-center overflow-hidden rounded-md border bg-muted/40' aria-label={`Abrir ${a.nome}`}>
          {a.tipo.startsWith('image/')
            ? <img src={url} alt={a.nome} className='h-full object-contain' />
            : <object data={`${url}#toolbar=0&navpanes=0&view=Fit`} type='application/pdf' className='pointer-events-none h-full w-full' aria-hidden='true'>
                <span className='flex h-full flex-col items-center justify-center gap-1 text-sm text-muted-foreground'><FileText className='size-8' /> PDF</span>
              </object>}
          <span className='absolute right-2 bottom-2 flex items-center gap-1 rounded bg-background/90 px-1.5 py-0.5 text-xs'><ExternalLink className='size-3' aria-hidden='true' /> Abrir</span>
        </a>
        <div className='grid gap-2'>
          <div className='grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2'>
            <Input type='number' min={1} max={500} value={copias} onChange={(e) => setCopias(Math.max(1, Math.min(500, Number(e.target.value) || 1)))} aria-label='Quantidade de cópias' />
            <Select value={destino} onValueChange={setFila} disabled={!filas.length}>
              <SelectTrigger className='w-full' aria-label='Impressora'><SelectValue placeholder='Nenhuma impressora de folha' /></SelectTrigger>
              <SelectContent>{filas.map((f) => <SelectItem key={f} value={f}>{nomeImpressora(f)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className='grid grid-cols-2 gap-2'>
            <Button onClick={() => imprimir.mutate()} disabled={!destino || imprimir.isPending}>
              {imprimir.isPending ? <LoaderCircle className='animate-spin' aria-hidden='true' /> : <Printer aria-hidden='true' />} Imprimir
            </Button>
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
