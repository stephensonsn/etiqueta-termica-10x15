// Padrões de impressão (09/12/2026): selos e avisos (FRÁGIL, Este lado para cima, Manter seco, Não empilhar,
// Peças pequenas e emojis em 1 bit) para o rolo de 3 colunas do estoque ou a folha 10x15 de entrega.
// Layout das referências do Mobbin (Xero, Revolut Business, QuickBooks, VEED): formulário à esquerda, prévia ao
// vivo à direita em escala real; biblioteca em abas com busca (Notion, Givingli, Semrush).
// A prévia sai do mesmo comando TSPL que iria para a térmica (src/previaTspl.js). Imprimir pede confirmação.
import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Grid3x3, LoaderCircle, Pencil, Plus, Printer, Save, Search, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { api, ErroPonte } from '@/lib/ponte'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Pagina } from '@/components/layout/pagina'
import { EMOJIS, emojiEmBits } from './emoji'

type Item = { tipo: 'picto'; id: string } | { tipo: 'emoji'; id: string; nome?: string; l: number; a: number; b64: string }
type Rolo = 'estoque3' | 'folha10x15' | 'etiqueta10x15'
type Posicao = 'esquerda' | 'cima' | 'texto'
export type Padrao = {
  id: string; nome: string; fabrica?: boolean; squishy?: boolean; rolo: Rolo; itens: Item[]
  texto: string; tamanhoMm: number; negrito: boolean; posicao: Posicao
  texto2?: string; molduraIcone?: boolean; fundo?: Fundo; orientacao?: Orientacao; preencher?: boolean
}
type Fundo = 'branco' | 'borda' | 'preto'
type Orientacao = 'auto' | 'vertical' | 'horizontal'
type Lista = {
  padroes: Padrao[]; envio: { ligado: boolean }
  rolos: Record<Rolo, { nome: string; detalhe: string }>
  pictogramas: { id: string; nome: string; norma: string; busca: string }[]
}

const MAX_ITENS = 4
const POSICOES: { v: Posicao; nome: string; detalhe: string }[] = [
  { v: 'esquerda', nome: 'Ícone à esquerda', detalhe: 'Lado a lado' },
  { v: 'cima', nome: 'Ícone em cima', detalhe: 'Texto embaixo' },
  { v: 'texto', nome: 'Só texto', detalhe: 'Sem ícone' },
]
// 15/12/2026: Cuidado Frágil em preto e branco, em pé ou deitado, ocupando a etiqueta toda
const FUNDOS: { v: Fundo; nome: string; detalhe: string }[] = [
  { v: 'preto', nome: 'Fundo preto', detalhe: 'Letra e desenho em branco' },
  { v: 'borda', nome: 'Contorno', detalhe: 'Fundo branco com moldura' },
  { v: 'branco', nome: 'Fundo branco', detalhe: 'Só a letra e o desenho' },
]
const ORIENTACOES: { v: Orientacao; nome: string; detalhe: string }[] = [
  { v: 'vertical', nome: 'Vertical', detalhe: 'Em pé' },
  { v: 'horizontal', nome: 'Horizontal', detalhe: 'Deitado' },
  { v: 'auto', nome: 'Do papel', detalhe: 'Segue a etiqueta' },
]
const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const erro = (e: Error) => toast.error(e instanceof ErroPonte ? e.message : 'A ponte não respondeu.')
const novo = (): Padrao => ({ id: '', nome: 'Novo padrão', rolo: 'estoque3', itens: [{ tipo: 'picto', id: 'fragil' }], texto: 'FRÁGIL', tamanhoMm: 5, negrito: true, posicao: 'cima' })
const porFolha = (r: Rolo) => (r === 'folha10x15' ? 8 : r === 'etiqueta10x15' ? 1 : 3)
const ondeSai = (r: Rolo, n: number) => r === 'folha10x15' ? `${n} folha${n > 1 ? 's' : ''} 10x15 com 8 selos para recortar` : r === 'etiqueta10x15' ? `${n} etiqueta${n > 1 ? 's' : ''} 10x15 com 1 selo grande` : `${n} linha${n > 1 ? 's' : ''} de 3 no rolo do estoque`

