// Ícone da embalagem calculada para o pacote (04/12/2026): envelope de segurança (corpo com a faixa adesiva em
// cima, como os que vocês usam) ou caixa, com a sigla dentro (P, M, G, CX) e "×N" quando vai em mais de um volume.
// Caixa no tamanho calculado mostra as medidas. Sem medida de algum produto, "?" clicável: mede-se 1 unidade
// (comprimento, largura e altura) e o sistema guarda para as próximas vezes.
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { type EmbalagemPacote, ErroPonte, informarEmbalagemUsada, informarMedida, useEmbalagens } from '@/lib/ponte'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

const kg = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 2 })

export function textoEmbalagem(e: EmbalagemPacote | undefined) {
  if (!e) return ''
  if (e.faltam) return `Sem medida de ${e.faltam.length === 1 ? '1 produto' : `${e.faltam.length} produtos`}: informe o tamanho`
  const peso = e.peso ? ` · ${kg(e.peso)} kg` : ''
  return `${e.nome}${e.volumes > 1 ? ` (${e.volumes} volumes)` : ''}${peso}`
}

export function DesenhoEmbalagem({ tipo, sigla, volumes = 1, tamanho = 'normal' }: { tipo?: 'envelope' | 'caixa'; sigla: string; volumes?: number; tamanho?: 'normal' | 'grande' }) {
  const escala = tamanho === 'grande' ? 1.6 : 1
  return (
    <span className='inline-flex items-center gap-1 text-foreground'>
      <svg width={34 * escala} height={24 * escala} viewBox='0 0 34 24' aria-hidden='true' className='shrink-0'>
        {!tipo ? (
          <rect x='4' y='2' width='26' height='20' rx='2' fill='none' stroke='currentColor' strokeWidth='1.4' strokeDasharray='3 2' />
        ) : tipo === 'envelope' ? (
          <>
            <rect x='7' y='1' width='20' height='22' rx='1.5' fill='currentColor' fillOpacity='0.12' stroke='currentColor' strokeWidth='1.3' />
            <rect x='7' y='1' width='20' height='4' rx='1' fill='currentColor' />
          </>
        ) : (
          <>
            {/* caixa em 3D (referência: caixa de papelão laranja com fita e etiqueta) */}
            <path d='M3 9.5 9.5 3.5H32L25.5 9.5Z' fill='#FBD49A' stroke='#C46A2E' strokeWidth='0.6' strokeLinejoin='round' />
            <path d='M25.5 9.5 32 3.5V17.5L25.5 23Z' fill='#D9773A' stroke='#C46A2E' strokeWidth='0.6' strokeLinejoin='round' />
            <rect x='3' y='9.5' width='22.5' height='13.5' rx='1' fill='#F7B865' stroke='#C46A2E' strokeWidth='0.6' />
            <path d='M14.2 9.5 20.7 3.5' stroke='#E39A5C' strokeWidth='2.4' strokeOpacity='0.85' />
            <rect x='13' y='9.5' width='2.4' height='3.4' fill='#E39A5C' fillOpacity='0.85' />
            <rect x='19.5' y='18.2' width='4.5' height='3' rx='0.6' fill='#F08A3E' />
          </>
        )}
        <text x={tipo === 'caixa' ? 11.5 : 17} y={tipo === 'envelope' ? 18 : 20} textAnchor='middle' fontSize={sigla.length > 1 ? 7 : 9} fontWeight='700' fill={tipo === 'caixa' ? '#7A3A12' : 'currentColor'}>{sigla}</text>
      </svg>
      {volumes > 1 && <span className='text-sm font-semibold tabular-nums'>×{volumes}</span>}
    </span>
  )
}

function FormMedida({ chave, titulo, aoSalvar }: { chave: string; titulo: string; aoSalvar: () => void }) {
  const [v, setV] = useState({ c: '', l: '', a: '', peso: '' })
  const [salvando, setSalvando] = useState(false)
  const qc = useQueryClient()
  const num = (s: string) => Number(s.replace(',', '.'))
  const valido = [v.c, v.l, v.a].every((x) => num(x) > 0) && (!v.peso || num(v.peso) > 0)
  const salvar = async () => {
    setSalvando(true)
    try {
      await informarMedida(chave, [num(v.c), num(v.l), num(v.a)], v.peso ? num(v.peso) : null, titulo)
      await qc.invalidateQueries({ queryKey: ['separacao'] })
      toast.success('Medida guardada')
      aoSalvar()
    } catch (e) {
      toast.error(e instanceof ErroPonte ? e.message : 'Não foi possível guardar a medida.')
    } finally { setSalvando(false) }
  }
  const campo = (k: keyof typeof v, rotulo: string) => (
    <div className='flex flex-col gap-1'>
      <Label htmlFor={`${chave}-${k}`} className='text-xs'>{rotulo}</Label>
      <Input id={`${chave}-${k}`} inputMode='decimal' value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    </div>
  )
  return (
    <form className='mt-3 flex flex-col gap-3' onSubmit={(e) => { e.preventDefault(); if (valido) salvar() }}>
      <div className='grid grid-cols-3 gap-2'>{campo('c', 'Compr. (cm)')}{campo('l', 'Largura (cm)')}{campo('a', 'Altura (cm)')}</div>
      <div className='grid grid-cols-3 gap-2'>{campo('peso', 'Peso (kg)')}<p className='col-span-2 self-end pb-2 text-xs text-muted-foreground'>Opcional.</p></div>
      <Button type='submit' disabled={!valido || salvando}>{salvando ? 'Guardando…' : 'Guardar medida'}</Button>
    </form>
  )
}

