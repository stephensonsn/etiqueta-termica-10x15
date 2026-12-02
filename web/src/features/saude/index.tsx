// Faixa de saúde (watchdog da ponte) e lista de pedidos parados por falta de dado fiscal.
// A faixa só aparece quando algo falhou: diz o que é, desde quando e o que fazer.
// A lista agrupa por produto; "Resolver" abre a página de edição daquele produto. Quando a pessoa
// salva, a automação tenta a nota de novo, a etiqueta imprime e a linha some sozinha.
import { ExternalLink, TriangleAlert } from 'lucide-react'
import { hora, plural } from '@/lib/formato'
import { usePendenciasFiscais, useSaude } from '@/lib/ponte'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

export function FaixaSaude() {
  const { data, isError } = useSaude()
  const falhas = isError
    ? [{ nome: 'ponte', ok: false, texto: 'A ponte não respondeu', instrucao: 'Confira se a ponte está rodando neste computador.' }]
    : (data?.checks ?? []).filter((c) => !c.ok)
  if (!falhas.length) return null
  return (
    <section role='alert' aria-label='Falhas na impressão automática' className='flex flex-col gap-2 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3'>
      {falhas.map((f) => (
        <div key={f.nome} className='flex items-start gap-3 text-sm'>
          <TriangleAlert className='mt-0.5 size-4 shrink-0 text-destructive' aria-hidden='true' />
          <div className='min-w-0'>
            <p className='font-medium text-destructive'>{f.texto}{f.desde ? <span className='font-normal text-muted-foreground'> · desde {hora(new Date(f.desde).toISOString())}</span> : null}</p>
            <p className='text-muted-foreground'>{f.instrucao}</p>
          </div>
        </div>
      ))}
    </section>
  )
}

export function PendenciasFiscais() {
  const { data } = usePendenciasFiscais()
  const itens = data?.itens ?? []
  if (!itens.length) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle className='flex items-center gap-2'><TriangleAlert className='size-4 text-destructive' aria-hidden='true' /> Falta dado fiscal</CardTitle>
        <CardDescription>
          {plural(itens.length, 'produto sem NCM ou origem', 'produtos sem NCM ou origem')}. Clique em Resolver, preencha e salve: a nota é emitida, a etiqueta imprime e a linha sai daqui.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className='divide-y rounded-lg border'>
          {itens.map((i) => (
            <li key={i.loja + i.produto.id} className='grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-sm'>
              {i.produto.imagem
                ? <img src={i.produto.imagem} alt='' className='size-10 rounded-md border object-cover' referrerPolicy='no-referrer' />
                : <span className='size-10 rounded-md border bg-muted' aria-hidden='true' />}
              <div className='min-w-0'>
                <p className='truncate font-medium' title={i.produto.nome}>{i.produto.nome}{i.produto.variacao ? ` (${i.produto.variacao})` : ''}</p>
                <p className='truncate text-xs text-muted-foreground' title={i.motivo}>
                  {i.loja} · {i.pedidos.length > 1 ? plural(i.pedidos.length, 'pedido parado', 'pedidos parados') : `pedido ${i.pedidos[0]}`}
                </p>
              </div>
              <Button size='sm' disabled={!i.produto.url} onClick={() => window.open(i.produto.url, '_blank', 'noopener')}>
                Resolver <ExternalLink aria-hidden='true' />
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