// prévia ao vivo (PNG da ponte) com o tamanho real em mm
function usePrevia(p: Padrao | null) {
  const adiado = useDeferredValue(p)
  const [estado, setEstado] = useState<{ url: string; l: number; a: number; erro: string; carregando: boolean }>({ url: '', l: 0, a: 0, erro: '', carregando: false })
  useEffect(() => {
    if (!adiado) return
    let vivo = true
    const t = setTimeout(async () => {
      setEstado((s) => ({ ...s, carregando: true }))
      try {
        const r = await fetch('/api/padroes/previa', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ponte': '1' },
          body: JSON.stringify({ padrao: { ...adiado, nome: adiado.nome || 'rascunho' }, rolo: adiado.rolo, quantidade: porFolha(adiado.rolo) }),
        })
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || 'A ponte não gerou a prévia.')
        const url = URL.createObjectURL(await r.blob())
        if (!vivo) { URL.revokeObjectURL(url); return }
        setEstado((s) => {
          if (s.url) URL.revokeObjectURL(s.url)
          return { url, l: Number(r.headers.get('X-Largura-Mm')) || 0, a: Number(r.headers.get('X-Altura-Mm')) || 0, erro: '', carregando: false }
        })
      } catch (e) {
        if (vivo) setEstado((s) => ({ ...s, erro: e instanceof Error ? e.message : 'Sem prévia.', carregando: false }))
      }
    }, 250)
    return () => { vivo = false; clearTimeout(t) }
  }, [adiado])
  return estado
}

function Ladrilho({ ativo, rotulo, imagem, detalhe, aoClicar, desligado }: { ativo: boolean; rotulo: string; imagem: string; detalhe?: string; aoClicar: () => void; desligado?: boolean }) {
  return (
    <button
      type='button' aria-pressed={ativo} aria-label={rotulo} title={detalhe ? `${rotulo} · ${detalhe}` : rotulo} disabled={desligado} onClick={aoClicar}
      className={cn('flex h-28 min-w-0 flex-col items-center justify-center gap-2 rounded-lg border bg-background p-2 text-center transition-colors hover:border-foreground/40 disabled:cursor-not-allowed disabled:opacity-40',
        ativo && 'border-primary bg-primary/5 ring-2 ring-primary/30')}
    >
      <img src={imagem} alt='' className='h-12 w-12 object-contain mix-blend-multiply [image-rendering:pixelated] dark:mix-blend-normal dark:invert' />
      <span className='w-full truncate text-xs font-medium'>{rotulo}</span>
    </button>
  )
}

