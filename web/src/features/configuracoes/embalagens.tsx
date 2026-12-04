// Configurações > Embalagens (04/12/2026): os envelopes e caixas usados para despachar. A Separação do dia
// sugere, por pacote, a menor embalagem desta lista que comporta o peso e as medidas dos produtos.
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type Embalagem, ErroPonte, salvarEmbalagens, useEmbalagens } from '@/lib/ponte'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { DesenhoEmbalagem } from '@/features/separacao/IconeEmbalagem'

type Linha = { numero: string; tipo: 'envelope' | 'caixa'; nome: string; c: string; l: string; a: string; peso: string }
const br = (n: number) => String(n).replace('.', ',')
const paraLinha = (e: Embalagem): Linha => ({ numero: String(e.numero), tipo: e.tipo, nome: e.nome, c: br(e.medidas[0]), l: br(e.medidas[1]), a: br(e.medidas[2]), peso: br(e.peso_max) })
const num = (s: string) => Number(s.replace(',', '.'))

export function SecaoEmbalagens() {
  const { data, isLoading } = useEmbalagens()
  const qc = useQueryClient()
  const [linhas, setLinhas] = useState<Linha[]>([])
  const [salvando, setSalvando] = useState(false)
  useEffect(() => { if (data) setLinhas(data.embalagens.map(paraLinha)) }, [data])

  const mudar = (i: number, k: keyof Linha, v: string) => setLinhas((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)))
  const proximo = () => String(Math.max(0, ...linhas.map((l) => Number(l.numero) || 0)) + 1)
  const salvar = async () => {
    const lista = linhas.map((l) => ({ numero: Number(l.numero), tipo: l.tipo, nome: l.nome, medidas: [num(l.c), num(l.l), num(l.a)] as [number, number, number], peso_max: num(l.peso) }))
    setSalvando(true)
    try {
      await salvarEmbalagens(lista)
      await Promise.all([qc.invalidateQueries({ queryKey: ['embalagens'] }), qc.invalidateQueries({ queryKey: ['separacao'] })])
      toast.success('Embalagens salvas')
    } catch (e) {
      toast.error(e instanceof ErroPonte ? e.message : 'Não foi possível salvar as embalagens.')
    } finally { setSalvando(false) }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className='text-base'>Embalagens</CardTitle>
        <CardDescription>
          Os envelopes e caixas que você usa. A Separação sugere, por pacote, a menor que comporta o peso e as medidas dos produtos;
          o número aparece dentro do ícone. No envelope, a altura é a espessura que ele aguenta cheio.
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        {isLoading ? <Skeleton className='h-40 w-full' /> : (
          <div className='overflow-x-auto'>
            <table className='w-full min-w-[640px] text-sm'>
              <thead className='text-xs text-muted-foreground'>
                <tr className='text-start'>
                  <th className='pb-2 text-start font-medium'>Ícone</th>
                  <th className='pb-2 text-start font-medium'>Nº</th>
                  <th className='pb-2 text-start font-medium'>Tipo</th>
                  <th className='pb-2 text-start font-medium'>Nome</th>
                  <th className='pb-2 text-start font-medium'>Comp. × Larg. × Alt. (cm)</th>
                  <th className='pb-2 text-start font-medium'>Peso máx. (kg)</th>
                  <th className='pb-2'><span className='sr-only'>Remover</span></th>
                </tr>
              </thead>
              <tbody>
                {linhas.map((l, i) => (
                  <tr key={i} className='border-t'>
                    <td className='py-2 pe-2'><DesenhoEmbalagem tipo={l.tipo} numero={l.numero || '?'} /></td>
                    <td className='py-2 pe-2'><Input aria-label='Número' inputMode='numeric' className='w-14' value={l.numero} onChange={(e) => mudar(i, 'numero', e.target.value)} /></td>
                    <td className='py-2 pe-2'>
                      <Select value={l.tipo} onValueChange={(v) => mudar(i, 'tipo', v)}>
                        <SelectTrigger aria-label='Tipo' className='w-28'><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value='envelope'>Envelope</SelectItem><SelectItem value='caixa'>Caixa</SelectItem></SelectContent>
                      </Select>
                    </td>
                    <td className='py-2 pe-2'><Input aria-label='Nome' className='min-w-28' value={l.nome} onChange={(e) => mudar(i, 'nome', e.target.value)} /></td>
                    <td className='py-2 pe-2'>
                      <div className='flex items-center gap-1'>
                        <Input aria-label='Comprimento (cm)' inputMode='decimal' className='w-14' value={l.c} onChange={(e) => mudar(i, 'c', e.target.value)} />×
                        <Input aria-label='Largura (cm)' inputMode='decimal' className='w-14' value={l.l} onChange={(e) => mudar(i, 'l', e.target.value)} />×
                        <Input aria-label='Altura (cm)' inputMode='decimal' className='w-14' value={l.a} onChange={(e) => mudar(i, 'a', e.target.value)} />
                      </div>
                    </td>
                    <td className='py-2 pe-2'><Input aria-label='Peso máximo (kg)' inputMode='decimal' className='w-16' value={l.peso} onChange={(e) => mudar(i, 'peso', e.target.value)} /></td>
                    <td className='py-2 text-end'>
                      <Button variant='ghost' size='icon' aria-label={`Remover ${l.nome || 'embalagem'}`} disabled={linhas.length <= 1} onClick={() => setLinhas((ls) => ls.filter((_, j) => j !== i))}><Trash2 className='size-4' /></Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className='flex flex-wrap gap-2'>
          <Button variant='outline' onClick={() => setLinhas((ls) => [...ls, { numero: proximo(), tipo: 'caixa', nome: '', c: '', l: '', a: '', peso: '' }])}><Plus className='size-4' /> Adicionar embalagem</Button>
          <Button onClick={salvar} disabled={salvando || !linhas.length}>{salvando ? 'Salvando…' : 'Salvar embalagens'}</Button>
        </div>
      </CardContent>
    </Card>
  )
}
