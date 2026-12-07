// Editor de regra em 3 passos numerados, Quando / Se / Então (07/12/2026; referência: Productboard no Mobbin).
import { useEffect, useState, type ReactNode } from 'react'
import { ClipboardList, FileText, LoaderCircle, Plus, X } from 'lucide-react'
import type { Acao, ArquivoFixo, Canal, EstadoArquivos, Papel, RegraNova } from '@/lib/ponte'
import { nomeImpressora } from '@/lib/ponte'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { CANAL, DIAS, frase } from './resumo'

export const regraVazia = (arquivos: ArquivoFixo[]): RegraNova => ({
  nome: '', ligada: true, quando: { horarios: ['07:00'], dias: [1, 2, 3, 4, 5] }, se: { canais: [], contas: [], lojasFora: [] },
  entao: arquivos.length ? [acaoArquivo(arquivos[0].id)] : [],
})
const acaoArquivo = (arquivo: string): Acao => ({ tipo: 'arquivo', arquivo, copias: { modo: 'por_etiqueta', n: 1 }, fila: '', qualidade: 'rascunho', papel: 'A4', escala: 'ajustar' })
const acaoChecklist = (): Acao => ({ tipo: 'checklist', fila: '', copias: 1, escopo: 'hoje' })

export function EditorRegra({ aberto, inicial, dados, filas, salvando, onFechar, onSalvar }: {
  aberto: boolean; inicial: RegraNova | null; dados: EstadoArquivos | undefined; filas: string[]; salvando: boolean
  onFechar: () => void; onSalvar: (r: RegraNova) => void
}) {
  const arquivos = dados?.arquivos || []
  const [r, setR] = useState<RegraNova>(() => inicial || regraVazia(arquivos))
  useEffect(() => { if (aberto) setR(inicial ? structuredClone(inicial) : regraVazia(arquivos)) }, [aberto, inicial]) // eslint-disable-line react-hooks/exhaustive-deps
  const muda = (f: (x: RegraNova) => void) => setR((x) => { const c = structuredClone(x); f(c); return c })
  const alterna = <T,>(xs: T[], v: T) => (xs.includes(v) ? xs.filter((y) => y !== v) : [...xs, v])
  const [novaLoja, setNovaLoja] = useState('')
  const fora = r.se.lojasFora || []
  const addLoja = () => { const t = novaLoja.trim(); if (t) muda((x) => { x.se.lojasFora = [...new Set([...(x.se.lojasFora || []), t])] }); setNovaLoja('') }
  const opcoesFora = [...new Set([...(dados?.opcoes.remetentes || []), ...fora])]
  const valido = !!r.nome.trim() && r.quando.horarios.length > 0 && r.quando.dias.length > 0 && r.entao.length > 0

  return (
    <Sheet open={aberto} onOpenChange={(v) => !v && onFechar()}>
      <SheetContent className='flex w-full flex-col gap-0 p-0 sm:max-w-xl'>
        <SheetHeader className='border-b'>
          <SheetTitle>{r.id ? 'Editar regra' : 'Nova regra'}</SheetTitle>
          <SheetDescription>Quando chegar o horário, se houver etiquetas do canal escolhido, faz as ações.</SheetDescription>
        </SheetHeader>

        <div className='grid flex-1 content-start gap-6 overflow-y-auto p-4'>
          <div className='grid grid-cols-[1fr_auto] items-end gap-4'>
            <div className='grid gap-1.5'>
              <Label htmlFor='regra-nome'>Nome</Label>
              <Input id='regra-nome' value={r.nome} maxLength={60} placeholder='Ex.: Cartinha Trend Toy' onChange={(e) => muda((x) => { x.nome = e.target.value })} />
            </div>
            <div className='flex h-9 items-center gap-2'>
              <Switch id='regra-ligada' checked={r.ligada} onCheckedChange={(v) => muda((x) => { x.ligada = v })} />
              <Label htmlFor='regra-ligada'>Ligada</Label>
            </div>
          </div>

          <Passo n={1} titulo='Quando' desc='Horários e dias da semana. Computador desligado no horário: roda ao ligar, até 5 h depois.'>
            <div className='grid gap-2'>
              <Label>Horários</Label>
              <div className='flex flex-wrap gap-2'>
                {r.quando.horarios.map((h, i) => (
                  <div key={i} className='flex items-center gap-1'>
                    <Input type='time' className='w-28' value={h} aria-label={`Horário ${i + 1}`}
                      onChange={(e) => muda((x) => { x.quando.horarios[i] = e.target.value })} />
                    {r.quando.horarios.length > 1 && (
                      <Button variant='ghost' size='icon' aria-label={`Tirar ${h}`} onClick={() => muda((x) => { x.quando.horarios.splice(i, 1) })}><X aria-hidden='true' /></Button>
                    )}
                  </div>
                ))}
                <Button variant='outline' onClick={() => muda((x) => { x.quando.horarios.push('14:00') })}><Plus aria-hidden='true' /> Horário</Button>
              </div>
            </div>
            <div className='grid gap-2'>
              <div className='flex items-center justify-between gap-2'>
                <Label>Dias</Label>
                <div className='flex gap-1'>
                  <Button variant='ghost' size='sm' onClick={() => muda((x) => { x.quando.dias = [0, 1, 2, 3, 4, 5, 6] })}>Todos</Button>
                  <Button variant='ghost' size='sm' onClick={() => muda((x) => { x.quando.dias = [1, 2, 3, 4, 5] })}>Seg a sex</Button>
                </div>
              </div>
              <div className='grid grid-cols-7 gap-1.5'>
                {DIAS.map((d, i) => (
                  <Chip key={d} ativo={r.quando.dias.includes(i)} onClick={() => muda((x) => { x.quando.dias = alterna(x.quando.dias, i) })}>{d}</Chip>
                ))}
              </div>
            </div>
          </Passo>

          <Passo n={2} titulo='Se' desc='Quais etiquetas contam. Nada marcado vale qualquer uma.'>
            <div className='grid gap-2'>
              <Label>Canal</Label>
              <div className='grid grid-cols-2 gap-1.5'>
                {(['ml', 'tiktok'] as Canal[]).map((c) => (
                  <Chip key={c} ativo={r.se.canais.includes(c)} onClick={() => muda((x) => { x.se.canais = alterna(x.se.canais, c) })}>{CANAL[c]}</Chip>
                ))}
              </div>
            </div>
            <div className='grid gap-2'>
              <Label>Conta do Mercado Livre</Label>
              {dados?.opcoes.contas.length
                ? <div className='grid grid-cols-2 gap-1.5 sm:grid-cols-3'>
                    {dados.opcoes.contas.map((c) => (
                      <Chip key={c} ativo={r.se.contas.includes(c)} onClick={() => muda((x) => { x.se.contas = alterna(x.se.contas, c) })}>{c}</Chip>
                    ))}
                  </div>
                : <p className='text-sm text-muted-foreground'>Nenhuma conta conectada. A conta vendedora só é conhecida nas etiquetas da impressão automática do Mercado Livre (Configurações); as baixadas do site contam em qualquer conta.</p>}
            </div>
            <div className='grid gap-2'>
              <Label htmlFor='loja-fora'>Lojas que não levam esta cartinha</Label>
              <p className='text-sm text-muted-foreground'>Etiquetas de outras lojas impressas aqui não contam. Vale parte do nome do remetente da etiqueta, sem acento.</p>
              {opcoesFora.length > 0 && (
                <div className='grid grid-cols-2 gap-1.5 sm:grid-cols-3'>
                  {opcoesFora.map((c) => (
                    <Chip key={c} ativo={fora.includes(c)} onClick={() => muda((x) => { x.se.lojasFora = alterna(x.se.lojasFora || [], c) })}>{c}</Chip>
                  ))}
                </div>
              )}
              <div className='flex gap-2'>
                <Input id='loja-fora' value={novaLoja} placeholder='Ex.: Rabisque' onChange={(e) => setNovaLoja(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addLoja() } }} />
                <Button type='button' variant='outline' onClick={addLoja} disabled={!novaLoja.trim()}><Plus aria-hidden='true' /> Adicionar</Button>
              </div>
            </div>
          </Passo>

          <Passo n={3} titulo='Então' desc='Ações na impressora de folha, nesta ordem. Nunca na térmica.'>
            {r.entao.map((a, i) => (
              <div key={i} className='grid gap-3 rounded-lg border p-3'>
                <div className='flex items-center justify-between gap-2'>
                  <p className='flex items-center gap-2 text-sm font-medium'>
                    {a.tipo === 'arquivo' ? <FileText className='size-4' aria-hidden='true' /> : <ClipboardList className='size-4' aria-hidden='true' />}
                    {a.tipo === 'arquivo' ? 'Imprimir arquivo' : 'Imprimir checklist'}
                  </p>
                  <Button variant='ghost' size='icon' aria-label='Tirar ação' onClick={() => muda((x) => { x.entao.splice(i, 1) })}><X aria-hidden='true' /></Button>
                </div>
                {a.tipo === 'arquivo' ? (
                  <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
                    <Campo rotulo='Arquivo' className='sm:col-span-2'>
                      <Opcoes valor={a.arquivo} itens={arquivos.map((f) => [f.id, f.nome])} vazio='Envie um arquivo primeiro'
                        onChange={(v) => muda((x) => { (x.entao[i] as typeof a).arquivo = v })} />
                    </Campo>
                    <Campo rotulo='Cópias'>
                      <Opcoes valor={a.copias.modo} itens={[['por_etiqueta', '1 por etiqueta'], ['fixo', 'Número fixo']]}
                        onChange={(v) => muda((x) => { (x.entao[i] as typeof a).copias.modo = v as 'fixo' | 'por_etiqueta' })} />
                    </Campo>
                    <Campo rotulo='Quantidade'>
                      <Input type='number' min={1} max={500} disabled={a.copias.modo !== 'fixo'} value={a.copias.modo === 'fixo' ? a.copias.n : ''} placeholder='= etiquetas'
                        onChange={(e) => muda((x) => { (x.entao[i] as typeof a).copias.n = Math.max(1, Math.min(500, Number(e.target.value) || 1)) })} />
                    </Campo>
                    <Campo rotulo='Impressora'><Fila valor={a.fila} filas={filas} onChange={(v) => muda((x) => { x.entao[i].fila = v })} /></Campo>
                    <Campo rotulo='Papel'>
                      <Opcoes valor={a.papel} itens={(dados?.opcoes.papeis || ['A4', '10x15', 'A6']).map((p) => [p, p])}
                        onChange={(v) => muda((x) => { (x.entao[i] as typeof a).papel = v as Papel })} />
                    </Campo>
                    <Campo rotulo='Tamanho'>
                      <Opcoes valor={a.escala} itens={[['ajustar', 'Ajustar à folha'], ['real', 'Tamanho real']]}
                        onChange={(v) => muda((x) => { (x.entao[i] as typeof a).escala = v as 'ajustar' | 'real' })} />
                    </Campo>
                    <Campo rotulo='Qualidade'>
                      <Opcoes valor={a.qualidade} itens={[['rascunho', 'Rascunho (rápido)'], ['normal', 'Normal']]}
                        onChange={(v) => muda((x) => { (x.entao[i] as typeof a).qualidade = v as 'rascunho' | 'normal' })} />
                    </Campo>
                  </div>
                ) : (
                  <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
                    <Campo rotulo='Pacotes'>
                      <Opcoes valor={a.escopo} itens={[['hoje', 'Despachar hoje'], ['todos', 'Lote inteiro']]}
                        onChange={(v) => muda((x) => { (x.entao[i] as typeof a).escopo = v as 'hoje' | 'todos' })} />
                    </Campo>
                    <Campo rotulo='Cópias'>
                      <Input type='number' min={1} max={10} value={a.copias} onChange={(e) => muda((x) => { (x.entao[i] as typeof a).copias = Math.max(1, Math.min(10, Number(e.target.value) || 1)) })} />
                    </Campo>
                    <Campo rotulo='Impressora' className='sm:col-span-2'><Fila valor={a.fila} filas={filas} onChange={(v) => muda((x) => { x.entao[i].fila = v })} /></Campo>
                  </div>
                )}
              </div>
            ))}
            <div className='grid grid-cols-2 gap-2'>
              <Button variant='outline' disabled={!arquivos.length} onClick={() => muda((x) => { x.entao.push(acaoArquivo(arquivos[0].id)) })}><Plus aria-hidden='true' /> Arquivo</Button>
              <Button variant='outline' onClick={() => muda((x) => { x.entao.push(acaoChecklist()) })}><Plus aria-hidden='true' /> Checklist</Button>
            </div>
          </Passo>
        </div>

        <SheetFooter className='border-t'>
          <p className='rounded-md bg-muted/60 p-3 text-sm' aria-live='polite'>{frase(r, arquivos)}</p>
          <div className='grid grid-cols-2 gap-2'>
            <Button variant='outline' onClick={onFechar}>Cancelar</Button>
            <Button disabled={!valido || salvando} onClick={() => onSalvar(r)}>
              {salvando && <LoaderCircle className='animate-spin' aria-hidden='true' />} Salvar regra
            </Button>
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function Passo({ n, titulo, desc, children }: { n: number; titulo: string; desc: string; children: ReactNode }) {
  return (
    <section className='grid grid-cols-[2rem_1fr] gap-3' aria-label={titulo}>
      <span className='flex size-7 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary' aria-hidden='true'>{n}</span>
      <div className='grid gap-4'>
        <div>
          <h3 className='text-base font-semibold'>{titulo}</h3>
          <p className='text-sm text-muted-foreground'>{desc}</p>
        </div>
        {children}
      </div>
    </section>
  )
}

function Chip({ ativo, onClick, children }: { ativo: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type='button' aria-pressed={ativo} onClick={onClick}
      className={cn('h-9 truncate rounded-md border px-2 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        ativo ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted')}>
      {children}
    </button>
  )
}

function Campo({ rotulo, className, children }: { rotulo: string; className?: string; children: ReactNode }) {
  return <div className={cn('grid min-w-0 gap-1.5', className)}><Label>{rotulo}</Label>{children}</div>
}

function Opcoes({ valor, itens, onChange, vazio }: { valor: string; itens: string[][]; onChange: (v: string) => void; vazio?: string }) {
  return (
    <Select value={valor} onValueChange={onChange} disabled={!itens.length}>
      <SelectTrigger className='w-full'><SelectValue placeholder={vazio} /></SelectTrigger>
      <SelectContent>{itens.map(([v, t]) => <SelectItem key={v} value={v}>{t}</SelectItem>)}</SelectContent>
    </Select>
  )
}

function Fila({ valor, filas, onChange }: { valor: string; filas: string[]; onChange: (v: string) => void }) {
  return (
    <Select value={valor || '__padrao'} onValueChange={(v) => onChange(v === '__padrao' ? '' : v)}>
      <SelectTrigger className='w-full'><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value='__padrao'>Impressora padrão</SelectItem>
        {filas.map((f) => <SelectItem key={f} value={f}>{nomeImpressora(f)}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}