export function Padroes() {
  const qc = useQueryClient()
  const { data, isLoading, isError, error } = useQuery({ queryKey: ['padroes'], queryFn: () => api<Lista>('/api/padroes') })
  const [selId, setSelId] = useState<string>('')
  const [editado, setRascunho] = useState<Padrao | null>(null)
  const [busca, setBusca] = useState('')
  const [grade, setGrade] = useState(true)
  const [quantidade, setQuantidade] = useState(3)
  const [confirmar, setConfirmar] = useState(false)
  const [excluir, setExcluir] = useState<Padrao | null>(null)
  const [renomear, setRenomear] = useState<{ p: Padrao; nome: string } | null>(null)

  // sem edição em andamento, mostra o padrão escolhido (ou o primeiro da lista)
  const inicial = useMemo(() => (data ? data.padroes.find((x) => x.id === selId) || data.padroes[0] : undefined), [data, selId])
  const copiaInicial = useMemo(() => (inicial ? structuredClone(inicial) : null), [inicial])
  const rascunho: Padrao | null = editado ?? copiaInicial
  const escolhido = editado ? selId : inicial?.id || ''

  const salvo = data?.padroes.find((x) => x.id === rascunho?.id)
  const alterado = !!rascunho && (!salvo || JSON.stringify(salvo) !== JSON.stringify({ ...salvo, ...rascunho }))
  const previa = usePrevia(rascunho)
  const termo = semAcento(useDeferredValue(busca).trim())
  const pictos = useMemo(() => (data?.pictogramas || []).filter((p) => !termo || semAcento(`${p.nome} ${p.busca}`).includes(termo)), [data, termo])
  const emojis = useMemo(() => EMOJIS.filter((e) => !termo || semAcento(`${e.nome} ${e.busca}`).includes(termo)), [termo])

  const trocar = (p: Partial<Padrao>) => setRascunho((r) => { const base = r ?? copiaInicial; return base ? { ...base, ...p } : base })
  const abrir = (p: Padrao) => { setSelId(p.id); setRascunho(structuredClone(p)); setQuantidade(porFolha(p.rolo)) }
  const temItem = (tipo: string, id: string) => !!rascunho?.itens.some((i) => i.tipo === tipo && i.id === id)
  const alternarItem = (it: Item) => {
    if (!rascunho) return
    if (temItem(it.tipo, it.id)) trocar({ itens: rascunho.itens.filter((i) => !(i.tipo === it.tipo && i.id === it.id)) })
    else if (rascunho.itens.length < MAX_ITENS) trocar({ itens: [...rascunho.itens, it], posicao: rascunho.posicao === 'texto' ? 'cima' : rascunho.posicao })
  }

  const atualizarLista = () => qc.invalidateQueries({ queryKey: ['padroes'] })
  const salvar = useMutation({
    mutationFn: (p: Padrao) => api<Padrao>('/api/padroes/salvar', { padrao: p }),
    onSuccess: (p) => { atualizarLista(); setSelId(p.id); setRascunho(structuredClone(p)); toast.success(`Padrão "${p.nome}" salvo.`) }, onError: erro,
  })
  const duplicar = useMutation({
    mutationFn: (id: string) => api<Padrao>('/api/padroes/duplicar', { id }),
    onSuccess: (p) => { atualizarLista(); abrir(p); toast.success(`Cópia criada: ${p.nome}.`) }, onError: erro,
  })
  const apagar = useMutation({
    mutationFn: (id: string) => api('/api/padroes/excluir', { id }),
    onSuccess: () => { atualizarLista(); setExcluir(null); setRascunho(null); setSelId(''); toast.success('Padrão excluído.') }, onError: erro,
  })
  const envio = useMutation({
    mutationFn: (ligado: boolean) => api('/api/padroes/envio', { ligado }),
    onSuccess: (_, ligado) => { atualizarLista(); toast.success(ligado ? 'Selo ligado nas etiquetas de envio com squishy.' : 'Selo desligado nas etiquetas de envio.') }, onError: erro,
  })
  const imprimir = useMutation({
    mutationFn: (p: Padrao) => api<{ quantidade: number }>('/api/padroes/imprimir', { padrao: p, rolo: p.rolo, quantidade }),
    onSuccess: (r) => { setConfirmar(false); toast.success(`${r.quantidade} selo(s) enviado(s) para a impressora.`) }, onError: erro,
  })

  const acoes = (
    <Button onClick={() => { const p = novo(); setSelId(''); setRascunho(p); setQuantidade(3) }}>
      <Plus aria-hidden /> Novo padrão
    </Button>
  )

  if (isLoading) return <Pagina titulo='Padrões de impressão' acoes={acoes}><Skeleton className='h-96 w-full' /></Pagina>
  if (isError || !data) return <Pagina titulo='Padrões de impressão'><p className='text-sm text-destructive'>{error instanceof Error ? error.message : 'A ponte não respondeu.'}</p></Pagina>

  const r = rascunho
  const folhas = r ? Math.ceil(quantidade / porFolha(r.rolo)) : 0

  return (
    <Pagina titulo='Padrões de impressão' descricao='Selos e avisos para o rolo de 3 colunas do estoque ou a etiqueta 10x15 de entrega' acoes={acoes}>
      {/* padrões salvos: grade única, cartões do mesmo tamanho */}
      <section aria-label='Padrões salvos' className='grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4'>
        {data.padroes.map((p) => (
          <button key={p.id} type='button' onClick={() => abrir(p)} aria-pressed={escolhido === p.id}
            className={cn('flex h-28 min-w-0 flex-col justify-between rounded-xl border bg-card p-4 text-start shadow-xs transition-colors hover:border-foreground/40', escolhido === p.id && 'border-primary ring-2 ring-primary/30')}>
            <span className='flex min-w-0 flex-col'>
              <span className='truncate font-semibold'>{p.nome}</span>
              <span className='truncate text-xs text-muted-foreground'>{data.rolos[p.rolo]?.nome}</span>
            </span>
            <span className='flex min-h-5 min-w-0 items-center gap-2'>
              {p.fabrica && <Badge variant='secondary' className='shrink-0'>De fábrica</Badge>}
              {p.squishy && <Badge variant='outline' className='shrink-0'>Squishy</Badge>}
            </span>
          </button>
        ))}
      </section>

      {r && (
        <div className='grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,460px)]'>
          <div className='flex min-w-0 flex-col gap-5'>
            <Card>
              <CardHeader className='flex flex-row flex-wrap items-start justify-between gap-3'>
                <div className='min-w-0'>
                  <CardTitle className='flex flex-wrap items-center gap-2'>
                    <span className='truncate'>{r.id ? r.nome : 'Novo padrão'}</span>
                    {alterado && <Badge variant='outline'>Alterações não salvas</Badge>}
                  </CardTitle>
                  <CardDescription>Escolha o modelo, os ícones e o texto. A prévia mostra o papel em tamanho real.</CardDescription>
                </div>
                {r.id && (
                  <div className='grid w-full grid-cols-3 gap-2 sm:flex sm:w-auto'>
                    <Button variant='outline' size='sm' onClick={() => setRenomear({ p: r, nome: r.nome })}><Pencil aria-hidden /> Renomear</Button>
                    <Button variant='outline' size='sm' onClick={() => duplicar.mutate(r.id)} disabled={duplicar.isPending}><Copy aria-hidden /> Duplicar</Button>
                    <Button variant='outline' size='sm' onClick={() => setExcluir(r)} disabled={!!r.fabrica} title={r.fabrica ? 'O padrão de fábrica não pode ser excluído' : undefined}><Trash2 aria-hidden /> Excluir</Button>
                  </div>
                )}
              </CardHeader>
              <CardContent className='flex flex-col gap-6'>
                {!r.id && (
                  <div className='flex flex-col gap-1.5'>
                    <Label htmlFor='nome-padrao'>Nome do padrão</Label>
                    <Input id='nome-padrao' value={r.nome} maxLength={60} onChange={(e) => trocar({ nome: e.target.value })} />
                  </div>
                )}

                <fieldset className='flex flex-col gap-2'>
                  <legend className='mb-2 text-sm font-medium'>Modelo da etiqueta</legend>
                  <RadioGroup value={r.rolo} onValueChange={(v) => { trocar(v === 'etiqueta10x15' && r.tamanhoMm < 12 ? { rolo: v as Rolo, tamanhoMm: 18 } : { rolo: v as Rolo }); setQuantidade(porFolha(v as Rolo)) }} className='grid grid-cols-1 gap-3 sm:grid-cols-3'>
                    {(Object.keys(data.rolos) as Rolo[]).map((k) => (
                      <Label key={k} htmlFor={`rolo-${k}`} className={cn('flex h-full cursor-pointer items-center gap-3 rounded-lg border p-3', r.rolo === k && 'border-primary bg-primary/5')}>
                        <RadioGroupItem id={`rolo-${k}`} value={k} />
                        <span className='flex min-w-0 flex-col'><span className='font-medium'>{data.rolos[k].nome}</span><span className='text-xs font-normal text-muted-foreground'>{data.rolos[k].detalhe}</span></span>
                      </Label>
                    ))}
                  </RadioGroup>
                </fieldset>

                <section aria-labelledby='t-biblioteca' className='flex flex-col gap-3'>
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <h3 id='t-biblioteca' className='text-sm font-medium'>Biblioteca de selos</h3>
                    <span className='text-xs text-muted-foreground'>{r.itens.length} de {MAX_ITENS} na etiqueta</span>
                  </div>
                  <div className='relative'>
                    <Search aria-hidden className='pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' />
                    <Input aria-label='Buscar na biblioteca' placeholder='Buscar: frágil, seco, presente…' value={busca} onChange={(e) => setBusca(e.target.value)} className='ps-9' />
                  </div>
                  <Tabs defaultValue='pictos'>
                    <TabsList className='grid w-full grid-cols-2'>
                      <TabsTrigger value='pictos'>Pictogramas</TabsTrigger>
                      <TabsTrigger value='emojis'>Emojis em 1 bit</TabsTrigger>
                    </TabsList>
                    <TabsContent value='pictos'>
                      <div className='grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6'>
                        {pictos.map((p) => (
                          <Ladrilho key={p.id} ativo={temItem('picto', p.id)} rotulo={p.nome} detalhe={p.norma} imagem={`/api/selos/picto/${p.id}.png?h=96`}
                            desligado={!temItem('picto', p.id) && r.itens.length >= MAX_ITENS} aoClicar={() => alternarItem({ tipo: 'picto', id: p.id })} />
                        ))}
                      </div>
                      {!pictos.length && <p className='py-6 text-center text-sm text-muted-foreground'>Nenhum pictograma com “{busca}”.</p>}
                    </TabsContent>
                    <TabsContent value='emojis'>
                      <div className='grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6'>
                        {emojis.map((e) => {
                          const b = emojiEmBits(e.id)
                          if (!b) return null
                          return (
                            <Ladrilho key={e.id} ativo={temItem('emoji', e.id)} rotulo={e.nome} imagem={b.imagem}
                              desligado={!temItem('emoji', e.id) && r.itens.length >= MAX_ITENS}
                              aoClicar={() => alternarItem({ tipo: 'emoji', id: e.id, nome: e.nome, l: b.l, a: b.a, b64: b.b64 })} />
                          )
                        })}
                      </div>
                      {!emojis.length && <p className='py-6 text-center text-sm text-muted-foreground'>Nenhum emoji com “{busca}”.</p>}
                      <p className='mt-3 text-xs text-muted-foreground'>Cada emoji sai em preto e branco, do jeito que a térmica imprime.</p>
                    </TabsContent>
                  </Tabs>
                </section>

                <section aria-labelledby='t-texto' className='flex flex-col gap-4'>
                  <h3 id='t-texto' className='text-sm font-medium'>Texto</h3>
                  <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='texto'>Texto da etiqueta</Label>
                      <Input id='texto' value={r.texto} maxLength={30} onChange={(e) => trocar({ texto: e.target.value })} />
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='texto2'>Segunda linha (opcional)</Label>
                      <Input id='texto2' value={r.texto2 ?? ''} maxLength={30} onChange={(e) => trocar({ texto2: e.target.value })} />
                    </div>
                  </div>
                  <div className='grid grid-cols-2 gap-4 sm:grid-cols-4'>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='tamanho'>Altura da letra (mm)</Label>
                      <Input id='tamanho' type='number' inputMode='decimal' min={2} max={20} step={0.5} value={r.tamanhoMm} disabled={!!r.preencher}
                        onChange={(e) => trocar({ tamanhoMm: Math.max(2, Math.min(20, Number(e.target.value) || 2)) })} />
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='preencher'>Preencher a etiqueta</Label>
                      <div className='flex h-9 items-center'><Switch id='preencher' checked={!!r.preencher} onCheckedChange={(v) => trocar({ preencher: v })} /></div>
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='moldura'>Quadro no ícone</Label>
                      <div className='flex h-9 items-center'><Switch id='moldura' checked={!!r.molduraIcone} onCheckedChange={(v) => trocar({ molduraIcone: v })} /></div>
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      <Label htmlFor='negrito'>Negrito</Label>
                      <div className='flex h-9 items-center'><Switch id='negrito' checked={r.negrito} onCheckedChange={(v) => trocar({ negrito: v })} /></div>
                    </div>
                  </div>
                  <RadioGroup value={r.posicao} onValueChange={(v) => trocar({ posicao: v as Posicao })} aria-label='Posição do ícone' className='grid grid-cols-1 gap-3 sm:grid-cols-3'>
                    {POSICOES.map((o) => (
                      <Label key={o.v} htmlFor={`pos-${o.v}`} className={cn('flex h-full cursor-pointer items-center gap-3 rounded-lg border p-3', r.posicao === o.v && 'border-primary bg-primary/5')}>
                        <RadioGroupItem id={`pos-${o.v}`} value={o.v} />
                        <span className='flex flex-col'><span className='font-medium'>{o.nome}</span><span className='text-xs font-normal text-muted-foreground'>{o.detalhe}</span></span>
                      </Label>
                    ))}
                  </RadioGroup>
                </section>

                <section aria-labelledby='t-papel' className='flex flex-col gap-4'>
                  <h3 id='t-papel' className='text-sm font-medium'>Cor e direção</h3>
                  <RadioGroup value={r.fundo ?? 'branco'} onValueChange={(v) => trocar({ fundo: v as Fundo })} aria-label='Fundo' className='grid grid-cols-1 gap-3 sm:grid-cols-3'>
                    {FUNDOS.map((o) => (
                      <Label key={o.v} htmlFor={`fundo-${o.v}`} className={cn('flex h-full cursor-pointer items-center gap-3 rounded-lg border p-3', (r.fundo ?? 'branco') === o.v && 'border-primary bg-primary/5')}>
                        <RadioGroupItem id={`fundo-${o.v}`} value={o.v} />
                        <span className='flex flex-col'><span className='font-medium'>{o.nome}</span><span className='text-xs font-normal text-muted-foreground'>{o.detalhe}</span></span>
                      </Label>
                    ))}
                  </RadioGroup>
                  <RadioGroup value={r.orientacao ?? 'auto'} onValueChange={(v) => trocar({ orientacao: v as Orientacao })} aria-label='Direção' className='grid grid-cols-1 gap-3 sm:grid-cols-3'>
                    {ORIENTACOES.map((o) => (
                      <Label key={o.v} htmlFor={`ori-${o.v}`} className={cn('flex h-full cursor-pointer items-center gap-3 rounded-lg border p-3', (r.orientacao ?? 'auto') === o.v && 'border-primary bg-primary/5')}>
                        <RadioGroupItem id={`ori-${o.v}`} value={o.v} />
                        <span className='flex flex-col'><span className='font-medium'>{o.nome}</span><span className='text-xs font-normal text-muted-foreground'>{o.detalhe}</span></span>
                      </Label>
                    ))}
                  </RadioGroup>
                </section>

                <div className='flex items-start justify-between gap-4 rounded-lg border p-4'>
                  <div className='min-w-0'>
                    <Label htmlFor='squishy' className='font-medium'>Usar para squishy</Label>
                    <p className='text-xs text-muted-foreground'>Vem ligado no Estoque para produtos squishy e é o selo do envio. Só um padrão por vez.</p>
                  </div>
                  <Switch id='squishy' checked={!!r.squishy} onCheckedChange={(v) => trocar({ squishy: v })} />
                </div>

                <div className='flex flex-wrap justify-end gap-2'>
                  {salvo && alterado && <Button variant='outline' onClick={() => setRascunho(structuredClone(salvo))}>Desfazer</Button>}
                  <Button onClick={() => salvar.mutate(r)} disabled={salvar.isPending || (!!r.id && !alterado)}>
                    {salvar.isPending ? <LoaderCircle className='animate-spin' aria-hidden /> : <Save aria-hidden />} {r.id ? 'Salvar padrão' : 'Criar padrão'}
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className='flex flex-row items-start justify-between gap-4'>
                <div className='min-w-0'>
                  <CardTitle>Selo na etiqueta de envio</CardTitle>
                  <CardDescription>
                    Nos pedidos com squishy (Mercado Livre e TikTok), carimba o padrão de squishy num espaço livre da etiqueta 10x15.
                    Sem espaço livre, a etiqueta sai sem o selo, nunca por cima de outra informação.
                  </CardDescription>
                </div>
                <Switch aria-label='Selo na etiqueta de envio' checked={data.envio.ligado} disabled={envio.isPending} onCheckedChange={(v) => envio.mutate(v)} />
              </CardHeader>
            </Card>
          </div>

          {/* prévia ao vivo: escala real do papel, grade de 1 e 5 mm ligável */}
          <Card className='min-w-0 xl:sticky xl:top-20'>
            <CardHeader className='flex flex-row items-start justify-between gap-3'>
              <div className='min-w-0'>
                <CardTitle>Prévia</CardTitle>
                <CardDescription>Tamanho real {previa.l ? `(${previa.l.toLocaleString('pt-BR')} x ${previa.a.toLocaleString('pt-BR')} mm)` : ''}</CardDescription>
              </div>
              <div className='flex items-center gap-2'>
                <Grid3x3 aria-hidden className='size-4 text-muted-foreground' />
                <Label htmlFor='grade' className='text-sm'>Grade</Label>
                <Switch id='grade' checked={grade} onCheckedChange={setGrade} />
              </div>
            </CardHeader>
            <CardContent className='flex flex-col gap-4'>
              <div className='flex max-h-[70vh] justify-center overflow-auto rounded-lg bg-slate-300 p-3 dark:bg-slate-700'>
                {previa.url ? (
                  <div className='relative shrink-0' style={{ width: `${previa.l}mm`, maxWidth: '100%' }}>
                    <img src={previa.url} alt='Prévia do selo no papel' className={cn('block h-auto w-full [image-rendering:pixelated]', previa.carregando && 'opacity-60')} />
                    {grade && (
                      <div aria-hidden className='pointer-events-none absolute inset-0'
                        style={{
                          backgroundImage: 'linear-gradient(to right, rgb(37 99 235 / .35) 1px, transparent 1px), linear-gradient(to bottom, rgb(37 99 235 / .35) 1px, transparent 1px), linear-gradient(to right, rgb(37 99 235 / .12) 1px, transparent 1px), linear-gradient(to bottom, rgb(37 99 235 / .12) 1px, transparent 1px)',
                          backgroundSize: `${100 / ((previa.l || 1) / 5)}% ${100 / ((previa.a || 1) / 5)}%, ${100 / ((previa.l || 1) / 5)}% ${100 / ((previa.a || 1) / 5)}%, ${100 / (previa.l || 1)}% ${100 / (previa.a || 1)}%, ${100 / (previa.l || 1)}% ${100 / (previa.a || 1)}%`,
                        }} />
                    )}
                  </div>
                ) : <Skeleton className='h-40 w-full' />}
              </div>
              {previa.erro && <p role='alert' className='text-sm text-destructive'>{previa.erro}</p>}
              <div className='grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3'>
                <div className='flex flex-col gap-1.5'>
                  <Label htmlFor='quantidade'>Quantidade de selos</Label>
                  <Input id='quantidade' type='number' min={1} max={999} value={quantidade} onChange={(e) => setQuantidade(Math.max(1, Math.min(999, Math.floor(Number(e.target.value) || 1))))} />
                </div>
                <Button onClick={() => setConfirmar(true)} disabled={!!previa.erro}><Printer aria-hidden /> Imprimir</Button>
              </div>
              <p className='text-xs text-muted-foreground'>
                {ondeSai(r.rolo, folhas)}
              </p>
            </CardContent>
          </Card>
        </div>
      )}

      <ConfirmDialog
        open={confirmar} onOpenChange={setConfirmar} title='Imprimir na térmica?'
        desc={r ? `${quantidade} selo${quantidade > 1 ? 's' : ''} "${r.nome}" em ${ondeSai(r.rolo, folhas)}. Confira se o papel certo está na impressora.` : ''}
        cancelBtnText='Cancelar' confirmText='Imprimir' isLoading={imprimir.isPending} handleConfirm={() => r && imprimir.mutate(r)}
      />
      <ConfirmDialog
        open={!!excluir} onOpenChange={(v) => { if (!v) setExcluir(null) }} title='Excluir padrão?' destructive
        desc={excluir ? `"${excluir.nome}" sai da lista. Essa ação não tem volta.` : ''}
        cancelBtnText='Cancelar' confirmText='Excluir' isLoading={apagar.isPending} handleConfirm={() => excluir && apagar.mutate(excluir.id)}
      />
      <Dialog open={!!renomear} onOpenChange={(v) => { if (!v) setRenomear(null) }}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>Renomear padrão</DialogTitle>
            <DialogDescription>O nome aparece na lista de padrões salvos.</DialogDescription>
          </DialogHeader>
          <form className='flex flex-col gap-4' onSubmit={(e) => {
            e.preventDefault()
            if (!renomear || !renomear.nome.trim() || !salvo) return
            salvar.mutate({ ...salvo, nome: renomear.nome.trim() }, { onSuccess: () => setRenomear(null) })
          }}>
            <div className='flex flex-col gap-1.5'>
              <Label htmlFor='novo-nome'>Nome</Label>
              <Input id='novo-nome' autoFocus maxLength={60} value={renomear?.nome || ''} onChange={(e) => setRenomear((x) => (x ? { ...x, nome: e.target.value } : x))} />
            </div>
            <DialogFooter>
              <Button type='button' variant='outline' onClick={() => setRenomear(null)}>Cancelar</Button>
              <Button type='submit' disabled={!renomear?.nome.trim() || salvar.isPending}>Salvar nome</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Pagina>
  )
}
