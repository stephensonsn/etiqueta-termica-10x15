// Ícone da embalagem calculada para o pacote (04/12/2026): envelope de segurança (corpo com a faixa adesiva em
// cima, como os que vocês usam) ou caixa, com a sigla dentro (P, M, G, CX) e "×N" quando vai em mais de um volume.
// Caixa no tamanho calculado mostra as medidas. Sem medida de algum produto, "?" clicável: mede-se 1 unidade
// (comprimento, largura e altura) e o sistema guarda para as próximas vezes.
import { useId, useState } from 'react'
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

// Imagem da embalagem (a que já vem ou a enviada em Configurações), sempre num quadrado do mesmo tamanho.
// Sem imagem (sigla nova sem envio, ou "?"), cai no desenho vetorial abaixo.
export function DesenhoEmbalagem(props: { tipo?: 'envelope' | 'caixa'; sigla: string; volumes?: number; tamanho?: 'normal' | 'grande'; numero?: number | null }) {
  const { tipo, sigla, volumes = 1, tamanho = 'normal', numero } = props
  const { data } = useEmbalagens()
  const lista = data?.embalagens ?? []
  const cad = tipo ? (lista.find((e) => numero != null && e.numero === numero) ?? lista.find((e) => e.tipo === tipo && e.sigla === sigla)) : undefined
  const imagem = cad?.imagem ?? (tipo === 'caixa' ? data?.imagem_caixa : null)
  const siglaPorCima = cad ? !!cad.sigla_por_cima : tipo === 'caixa'
  if (imagem) {
    const lado = tamanho === 'grande' ? 48 : 30
    return (
      <span className='inline-flex items-center gap-1 text-foreground'>
        <span className='relative inline-block shrink-0' style={{ width: lado, height: lado }}>
          <img src={imagem} alt='' width={lado} height={lado} className='size-full object-contain' draggable={false} />
          {siglaPorCima && (
            <span className='absolute inset-x-0 text-center font-extrabold leading-none text-[#7A3A12]' style={{ top: '52%', left: '-8%', fontSize: lado * (sigla.length > 1 ? 0.26 : 0.32) }}>{sigla}</span>
          )}
        </span>
        {volumes > 1 && <span className='text-sm font-semibold tabular-nums'>×{volumes}</span>}
      </span>
    )
  }
  return <DesenhoVetor tipo={tipo} sigla={sigla} volumes={volumes} tamanho={tamanho} />
}

function DesenhoVetor({ tipo, sigla, volumes = 1, tamanho = 'normal' }: { tipo?: 'envelope' | 'caixa'; sigla: string; volumes?: number; tamanho?: 'normal' | 'grande' }) {
  const escala = tamanho === 'grande' ? 1.6 : 1
  // ids únicos por ícone: vários envelopes na mesma tela não podem dividir o mesmo gradiente
  const uid = useId().replace(/:/g, '')
  const frente = `env-frente-${uid}`
  const faixa = `env-faixa-${uid}`
  return (
    <span className='inline-flex items-center gap-1 text-foreground'>
      <svg width={34 * escala} height={24 * escala} viewBox='0 0 34 24' aria-hidden='true' className='shrink-0'>
        {!tipo ? (
          <rect x='4' y='2' width='26' height='20' rx='2' fill='none' stroke='currentColor' strokeWidth='1.4' strokeDasharray='3 2' />
        ) : tipo === 'envelope' ? (
          <>
            {/* envelope de segurança em 3D (referência: foto do envelope cinza com faixa adesiva escura no topo) */}
            <defs>
              <linearGradient id={frente} x1='0' y1='0' x2='1' y2='1'>
                <stop offset='0' stopColor='#A3AAB6' />
                <stop offset='0.55' stopColor='#7C8492' />
                <stop offset='1' stopColor='#5E6573' />
              </linearGradient>
              <linearGradient id={faixa} x1='0' y1='0' x2='0' y2='1'>
                <stop offset='0' stopColor='#3B4252' />
                <stop offset='1' stopColor='#1E2430' />
              </linearGradient>
            </defs>
            <ellipse cx='17.5' cy='23' rx='8.5' ry='0.9' fill='#000' fillOpacity='0.18' />
            <path d='M25 2.6 26.6 1.6V21.2L25 22.4Z' fill='#4B5260' />
            <path d='M9.2 2.6Q17 1.6 25 2.6V22.4Q17 23.2 9.2 22.4Z' fill={`url(#${frente})`} stroke='#4B5260' strokeWidth='0.5' strokeLinejoin='round' />
            <path d='M9.2 2.6Q17 1.6 25 2.6V6.2Q17 5.4 9.2 6.2Z' fill={`url(#${faixa})`} />
            <path d='M10.2 3.4Q17 2.7 24 3.4' stroke='#fff' strokeOpacity='0.35' strokeWidth='0.5' fill='none' />
            <path d='M10.4 8Q11 15 10.6 20.6' stroke='#fff' strokeOpacity='0.22' strokeWidth='0.9' fill='none' strokeLinecap='round' />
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
        <text x={tipo === 'caixa' ? 11.5 : 17.1} y={tipo === 'envelope' ? 17.6 : 20} textAnchor='middle' fontSize={tipo === 'envelope' ? 10 : sigla.length > 1 ? 7 : 9} fontWeight='800' fill={tipo === 'caixa' ? '#7A3A12' : tipo === 'envelope' ? '#FFFFFF' : 'currentColor'}>{sigla}</text>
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
            <DesenhoEmbalagem tipo={e.tipo} sigla={e.sigla} numero={e.numero} />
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
        <DesenhoEmbalagem tipo={emb.tipo} sigla={emb.sigla} volumes={emb.volumes} numero={emb.numero} />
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
        {falta.anuncio && (
          <p className='mt-2 rounded-md bg-muted/60 p-2 text-xs text-muted-foreground'>
            A medida do pacote ainda não veio do anúncio{' '}
            <a className='font-medium text-primary underline-offset-2 hover:underline' href={`https://produto.mercadolivre.com.br/${falta.anuncio.replace(/^MLB/, 'MLB-')}`} target='_blank' rel='noreferrer'>{falta.anuncio}</a>.
            {' '}Com a conta do Mercado Livre conectada em Estoque, ela chega sozinha.
          </p>
        )}
        <FoiNa key={'foi' + falta.chave} chave={falta.chave} titulo={falta.titulo} quantidade={falta.quantidade ?? 1} aoSalvar={() => setAberto(false)} />
        <p className='mt-3 border-t pt-3 text-xs text-muted-foreground'>Ou meça 1 unidade, e o sistema calcula para qualquer quantidade:</p>
        <FormMedida key={falta.chave} chave={falta.chave} titulo={falta.titulo} aoSalvar={() => setAberto(false)} />
        {emb.faltam.length > 1 && <p className='mt-2 text-xs text-muted-foreground'>Depois deste, falta {emb.faltam.length - 1 === 1 ? 'mais 1 produto' : `mais ${emb.faltam.length - 1} produtos`} do pacote.</p>}
        <p className='mt-2 text-xs text-muted-foreground'>O sistema calcula o envelope pela quantidade do pedido. Fica guardado para as próximas vezes.</p>
      </PopoverContent>
    </Popover>
  )
}
