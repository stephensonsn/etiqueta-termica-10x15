import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Clock, FileDown, FileSpreadsheet, LoaderCircle, Printer, RotateCcw, ScanLine, Search, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { diaIso, nomeProprio, nomesDiferentes, numero, plural } from '@/lib/formato'
import { api, ErroPonte, type EstadoSeparacao, type ItemSeparacao, useSeparacao, nomeImpressora, useFolha } from '@/lib/ponte'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Pagina } from '@/components/layout/pagina'
import { gruposDoDia, prazo } from './prazo'
import { IconeEmbalagem } from './IconeEmbalagem'

// Comprador e quem recebe são pessoas diferentes (primeiro ou último nome diferente): observação embaixo do
// nome, para não se perder na hora de achar a etiqueta (03/12/2026). Mercado Livre: a planilha traz o
// comprador e a etiqueta impressa traz quem recebe. TikTok: a planilha traz os dois.
function outraPessoa(i: ItemSeparacao) {
  const partes: string[] = []
  if (i.comprador && nomesDiferentes(i.buyer, i.comprador)) partes.push(`Comprador: ${nomeProprio(i.comprador)}${i.nick ? ` (${i.nick})` : ''}`)
  if (i.recebe && nomesDiferentes(i.buyer, i.recebe) && nomesDiferentes(i.comprador || '', i.recebe)) partes.push(`Recebe: ${nomeProprio(i.recebe)}`)
  return partes.join(' · ')
}

const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']

// Modalidade do Mercado Livre, lida da etiqueta impressa (mesmo texto do checklist A4)
const MODALIDADE: Record<'Flex' | 'Turbo', string> = {
  Flex: 'Flex: entrega feita pela própria loja (motoboy ou entregador parceiro), no mesmo dia ou no seguinte. Separar primeiro.',
  Turbo: 'Turbo: envio expresso, com o prazo mais curto (entrega em poucas horas). Separar antes de todos.',
}

