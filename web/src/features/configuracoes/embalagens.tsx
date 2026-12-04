// Configurações > Embalagens (04/12/2026, refeita no mesmo dia com referência Etsy/Shopify do Mobbin): os envelopes
// e caixas que vocês têm, em cartões iguais, e o que fazer quando o pedido não fecha em nenhum envelope.
// Cada embalagem tem imagem: a que já vem (envelopes P, M, G e caixa em 3D) ou a enviada por vocês, que sai
// do mesmo tamanho na tela e no checklist A4. A Separação calcula a embalagem de cada pacote.
import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ImageUp, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type Embalagem, ErroPonte, type QuandoNaoCabe, enviarImagemEmbalagem, salvarEmbalagens, useEmbalagens } from '@/lib/ponte'
import { prepararImagem } from './preparar-imagem'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { DesenhoEmbalagem } from '@/features/separacao/IconeEmbalagem'

const br = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 2 })
const num = (s: string) => Number(s.replace(',', '.'))

export function medidasTexto(e: Pick<Embalagem, 'tipo' | 'medidas'>) {
  return e.tipo === 'envelope'
    ? `${br(e.medidas[0])} × ${br(e.medidas[1])} cm`
    : `${br(e.medidas[0])} × ${br(e.medidas[1])} × ${br(e.medidas[2])} cm`
}

type Rascunho = { numero: number; tipo: 'envelope' | 'caixa'; nome: string; sigla: string; m: [string, string, string]; peso: string }
const vazio = (numero: number): Rascunho => ({ numero, tipo: 'envelope', nome: '', sigla: '', m: ['', '', ''], peso: '' })
const paraRascunho = (e: Embalagem): Rascunho => ({
  numero: e.numero, tipo: e.tipo, nome: e.nome, sigla: e.sigla,
  m: [br(e.medidas[0]), br(e.medidas[1]), e.medidas[2] != null ? br(e.medidas[2]) : ''], peso: e.peso_max != null ? br(e.peso_max) : '',
})

