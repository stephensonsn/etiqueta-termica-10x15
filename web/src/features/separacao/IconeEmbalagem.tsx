// Ícone da embalagem sugerida para o pacote (04/12/2026): envelope ou caixa com o número da embalagem
// cadastrada dentro e "×N" quando vai em mais de um volume. Sem tamanho de algum produto, "?" clicável:
// escolhe-se a embalagem de 1 unidade e o sistema guarda para as próximas vezes.
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { escolherEmbalagem, type EmbalagemPacote, ErroPonte, useEmbalagens } from '@/lib/ponte'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export function textoEmbalagem(e: EmbalagemPacote | undefined) {
  if (!e) return ''
  if (e.numero === null) return `Sem tamanho de ${e.faltam.length === 1 ? '1 produto' : `${e.faltam.length} produtos`}: escolha a embalagem`
  const peso = e.peso ? ` · ${e.peso.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} kg` : ''
  return `${e.nome}${e.volumes > 1 ? ` (${e.volumes} volumes)` : ''}${peso}`
}

export function DesenhoEmbalagem({ tipo, numero, volumes = 1 }: { tipo?: 'envelope' | 'caixa'; numero: number | string; volumes?: number }) {
  return (
    <span className='inline-flex items-center gap-1 text-foreground'>
      <svg width='34' height='22' viewBox='0 0 34 22' aria-hidden='true' className='shrink-0'>
        {!tipo ? (
          <rect x='2' y='2' width='30' height='18' rx='2' fill='none' stroke='currentColor' strokeWidth='1.4' strokeDasharray='3 2' />
        ) : tipo === 'envelope' ? (
          <>
            <rect x='1.5' y='2' width='31' height='18' rx='1.5' fill='none' stroke='currentColor' strokeWidth='1.4' />
            <path d='M1.5 2.5 17 9.5 32.5 2.5' fill='none' stroke='currentColor' strokeWidth='1' />
          </>
        ) : (
          <>
            <rect x='1.5' y='6' width='24' height='14.5' fill='none' stroke='currentColor' strokeWidth='1.4' />
            <path d='M1.5 6 7 1.5H32.5V16L25.5 20.5M25.5 6 32.5 1.5' fill='none' stroke='currentColor' strokeWidth='1.2' />
          </>
        )}
        <text x={tipo === 'caixa' ? 13.5 : 17} y={tipo === 'envelope' ? 18 : 17.5} textAnchor='middle' fontSize='10' fontWeight='700' fill='currentColor'>{numero}</text>
      </svg>
      {volumes > 1 && <span className='text-sm font-semibold tabular-nums'>×{volumes}</span>}
    </span>
  )
}

export function IconeEmbalagem({ emb }: { emb?: EmbalagemPacote }) {
  const [aberto, setAberto] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const { data } = useEmbalagens()
  const qc = useQueryClient()
  if (!emb) return null
  if (emb.numero !== null) {
    return <span title={textoEmbalagem(emb)} aria-label={`Embalagem: ${textoEmbalagem(emb)}`}><DesenhoEmbalagem tipo={emb.tipo} numero={emb.numero} volumes={emb.volumes} /></span>
  }
  const falta = emb.faltam[0]
  const escolher = async (numero: number) => {
    setSalvando(true)
    try {
      await escolherEmbalagem(falta.chave, numero, falta.titulo)
      await qc.invalidateQueries({ queryKey: ['separacao'] })
      setAberto(false)
    } catch (e) {
      toast.error(e instanceof ErroPonte ? e.message : 'Não foi possível guardar a embalagem.')
    } finally { setSalvando(false) }
  }
  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button type='button' className='rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none' title={textoEmbalagem(emb)} aria-label={textoEmbalagem(emb)}>
          <DesenhoEmbalagem numero='?' />
        </button>
      </PopoverTrigger>
      <PopoverContent className='w-72' align='start'>
        <p className='text-sm font-medium'>Em que embalagem vai 1 unidade?</p>
        <p className='mt-1 line-clamp-2 text-xs text-muted-foreground'>{falta.titulo}{falta.sku ? ` · SKU ${falta.sku}` : ''}</p>
        <div className='mt-3 grid grid-cols-2 gap-2'>
          {(data?.embalagens ?? []).map((e) => (
            <Button key={e.numero} variant='outline' className='h-auto justify-start gap-2 py-2' disabled={salvando} onClick={() => escolher(e.numero)}>
              <DesenhoEmbalagem tipo={e.tipo} numero={e.numero} />
              <span className='truncate text-xs'>{e.nome}</span>
            </Button>
          ))}
        </div>
        {emb.faltam.length > 1 && <p className='mt-2 text-xs text-muted-foreground'>Depois deste, falta {emb.faltam.length - 1 === 1 ? 'mais 1 produto' : `mais ${emb.faltam.length - 1} produtos`} do pacote.</p>}
        <p className='mt-2 text-xs text-muted-foreground'>Fica guardado para as próximas vezes. Quando o tamanho vier do anúncio, ele passa a valer.</p>
      </PopoverContent>
    </Popover>
  )
}