function SeloPrazo({ item }: { item: ItemSeparacao }) {
  const p = prazo(item)
  const base = 'inline-flex rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap'
  const ate = item.ship_date ? `${item.ship_date.slice(8)}/${item.ship_date.slice(5, 7)}${item.ship_hour ? `, ${item.ship_hour}` : ''}` : ''
  const futuro = !!item.ship_date && item.ship_date > diaIso() && !item.ship_late
  if (item.enviado) return (
    <span className='inline-flex flex-col items-start gap-0.5'>
      <span className={cn(base, 'bg-muted text-muted-foreground')}>Já despachado</span>
      <span className='text-xs text-muted-foreground whitespace-nowrap'>planilha: {item.enviado_status || 'saiu'}</span>
    </span>
  )
  // 16/12/2026: atrasado só quando a loja diz. "Despachar hoje" numa planilha da véspera não é atraso: depois da
  // meia-noite o Mercado Livre passa o prazo para o dia seguinte ("hoje antes das 23:59").
  if (item.ship_late) return (
    <span className='inline-flex flex-col items-start gap-0.5'>
      <span className={cn(base, 'border-red-600/40 bg-red-600/10 text-red-700 dark:text-red-300')}>Atrasado</span>
      <span className='text-xs text-red-700 dark:text-red-300 whitespace-nowrap'>{item.ship_date && item.ship_date < diaIso() ? `prazo era ${item.ship_date.slice(8)}/${item.ship_date.slice(5, 7)}` : 'enviar hoje'}</span>
    </span>
  )
  if (item.ship_date && item.ship_date < diaIso()) return (
    <span className='inline-flex flex-col items-start gap-0.5'>
      <span className={cn(base, 'border-emerald-600/30 bg-emerald-600/10 text-emerald-800 dark:text-emerald-300')}>Hoje</span>
      <span className='text-xs text-muted-foreground whitespace-nowrap'>planilha de {item.ship_date.slice(8)}/{item.ship_date.slice(5, 7)}</span>
    </span>
  )
  if (p === 'hoje') return (
    <span className='inline-flex flex-col items-start gap-0.5'>
      <span className={cn(base, 'border-emerald-600/30 bg-emerald-600/10 text-emerald-800 dark:text-emerald-300')}>Hoje</span>
      {(futuro || item.ship_hour) && <span className='text-xs text-muted-foreground whitespace-nowrap'>{futuro ? `envio até ${ate}` : `até ${item.ship_hour}`}</span>}
    </span>
  )
  if (p === 'sem') return <span className={cn(base, 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300')}>Confira o prazo</span>
  const [a, m, d] = item.ship_date!.split('-')
  return <span className={cn(base, 'bg-muted text-muted-foreground')} title='Pode ir hoje se a etiqueta já imprime'>Envio até {SEMANA[new Date(+a, +m - 1, +d).getDay()]} {d}/{m}{item.ship_hour ? `, ${item.ship_hour}` : ''}</span>
}

const lerBase64 = (f: File) => new Promise<string>((ok, erro) => {
  const r = new FileReader()
  r.onload = () => ok(String(r.result).split(',')[1])
  r.onerror = () => erro(new Error(`Não abriu ${f.name}`))
  r.readAsDataURL(f)
})

export function Separacao() {
  const qc = useQueryClient()
  const { data, isLoading, isError, error } = useSeparacao()
  const itens = useMemo(() => data?.items ?? [], [data])
  const [selecao, setSelecao] = useState<Set<string>>(new Set())
  const [busca, setBusca] = useState('')
  const [canal, setCanal] = useState('todas')
  const [despacho, setDespacho] = useState<'dia' | 'outros' | 'todos'>('dia')
  const [codigo, setCodigo] = useState('')
  const [confirmarParcial, setConfirmarParcial] = useState(false)
  const [confirmarNovo, setConfirmarNovo] = useState(false)
  const [arrastando, setArrastando] = useState(false)
  const entrada = useRef<HTMLInputElement>(null)
  const vistos = useRef<Set<string>>(new Set())

  // Marca só os pacotes do dia (hoje, inclusive prazo vencido): ao abrir e também o que chegar com a tela aberta
  // (planilha nova, etiqueta que acabou de sair). O que a pessoa desmarcou continua desmarcado.
  useEffect(() => {
    if (!data) return
    const dia = gruposDoDia(data.items)
    const novos = data.items.filter((i) => !vistos.current.has(i.id))
    vistos.current = new Set(data.items.map((i) => i.id))
    setSelecao((s) => new Set([...[...s].filter((id) => vistos.current.has(id)), ...novos.filter((i) => dia.has(i.group)).map((i) => i.id)]))
  }, [data])

  const doDia = useMemo(() => gruposDoDia(itens), [itens])
  const visiveis = useMemo(() => {
    const q = busca.trim().toLowerCase()
    return itens.filter((i) =>
      (canal === 'todas' || i.channel === canal) &&
      (despacho === 'todos' || (despacho === 'dia') === doDia.has(i.group)) &&
      (!q || [i.title, i.sku, i.variation, i.buyer, i.comprador, i.nick, i.recebe, i.code, i.order, i.package, i.tracking].join(' ').toLowerCase().includes(q)))
  }, [itens, busca, canal, despacho, doDia])

  // o ícone da embalagem aparece uma vez por pacote, na primeira linha visível dele
  const primeiraDoPacote = useMemo(() => { const vistos = new Set<string>(), ids = new Set<string>(); for (const i of visiveis) if (!vistos.has(i.group)) { vistos.add(i.group); ids.add(i.id) } return ids }, [visiveis])
  const escolhidos = itens.filter((i) => selecao.has(i.id))
  const parciais = useMemo(() => {
    const todos = new Map<string, number>(), marc = new Map<string, number>()
    for (const i of itens) { todos.set(i.group, (todos.get(i.group) ?? 0) + 1); if (selecao.has(i.id)) marc.set(i.group, (marc.get(i.group) ?? 0) + 1) }
    return [...marc].filter(([g, n]) => n < (todos.get(g) ?? 0)).length
  }, [itens, selecao])

  const importar = useMutation({
    mutationFn: async (arquivos: File[]) => {
      if (arquivos.some((f) => !f.name.toLowerCase().endsWith('.xlsx'))) throw new ErroPonte('Use só planilhas .xlsx exportadas do Mercado Livre, do TikTok ou da Shopee.')
      const files = await Promise.all(arquivos.map(async (f) => ({ name: f.name, data: await lerBase64(f) })))
      return api<EstadoSeparacao & { added: number; duplicates: number }>('/api/separacao/import', { files })
    },
    onSuccess: (j) => {
      const antes = new Set(itens.map((i) => i.id))
      const dia = gruposDoDia(j.items)
      setSelecao((s) => { const n = new Set(s); for (const i of j.items) if (!antes.has(i.id) && dia.has(i.group)) n.add(i.id); return n })
      qc.setQueryData(['separacao'], j)
      setDespacho('dia')
      toast.success(`${plural(j.added, 'item novo', 'itens novos')}. ${plural(dia.size, 'pacote é', 'pacotes são')} para despachar hoje e já ${dia.size === 1 ? 'está marcado' : 'estão marcados'}.`)
    },
  })
  const localizar = useMutation({
    mutationFn: () => api<{ ids: string[] }>('/api/separacao/match', { code: codigo }),
    onSuccess: ({ ids }) => { setSelecao((s) => new Set([...s, ...ids])); setCodigo(''); toast.success(`Pacote localizado: ${plural(ids.length, 'item marcado', 'itens marcados')}.`) },
  })
  const novoLote = useMutation({
    mutationFn: () => api('/api/separacao/reset', {}),
    onSuccess: () => { setSelecao(new Set()); qc.setQueryData(['separacao'], { items: [], files: [], warnings: [] }); toast.success('Novo lote iniciado. Envie as planilhas do dia.') },
  })
  const canceladas = (data?.warnings ?? []).filter((w) => w.startsWith('CANCELADA'))
  const aguardando = (data?.warnings ?? []).filter((w) => w.includes('ainda não liberado'))
  const outrosAvisos = (data?.warnings ?? []).filter((w) => !w.startsWith('CANCELADA') && !w.includes('ainda não liberado'))
  const pdf = useMutation({
    mutationFn: async () => {
      const r = await fetch('/api/separacao/pdf', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ponte': '1' }, body: JSON.stringify({ ids: [...selecao], allow_partial: parciais > 0 }) })
      if (!r.ok) throw new ErroPonte((await r.json().catch(() => ({}))).erro || 'Não gerou o PDF.')
      const url = URL.createObjectURL(await r.blob())
      const a = Object.assign(document.createElement('a'), { href: url, download: r.headers.get('X-Filename') || 'Checklist-separacao.pdf' })
      a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000)
    },
    onSuccess: () => toast.success('PDF baixado. Imprima em A4, escala 100%.'),
  })

  const { data: folha } = useFolha()
  const [lados, setLados] = useState<'longo' | 'curto' | 'frente'>('longo') // toda abertura começa em frente e verso
  const [filaEscolhida, setFilaEscolhida] = useState('')
  const fila = filaEscolhida || folha?.escolhida || ''
  const impressao = useMutation({
    mutationFn: () => api<{ fila: string; situacao: 'impresso' | 'fila' }>('/api/folha/separacao', { fila, lados, ids: [...selecao], allow_partial: parciais > 0 }),
    onSuccess: (r) => (r.situacao === 'impresso'
      ? toast.success(`Checklist enviado para ${nomeImpressora(r.fila)}.`)
      : toast.warning(`Na fila da ${nomeImpressora(r.fila)}. Confira se ela está ligada e com papel.`)),
    onError: (e) => toast.error((e as Error).message),
  })
  const [acaoParcial, setAcaoParcial] = useState<'pdf' | 'imprimir'>('imprimir')
  const gerar = (acao: 'pdf' | 'imprimir') => {
    if (parciais) { setAcaoParcial(acao); setConfirmarParcial(true) } else if (acao === 'pdf') pdf.mutate()
    else impressao.mutate()
  }

  const alternar = (id: string, v: boolean) => setSelecao((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n })
  const pacote = (g: string) => setSelecao((s) => new Set([...s, ...itens.filter((i) => i.group === g).map((i) => i.id)]))
  const todosVisiveis = visiveis.length > 0 && visiveis.every((i) => selecao.has(i.id))

  return (
    <Pagina
      titulo='Separação do dia'
      descricao='Planilhas do Mercado Livre, do TikTok e da Shopee viram o checklist A4 com Separado e embalado e Despachado.'
      acoes={
        <>
          <Button variant='outline' onClick={() => setConfirmarNovo(true)} disabled={!itens.length || novoLote.isPending}><RotateCcw aria-hidden='true' /> Novo lote</Button>
          <Button variant='outline' onClick={() => gerar('pdf')} disabled={!escolhidos.length || pdf.isPending}>
            {pdf.isPending ? <LoaderCircle className='animate-spin' aria-hidden='true' /> : <FileDown aria-hidden='true' />} Baixar PDF
          </Button>
          {!!folha?.filas.length && (
            <Select value={fila} onValueChange={setFilaEscolhida}>
              <SelectTrigger className='w-56 sm:w-52' aria-label='Impressora do checklist'><SelectValue /></SelectTrigger>
              <SelectContent>{folha.filas.map((f) => <SelectItem key={f} value={f}>{nomeImpressora(f)}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {!!folha?.filas.length && (
            <Select value={lados} onValueChange={(v) => setLados(v as typeof lados)}>
              <SelectTrigger className='w-64' aria-label='Lados da folha'><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value='longo'>Frente e verso, lado maior</SelectItem>
                <SelectItem value='curto'>Frente e verso, lado menor</SelectItem>
                <SelectItem value='frente'>Só frente</SelectItem>
              </SelectContent>
            </Select>
          )}
          <Button onClick={() => gerar('imprimir')} disabled={!escolhidos.length || !fila || impressao.isPending}>
            {impressao.isPending ? <LoaderCircle className='animate-spin' aria-hidden='true' /> : <Printer aria-hidden='true' />} {impressao.isPending ? 'Imprimindo…' : 'Imprimir checklist'}
          </Button>
        </>
      }
    >
      {isError && (
        <Alert variant='destructive'>
          <TriangleAlert aria-hidden='true' />
          <AlertTitle>A separação não respondeu</AlertTitle>
          <AlertDescription>{(error as Error).message}</AlertDescription>
        </Alert>
      )}

      {/* 4 números do lote, mesma grade das outras telas */}
      <section className='grid grid-cols-2 gap-4 xl:grid-cols-4' aria-label='Resumo da seleção'>
        <Numero titulo='Pacotes do dia' valor={doDia.size} detalhe='para despachar hoje' />
        <Numero titulo='Pacotes marcados' valor={new Set(escolhidos.map((i) => i.group)).size} detalhe={parciais ? `${parciais} incompleto(s)` : 'vão para o PDF'} alerta={parciais > 0} />
        <Numero titulo='Itens marcados' valor={escolhidos.length} detalhe='linhas do checklist' />
        <Numero titulo='Unidades' valor={escolhidos.reduce((s, i) => s + i.quantity, 0)} detalhe='kit conta como 1' />
      </section>

      <section className='grid grid-cols-1 gap-4 lg:grid-cols-2'>
        <Card
          className={cn('h-full border-dashed transition-colors', arrastando && 'border-primary bg-primary/5')}
          onDragOver={(e) => { e.preventDefault(); setArrastando(true) }}
          onDragLeave={() => setArrastando(false)}
          onDrop={(e) => { e.preventDefault(); setArrastando(false); const f = [...e.dataTransfer.files]; if (f.length) importar.mutate(f) }}
        >
          <CardContent className='flex h-full flex-col items-start gap-3'>
            <div className='flex items-center gap-2 font-medium'><FileSpreadsheet className='size-4' aria-hidden='true' /> 1. Envie as planilhas do dia</div>
            <p className='text-sm text-muted-foreground'>Arraste aqui ou escolha os .xlsx de vendas do Mercado Livre e de pedidos do TikTok. A leitura é feita neste computador.</p>
            <input ref={entrada} type='file' accept='.xlsx' multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) importar.mutate(f) }} />
            <Button variant='outline' onClick={() => entrada.current?.click()} disabled={importar.isPending}>
              {importar.isPending ? <><LoaderCircle className='animate-spin' aria-hidden='true' /> Lendo as planilhas…</> : 'Escolher planilhas'}
            </Button>
            {data?.files.length ? (
              <ul className='w-full min-w-0 text-xs text-muted-foreground'>
                <li className='font-medium'>{plural(data.files.length, 'planilha importada', 'planilhas importadas')}</li>
                {data.files.map((f) => <li key={f} className='truncate' title={f}>{f}</li>)}
              </ul>
            ) : <p className='text-xs text-muted-foreground'>Nenhuma planilha importada.</p>}
          </CardContent>
        </Card>
        <Card className='h-full'>
          <CardContent className='flex h-full flex-col gap-3'>
            <div className='flex items-center gap-2 font-medium'><ScanLine className='size-4' aria-hidden='true' /> 2. Bipe a etiqueta <span className='text-sm font-normal text-muted-foreground'>(opcional)</span></div>
            <p className='text-sm text-muted-foreground'>Envio, rastreio ou número do pedido: o pacote inteiro entra na seleção.</p>
            <form className='flex gap-2' onSubmit={(e) => { e.preventDefault(); if (codigo.trim()) localizar.mutate() }}>
              <Label htmlFor='codigo' className='sr-only'>Código da etiqueta</Label>
              <Input id='codigo' className='min-w-0 flex-1' value={codigo} onChange={(e) => setCodigo(e.target.value)} placeholder='Envio, rastreio ou pedido' autoComplete='off' />
              <Button type='submit' variant='outline' disabled={!codigo.trim() || localizar.isPending}>Marcar pacote</Button>
            </form>
          </CardContent>
        </Card>
      </section>

      {!!canceladas.length && (
        <Alert className='border-2 border-red-600 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'>
          <TriangleAlert className='text-red-600' aria-hidden='true' />
          <AlertTitle className='font-semibold'>Não separe, não envie: {plural(canceladas.length, 'venda cancelada', 'vendas canceladas')}</AlertTitle>
          <AlertDescription className='text-red-700 dark:text-red-300'>
            <p>Se a etiqueta já foi impressa, retire o pacote do envio. O checklist em PDF sai com este aviso em vermelho.</p>
            <ul className='w-full divide-y divide-red-200'>
              {canceladas.map((w) => (
                <li key={w} className='flex items-start gap-2 py-1.5'>
                  <TriangleAlert className='mt-0.5 size-4 shrink-0 text-red-600' aria-hidden='true' />
                  <span>{w.replace(/^CANCELADA[^:]*:\s*/, '').replace(/\s*Se a etiqueta já foi impressa.*$/, '')}</span>
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {!!aguardando.length && (
        <Alert>
          <Clock aria-hidden='true' />
          <AlertTitle>Esperando a etiqueta: {plural(aguardando.length, 'pedido', 'pedidos')}</AlertTitle>
          <AlertDescription>
            <p>O Mercado Livre ainda não liberou a etiqueta. Quando ela for impressa, o pedido entra sozinho na separação, com o produto.</p>
            <ul className='list-disc ps-4'>{aguardando.map((w) => <li key={w}>{w.replace(/^[^:]+: pedido (\d+) ainda não liberado: /, 'Pedido $1: ').replace(/\. Entra sozinho.*$/, '')}</li>)}</ul>
          </AlertDescription>
        </Alert>
      )}

      {!!outrosAvisos.length && (
        <Alert className='border-amber-500/40 bg-amber-500/5'>
          <TriangleAlert className='text-amber-600' aria-hidden='true' />
          <AlertTitle>Confira antes de separar</AlertTitle>
          <AlertDescription><ul className='list-disc ps-4'>{outrosAvisos.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription>
        </Alert>
      )}

      <div className='flex flex-wrap items-end gap-3'>
        <div className='relative w-full sm:w-72'>
          <Search className='absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' aria-hidden='true' />
          <Input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder='Produto, SKU, cliente ou código' className='ps-8' aria-label='Buscar nos pedidos' />
        </div>
        <Select value={canal} onValueChange={setCanal}>
          <SelectTrigger className='w-52' aria-label='Plataforma'><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value='todas'>Todas as plataformas</SelectItem>
            <SelectItem value='Mercado Livre'>Mercado Livre</SelectItem>
            <SelectItem value='TikTok Shop'>TikTok Shop</SelectItem>
            <SelectItem value='Shopee'>Shopee</SelectItem>
          </SelectContent>
        </Select>
        <Select value={despacho} onValueChange={(v) => setDespacho(v as typeof despacho)}>
          <SelectTrigger className='w-64' aria-label='Despacho'><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value='dia'>Despacho: hoje</SelectItem>
            <SelectItem value='outros'>Despacho: outros dias</SelectItem>
            <SelectItem value='todos'>Despacho: todos</SelectItem>
          </SelectContent>
        </Select>
        <span className='ms-auto text-sm text-muted-foreground'>{numero(visiveis.length)} de {numero(itens.length)} itens</span>
      </div>

      <div className='overflow-x-auto rounded-xl border'>
        <Table>
          <TableHeader>
            <TableRow className='bg-muted/40 hover:bg-muted/40'>
              <TableHead className='w-10'>
                <Checkbox checked={todosVisiveis} aria-label='Marcar todos os itens visíveis'
                  onCheckedChange={(v) => setSelecao((s) => { const n = new Set(s); for (const i of visiveis) { if (v) n.add(i.id); else n.delete(i.id) } return n })} />
              </TableHead>
              <TableHead>Despacho</TableHead>
              <TableHead>Plataforma / etiqueta</TableHead>
              <TableHead>Destinatário</TableHead>
              <TableHead>Produto</TableHead>
              <TableHead className='text-end'>Qtd.</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: 3 }, (_, i) => <TableRow key={i}><TableCell colSpan={6}><Skeleton className='h-10 w-full' /></TableCell></TableRow>)
            ) : visiveis.length ? visiveis.map((i) => (
              <TableRow key={i.id} data-state={selecao.has(i.id) && 'selected'}>
                <TableCell><Checkbox checked={selecao.has(i.id)} onCheckedChange={(v) => alternar(i.id, !!v)} aria-label={`Marcar ${i.title}`} /></TableCell>
                <TableCell><SeloPrazo item={i} /></TableCell>
                <TableCell>
                  <div className='flex flex-wrap items-center gap-1'>
                    <Badge variant='outline' className='font-normal'>{i.channel}</Badge>
                    {data?.modalidades?.[i.code] && (
                      <Badge variant='default' className='font-medium' title={MODALIDADE[data.modalidades[i.code]]}>{data.modalidades[i.code]}</Badge>
                    )}

                  </div>
                  <div className='mt-1 flex items-center gap-2'>
                    <span className='text-lg leading-tight font-bold tabular-nums'>{i.final}</span>
                    {primeiraDoPacote.has(i.id) && <IconeEmbalagem emb={data?.embalagens?.[i.group]} />}
                  </div>
                  <div className='text-xs text-muted-foreground tabular-nums whitespace-nowrap'>{i.code || 'Sem envio/rastreio'}</div>
                  <Button variant='link' size='sm' className='h-auto p-0 text-xs' onClick={() => pacote(i.group)}>Marcar o pacote</Button>
                </TableCell>
                <TableCell className='max-w-48'>
                  <div className='truncate font-medium'>{nomeProprio(i.buyer) || 'Não informado'}</div>
                  {outraPessoa(i) && <div className='truncate text-xs text-muted-foreground' title={outraPessoa(i)}>{outraPessoa(i)}</div>}
                  <div className='text-xs text-muted-foreground tabular-nums'>{i.order ? `Pedido ${i.order}` : 'Pedido ainda não lido'}</div>
                </TableCell>
                <TableCell className='min-w-56 max-w-md'>
                  {i.avulsa ? (
                    <>
                      <div className='font-medium'>Confira o produto na etiqueta</div>
                      <div className='text-xs text-muted-foreground'>Etiqueta impressa hoje e o envio ainda não apareceu nas vendas lidas da loja. O produto entra sozinho na próxima leitura (até 10 min); até lá, confira na etiqueta.</div>
                      {i.variation && <div className='text-xs font-medium text-amber-700 dark:text-amber-300'>{i.variation}</div>}
                    </>
                  ) : (
                    <>
                      <div className='line-clamp-2'>{i.title}</div>
                      <div className='truncate text-xs text-muted-foreground'>{[i.variation, i.sku ? `SKU ${i.sku}` : ''].filter(Boolean).join(' · ')}</div>
                    </>
                  )}
                </TableCell>
                <TableCell className='text-end text-lg font-semibold tabular-nums'>{i.quantity}</TableCell>
              </TableRow>
            )) : (
              <TableRow>
                <TableCell colSpan={6} className='h-40 text-center text-sm text-muted-foreground'>
                  {itens.length ? 'Nada com esses filtros. Troque o filtro de despacho ou a busca.' : 'Envie as planilhas do dia para montar a lista de separação.'}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <ConfirmDialog open={confirmarParcial} onOpenChange={setConfirmarParcial} title='Pacote incompleto'
        desc={`${plural(parciais, 'pacote está marcado', 'pacotes estão marcados')} só em parte. O checklist sai com o aviso "PACOTE INCOMPLETO". Continuar mesmo assim?`}
        confirmText={acaoParcial === 'pdf' ? 'Gerar PDF' : 'Imprimir'} handleConfirm={() => { setConfirmarParcial(false); if (acaoParcial === 'pdf') pdf.mutate(); else impressao.mutate() }} />
      <ConfirmDialog open={confirmarNovo} onOpenChange={setConfirmarNovo} title='Começar um lote novo?' destructive
        desc='Os pedidos importados e a seleção saem desta tela. As planilhas originais não são alteradas.'
        confirmText='Começar novo lote' handleConfirm={() => { setConfirmarNovo(false); novoLote.mutate() }} />
    </Pagina>
  )
}

function Numero({ titulo, valor, detalhe, alerta }: { titulo: string; valor: number; detalhe: string; alerta?: boolean }) {
  return (
    <Card className='h-full gap-1 py-4'>
      <CardContent className='px-4'>
        <p className='text-sm text-muted-foreground'>{titulo}</p>
        <p className='text-2xl font-semibold tabular-nums whitespace-nowrap'>{numero(valor)}</p>
        <p className={cn('truncate text-xs', alerta ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground')}>{detalhe}</p>
      </CardContent>
    </Card>
  )
}