function CartaoTipo({ valor, titulo, detalhe, atual }: { valor: 'envelope' | 'caixa'; titulo: string; detalhe: string; atual: string }) {
  return (
    <Label htmlFor={`tipo-${valor}`} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 ${atual === valor ? 'border-primary bg-primary/5' : ''}`}>
      <RadioGroupItem id={`tipo-${valor}`} value={valor} className='sr-only' />
      <DesenhoEmbalagem tipo={valor} sigla={valor === 'envelope' ? 'P' : 'CX'} />
      <span className='flex flex-col'><span className='font-medium'>{titulo}</span><span className='text-xs font-normal text-muted-foreground'>{detalhe}</span></span>
    </Label>
  )
}

function DialogoEmbalagem({ aberto, inicial, aoFechar, aoSalvar, salvando }: {
  aberto: boolean; inicial: Rascunho; aoFechar: () => void; aoSalvar: (r: Rascunho) => void; salvando: boolean
}) {
  const [r, setR] = useState(inicial)
  const envelope = r.tipo === 'envelope'
  const medidasOk = (envelope ? r.m.slice(0, 2) : r.m).every((x) => num(x) > 0)
  const valido = medidasOk && (!r.peso || num(r.peso) > 0)
  const campoMedida = (i: 0 | 1 | 2, rotulo: string) => (
    <div className='flex flex-col gap-1.5'>
      <Label htmlFor={`m${i}`}>{rotulo}</Label>
      <Input id={`m${i}`} inputMode='decimal' value={r.m[i]} onChange={(e) => { const m = [...r.m] as Rascunho['m']; m[i] = e.target.value; setR({ ...r, m }) }} />
    </div>
  )
  return (
    <Dialog open={aberto} onOpenChange={(v) => { if (!v) aoFechar() }}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>{inicial.nome ? 'Editar embalagem' : 'Adicionar embalagem'}</DialogTitle>
          <DialogDescription>Medidas internas, em centímetros. No envelope, sem contar a aba de fechar.</DialogDescription>
        </DialogHeader>
        <form className='flex flex-col gap-4' onSubmit={(e) => { e.preventDefault(); if (valido) aoSalvar(r) }}>
          <RadioGroup value={r.tipo} onValueChange={(v) => setR({ ...r, tipo: v as Rascunho['tipo'] })} className='grid grid-cols-2 gap-3'>
            <CartaoTipo valor='envelope' titulo='Envelope' detalhe='Plástico de segurança' atual={r.tipo} />
            <CartaoTipo valor='caixa' titulo='Caixa' detalhe='Papelão' atual={r.tipo} />
          </RadioGroup>
          <div className='grid grid-cols-3 gap-3'>
            <div className='col-span-2 flex flex-col gap-1.5'>
              <Label htmlFor='nome'>Nome</Label>
              <Input id='nome' placeholder={envelope ? 'Envelope M' : 'Caixa P'} value={r.nome} onChange={(e) => setR({ ...r, nome: e.target.value })} />
            </div>
            <div className='flex flex-col gap-1.5'>
              <Label htmlFor='sigla'>Sigla no ícone</Label>
              <Input id='sigla' maxLength={3} placeholder='M' value={r.sigla} onChange={(e) => setR({ ...r, sigla: e.target.value.toUpperCase() })} />
            </div>
          </div>
          <div className='grid grid-cols-3 gap-3'>
            {envelope ? <>{campoMedida(0, 'Largura')}{campoMedida(1, 'Comprimento')}</> : <>{campoMedida(0, 'Comprimento')}{campoMedida(1, 'Largura')}{campoMedida(2, 'Altura')}</>}
            {envelope && (
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor='peso'>Peso máx. (kg)</Label>
                <Input id='peso' inputMode='decimal' placeholder='Opcional' value={r.peso} onChange={(e) => setR({ ...r, peso: e.target.value })} />
              </div>
            )}
          </div>
          {!envelope && (
            <div className='grid grid-cols-3 gap-3'>
              <div className='flex flex-col gap-1.5'>
                <Label htmlFor='peso'>Peso máx. (kg)</Label>
                <Input id='peso' inputMode='decimal' placeholder='Opcional' value={r.peso} onChange={(e) => setR({ ...r, peso: e.target.value })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type='button' variant='outline' onClick={aoFechar}>Cancelar</Button>
            <Button type='submit' disabled={!valido || salvando}>{salvando ? 'Salvando…' : 'Salvar embalagem'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function SecaoEmbalagens() {
  const { data, isLoading } = useEmbalagens()
  const qc = useQueryClient()
  const [editando, setEditando] = useState<Rascunho | null>(null)
  const [salvando, setSalvando] = useState(false)
  const lista = data?.embalagens ?? []
  const modo: QuandoNaoCabe = data?.quando_nao_cabe ?? 'caixa'

  const gravar = async (nova: Embalagem[], novoModo: QuandoNaoCabe, aviso: string) => {
    setSalvando(true)
    try {
      await salvarEmbalagens(nova, novoModo)
      await Promise.all([qc.invalidateQueries({ queryKey: ['embalagens'] }), qc.invalidateQueries({ queryKey: ['separacao'] })])
      toast.success(aviso)
      return true
    } catch (e) {
      toast.error(e instanceof ErroPonte ? e.message : 'Não foi possível salvar as embalagens.')
      return false
    } finally { setSalvando(false) }
  }
  const salvarRascunho = async (r: Rascunho) => {
    const medidas = (r.tipo === 'envelope' ? r.m.slice(0, 2) : r.m).map(num)
    const e: Embalagem = { numero: r.numero, tipo: r.tipo, nome: r.nome.trim(), sigla: r.sigla.trim(), medidas, peso_max: r.peso ? num(r.peso) : null }
    const nova = lista.some((x) => x.numero === r.numero) ? lista.map((x) => (x.numero === r.numero ? e : x)) : [...lista, e]
    if (await gravar(nova, modo, 'Embalagem salva')) setEditando(null)
  }
  const proximo = Math.max(0, ...lista.map((e) => e.numero)) + 1

  return (
    <div className='flex flex-col gap-4'>
      <Card>
        <CardHeader className='flex flex-row flex-wrap items-start justify-between gap-4'>
          <div className='flex min-w-60 flex-1 flex-col gap-1.5'>
            <CardTitle className='text-base'>Embalagens</CardTitle>
            <CardDescription>Os envelopes e caixas que vocês têm. A Separação calcula, pelo tamanho e pela quantidade dos produtos, a menor que fecha o pacote.</CardDescription>
          </div>
          <Button variant='outline' onClick={() => setEditando(vazio(proximo))} disabled={isLoading}><Plus className='size-4' /> Adicionar embalagem</Button>
        </CardHeader>
        <CardContent className='@container'>
          {isLoading ? (
            <div className='grid gap-3 @2xl:grid-cols-3'>{[0, 1, 2].map((i) => <Skeleton key={i} className='h-28' />)}</div>
          ) : (
            <ul className='grid gap-3 @2xl:grid-cols-3'>
              {lista.map((e) => (
                <li key={e.numero} className='flex h-full flex-col gap-3 rounded-lg border p-4'>
                  <div className='flex items-start justify-between gap-2'>
                    <DesenhoEmbalagem tipo={e.tipo} sigla={e.sigla} numero={e.numero} tamanho='grande' />
                    <div className='flex gap-1'>
                      <Button variant='ghost' size='icon' aria-label={`Editar ${e.nome}`} onClick={() => setEditando(paraRascunho(e))}><Pencil className='size-4' /></Button>
                      <Button variant='ghost' size='icon' aria-label={`Remover ${e.nome}`} disabled={lista.length <= 1 || salvando}
                        onClick={() => gravar(lista.filter((x) => x.numero !== e.numero), modo, `${e.nome} removida`)}><Trash2 className='size-4' /></Button>
                    </div>
                  </div>
                  <div className='flex flex-col gap-0.5'>
                    <span className='font-medium'>{e.nome}</span>
                    <span className='text-sm tabular-nums'>{medidasTexto(e)}</span>
                    <span className='text-xs text-muted-foreground'>{e.tipo === 'envelope' ? 'largura × comprimento, sem a aba' : 'comprimento × largura × altura'} · {e.peso_max != null ? `até ${br(e.peso_max)} kg` : 'sem limite de peso'}</span>
                  </div>
                  <TrocarImagem emb={e} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className='text-base'>Quando não fecha em nenhuma</CardTitle>
          <CardDescription>Pedido grande ou atacado, ou produto maior que o maior envelope.</CardDescription>
        </CardHeader>
        <CardContent className='@container'>
          <RadioGroup value={modo} onValueChange={(v) => gravar(lista, v as QuandoNaoCabe, 'Preferência salva')} className='grid gap-3 @2xl:grid-cols-2'>
            {([['caixa', 'Caixa no tamanho calculado', 'O sistema soma os produtos e mostra as medidas da caixa (com 2 cm de folga em cada lado).', 'caixa', 'CX'],
              ['maior', 'Maior envelope, em mais volumes', 'Divide o pedido em quantos envelopes maiores forem precisos (×2, ×3…). Se nem 1 unidade couber, vai para caixa.', 'envelope', 'G']] as const)
              .map(([valor, titulo, detalhe, tipo, sigla]) => (
                <Label key={valor} htmlFor={`modo-${valor}`} className={`flex h-full cursor-pointer items-start gap-3 rounded-lg border p-4 ${modo === valor ? 'border-primary bg-primary/5' : ''}`}>
                  <RadioGroupItem id={`modo-${valor}`} value={valor} className='mt-1' />
                  <span className='flex flex-col gap-1'>
                    <span className='flex items-center gap-2 font-medium'><DesenhoEmbalagem tipo={tipo} sigla={sigla} volumes={valor === 'maior' ? 2 : 1} />{titulo}</span>
                    <span className='text-xs font-normal text-muted-foreground'>{detalhe}</span>
                  </span>
                </Label>
              ))}
          </RadioGroup>
          <details className='mt-4 text-xs text-muted-foreground'>
            <summary className='cursor-pointer'>Como o sistema calcula</summary>
            <p className='mt-2'>Envelope plano: largura do envelope ≥ largura do pacote + altura do pacote + 2,5 cm; comprimento do envelope ≥ comprimento do pacote + altura + 5 cm (regra dos fabricantes de envelope de segurança). Com várias unidades, testa as arrumações lado a lado e em camadas e fica com a que cabe no menor envelope.</p>
            <p className='mt-1'>O tamanho de cada produto vem do anúncio (pedido do TikTok, API do Mercado Livre) ou da medida que vocês informam no "?" da Separação; a medida de vocês vale mais.</p>
          </details>
        </CardContent>
      </Card>

      {editando && <DialogoEmbalagem key={editando.numero + editando.nome} aberto inicial={editando} aoFechar={() => setEditando(null)} aoSalvar={salvarRascunho} salvando={salvando} />}
    </div>
  )
}

// Trocar a imagem da embalagem: o fundo branco sai, recorta e fica quadrada (mesmo tamanho em todo lugar)
function TrocarImagem({ emb }: { emb: Embalagem }) {
  const qc = useQueryClient()
  const campo = useRef<HTMLInputElement>(null)
  const [enviando, setEnviando] = useState(false)
  const enviar = async (png: string | null, aviso: string) => {
    setEnviando(true)
    try {
      await enviarImagemEmbalagem(emb.numero, png)
      await Promise.all([qc.invalidateQueries({ queryKey: ['embalagens'] }), qc.invalidateQueries({ queryKey: ['separacao'] })])
      toast.success(aviso)
    } catch (e) {
      toast.error(e instanceof ErroPonte || e instanceof Error ? e.message : 'Não foi possível trocar a imagem.')
    } finally { setEnviando(false) }
  }
  const escolher = async (arquivo?: File) => {
    if (!arquivo) return
    try {
      await enviar(await prepararImagem(arquivo), `Imagem de ${emb.nome} trocada`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não foi possível ler a imagem.')
    } finally { if (campo.current) campo.current.value = '' }
  }
  return (
    <div className='mt-auto grid grid-cols-2 gap-2 border-t pt-3'>
      <input ref={campo} type='file' accept='image/png,image/jpeg,image/webp' className='sr-only' aria-label={`Imagem de ${emb.nome}`}
        onChange={(ev) => escolher(ev.target.files?.[0])} />
      <Button variant='outline' size='sm' disabled={enviando} onClick={() => campo.current?.click()} className={emb.imagem_propria ? '' : 'col-span-2'}>
        <ImageUp className='size-4' /> {enviando ? 'Enviando…' : 'Trocar imagem'}
      </Button>
      {emb.imagem_propria && (
        <Button variant='ghost' size='sm' disabled={enviando} onClick={() => enviar(null, `${emb.nome} voltou para a imagem padrão`)}>
          <RotateCcw className='size-4' /> Imagem padrão
        </Button>
      )}
    </div>
  )
}
