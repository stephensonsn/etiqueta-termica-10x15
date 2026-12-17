// Impressora > Outro computador da casa (17/12/2026). Para quem não está com a térmica: as etiquetas vão pela
// rede para o computador que está com ela (ex.: o Mac com a térmica no Bluetooth) e saem lá.
// Pareia uma vez com usuário e senha cadastrados lá (a senha só passa, não fica guardada aqui).
// Fora da rede ou com o outro desligado, a etiqueta fica na Fila com o motivo, para baixar em PDF ou sair depois.
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, Monitor, Search, Unplug, Wifi, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import { dataHora } from '@/lib/formato'
import { api } from '@/lib/ponte'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

type Computador = { host: string; porta: number; nome: string }
type EstadoRede = { ativo: boolean; vivo: boolean; motivo: string; computador: (Computador & { usuario: string; pareadoEm: number }) | null }

export function SecaoOutroComputador({ tipoAtual, voltarPara }: { tipoAtual: string; voltarPara: 'ble' | 'usb' }) {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['impressao-rede'], queryFn: () => api<EstadoRede>('/api/impressao-rede'), refetchInterval: 15000 })
  const [achados, setAchados] = useState<Computador[] | null>(null)
  const [alvo, setAlvo] = useState<Computador | null>(null)
  const [manual, setManual] = useState('')
  const [usuario, setUsuario] = useState('')
  const [senha, setSenha] = useState('')
  const [ver, setVer] = useState(false)
  const atualizar = (e?: EstadoRede) => { if (e) qc.setQueryData(['impressao-rede'], e); qc.invalidateQueries({ queryKey: ['estado'] }) }

  const procurar = useMutation({
    mutationFn: () => api<{ computadores: Computador[] }>('/api/impressao-rede/achar', {}),
    onSuccess: (r) => { setAchados(r.computadores); if (r.computadores.length === 1) setAlvo(r.computadores[0]); if (!r.computadores.length) toast.error('Nenhum computador com a impressora respondeu nesta rede.') },
    onError: (e) => toast.error((e as Error).message),
  })
  const parear = useMutation({
    mutationFn: () => api<EstadoRede>('/api/impressao-rede/parear', { host: alvo?.host ?? manual.trim(), porta: alvo?.porta ?? 9180, usuario, senha }),
    onSuccess: (e) => { setSenha(''); setAchados(null); setAlvo(null); atualizar(e); toast.success(`Pareado. As etiquetas daqui saem em ${e.computador?.nome}.`) },
    onError: (e) => toast.error((e as Error).message),
  })
  const usar = useMutation({
    mutationFn: (tipo: string) => api('/api/config', { conexao: { tipo } }),
    onSuccess: (_r, tipo) => { atualizar(); qc.invalidateQueries({ queryKey: ['impressao-rede'] }); toast.success(tipo === 'computador' ? 'Agora imprimindo no outro computador' : 'Voltou a imprimir na impressora deste computador') },
    onError: (e) => toast.error((e as Error).message),
  })
  const esquecer = useMutation({
    mutationFn: () => api<EstadoRede>('/api/impressao-rede/esquecer', {}),
    onSuccess: (e) => { atualizar(e); toast.success('Pareamento apagado deste computador') },
  })

  const pc = data?.computador
  const emUso = tipoAtual === 'computador'
  const podeEntrar = !!(alvo || /^\d{1,3}(\.\d{1,3}){3}$/.test(manual.trim())) && usuario.trim().length >= 3 && senha.length >= 8

  return (
    <section aria-labelledby='t-outro'>
      <h2 id='t-outro' className='mb-3 text-base font-semibold'>Outro computador da casa</h2>
      <Card className={cn('gap-4', emUso && 'border-primary/50 ring-1 ring-primary/30')}>
        <CardHeader className='flex flex-row items-start justify-between gap-3'>
          <div className='min-w-0'>
            <CardTitle className='flex items-center gap-2 text-sm'><Monitor className='size-4 text-muted-foreground' aria-hidden='true' /> Imprimir na impressora de outro computador</CardTitle>
            <CardDescription className='mt-1'>
              Para quando a impressora está ligada em outro computador da mesma rede Wi-Fi. Fora da rede, as etiquetas ficam na Fila: saem sozinhas quando ele responder no mesmo dia, ou você baixa em PDF.
            </CardDescription>
          </div>
          {emUso && <Badge className='bg-emerald-600 text-white'>Em uso</Badge>}
        </CardHeader>
        <CardContent className='grid gap-4'>
          {pc ? (
            <>
              <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
                <div className='rounded-lg border p-4'>
                  <p className='text-xs text-muted-foreground'>Pareado com</p>
                  <p className='mt-1 truncate text-base font-semibold'>{pc.nome}</p>
                  <p className='text-xs text-muted-foreground'>{pc.host} · {pc.usuario} · desde {dataHora(new Date(pc.pareadoEm).toISOString())}</p>
                </div>
                <div className='rounded-lg border p-4'>
                  <p className='text-xs text-muted-foreground'>Situação</p>
                  <p className='mt-1 flex items-center gap-2 text-base font-semibold'>
                    {data?.vivo ? <><Wifi className='size-4 text-emerald-600' aria-hidden='true' /> Respondendo</> : <><WifiOff className='size-4 text-amber-600' aria-hidden='true' /> Fora do ar</>}
                  </p>
                  {!data?.vivo && data?.motivo && <p className='text-xs text-muted-foreground'>{data.motivo}</p>}
                </div>
              </div>
              <div className='flex flex-wrap gap-2'>
                {emUso
                  ? <Button size='sm' variant='outline' disabled={usar.isPending} onClick={() => usar.mutate(voltarPara)}>Voltar a imprimir neste computador</Button>
                  : <Button size='sm' disabled={usar.isPending} onClick={() => usar.mutate('computador')}>Usar {pc.nome}</Button>}
                <Button size='sm' variant='ghost' disabled={esquecer.isPending} onClick={() => esquecer.mutate()}><Unplug className='size-4' aria-hidden='true' /> Esquecer pareamento</Button>
              </div>
            </>
          ) : (
            <>
              <ol className='grid gap-1 text-sm text-muted-foreground'>
                <li>1. No computador da impressora: Configurações, Bancada na rede. Modo "Em outro computador da rede", ligado, com "Receber impressões" ligado.</li>
                <li>2. Lá, cadastre uma pessoa e marque "Pode imprimir aqui".</li>
                <li>3. Aqui: procure, escolha o computador e entre com esse usuário e senha.</li>
              </ol>
              <div className='flex flex-wrap items-center gap-2'>
                <Button size='sm' variant='outline' disabled={procurar.isPending} onClick={() => procurar.mutate()}>
                  <Search className='size-4' aria-hidden='true' /> {procurar.isPending ? 'Procurando na rede…' : 'Procurar na rede'}
                </Button>
                {achados?.map((c) => (
                  <Button key={c.host} size='sm' variant={alvo?.host === c.host ? 'default' : 'outline'} aria-pressed={alvo?.host === c.host} onClick={() => setAlvo(c)}>
                    {c.nome} <span className='font-mono text-xs opacity-70'>{c.host}</span>
                  </Button>
                ))}
              </div>
              <form className='grid grid-cols-1 gap-3 sm:grid-cols-3' onSubmit={(ev) => { ev.preventDefault(); if (podeEntrar) parear.mutate() }}>
                {!alvo && (
                  <div className='grid gap-1.5 sm:col-span-3'>
                    <Label htmlFor='or-ip'>Ou digite o IP do computador da impressora</Label>
                    <Input id='or-ip' inputMode='decimal' placeholder='192.168.0.20' value={manual} onChange={(e) => setManual(e.target.value)} />
                  </div>
                )}
                <div className='grid gap-1.5'>
                  <Label htmlFor='or-usuario'>Usuário</Label>
                  <Input id='or-usuario' autoComplete='username' value={usuario} onChange={(e) => setUsuario(e.target.value)} />
                </div>
                <div className='grid gap-1.5'>
                  <Label htmlFor='or-senha'>Senha</Label>
                  <div className='relative'>
                    <Input id='or-senha' type={ver ? 'text' : 'password'} autoComplete='current-password' className='pe-9' value={senha} onChange={(e) => setSenha(e.target.value)} />
                    <button type='button' className='absolute end-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground' aria-label={ver ? 'Esconder senha' : 'Mostrar senha'} onClick={() => setVer((v) => !v)}>
                      {ver ? <EyeOff className='size-4' aria-hidden='true' /> : <Eye className='size-4' aria-hidden='true' />}
                    </button>
                  </div>
                </div>
                <div className='grid content-end'>
                  <Button type='submit' disabled={!podeEntrar || parear.isPending}>{parear.isPending ? 'Pareando…' : 'Parear'}</Button>
                </div>
              </form>
            </>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