function FoiNa({ chave, titulo, quantidade, aoSalvar }: { chave: string; titulo: string; quantidade: number; aoSalvar: () => void }) {
  const { data } = useEmbalagens()
  const qc = useQueryClient()
  const [salvando, setSalvando] = useState(false)
  const escolher = async (numero: number, nome: string) => {
    setSalvando(true)
    try {
      await informarEmbalagemUsada(chave, numero, quantidade, titulo)
      await qc.invalidateQueries({ queryKey: ['separacao'] })
      toast.success(`Guardado: vai em ${nome}`)
      aoSalvar()
    } catch (e) {
      toast.error(e instanceof ErroPonte ? e.message : 'Não foi possível guardar.')
    } finally { setSalvando(false) }
  }
  return (
    <div className='mt-3 flex flex-col gap-2'>
      <p className='text-xs text-muted-foreground'>Já sabe em qual vai{quantidade > 1 ? ` (${quantidade} unidades)` : ''}?</p>
      <div className='grid grid-cols-3 gap-2'>
        {(data?.embalagens ?? []).map((e) => (
          <Button key={e.numero} variant='outline' className='h-auto flex-col gap-1 py-2' disabled={salvando} onClick={() => escolher(e.numero, e.nome)}>
            <DesenhoEmbalagem tipo={e.tipo} sigla={e.sigla} />
            <span className='text-xs'>{e.nome}</span>
          </Button>
        ))}
      </div>
    </div>
  )
}

export function IconeEmbalagem({ emb }: { emb?: EmbalagemPacote }) {
  const [aberto, setAberto] = useState(false)
  if (!emb) return null
  if (!emb.faltam) {
    return (
      <span className='inline-flex flex-col items-start' title={textoEmbalagem(emb)} aria-label={`Embalagem: ${textoEmbalagem(emb)}`}>
        <DesenhoEmbalagem tipo={emb.tipo} sigla={emb.sigla} volumes={emb.volumes} />
        {emb.medidas && <span className='text-[11px] leading-none text-muted-foreground tabular-nums'>{emb.medidas.join('×')} cm</span>}
      </span>
    )
  }
  const falta = emb.faltam[0]
  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button type='button' className='rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none' title={textoEmbalagem(emb)} aria-label={textoEmbalagem(emb)}>
          <DesenhoEmbalagem sigla='?' />
        </button>
      </PopoverTrigger>
      <PopoverContent className='w-80' align='start'>
        <p className='text-sm font-medium'>Tamanho de 1 unidade</p>
        <p className='mt-1 line-clamp-2 text-xs text-muted-foreground'>{falta.titulo}{falta.sku ? ` · SKU ${falta.sku}` : ''}</p>
        <FoiNa key={'foi' + falta.chave} chave={falta.chave} titulo={falta.titulo} quantidade={falta.quantidade ?? 1} aoSalvar={() => setAberto(false)} />
        <p className='mt-3 border-t pt-3 text-xs text-muted-foreground'>Ou meça 1 unidade, e o sistema calcula para qualquer quantidade:</p>
        <FormMedida key={falta.chave} chave={falta.chave} titulo={falta.titulo} aoSalvar={() => setAberto(false)} />
        {emb.faltam.length > 1 && <p className='mt-2 text-xs text-muted-foreground'>Depois deste, falta {emb.faltam.length - 1 === 1 ? 'mais 1 produto' : `mais ${emb.faltam.length - 1} produtos`} do pacote.</p>}
        <p className='mt-2 text-xs text-muted-foreground'>O sistema calcula o envelope pela quantidade do pedido. Fica guardado para as próximas vezes.</p>
      </PopoverContent>
    </Popover>
  )
}
