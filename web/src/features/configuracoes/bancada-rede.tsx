// Configurações > Bancada na rede (07/12/2026): a bancada de vídeo roda em outro computador e busca aqui o lote do
// dia. Desligada até o dono ligar; escuta só no IP da rede local do Mac; cada pessoa entra com usuário e senha
// cadastrados aqui (a senha nunca é guardada em texto, só o hash).
// 17/12/2026: dois jeitos de montar (neste computador, só 127.0.0.1; ou outro da rede, que acha o Mac sozinho) e a
// credencial do Google ("App para computador"), enviada uma vez aqui e entregue às bancadas depois do login.
import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Cloud, Eye, EyeOff, FileUp, KeyRound, Laptop, MonitorSmartphone, Network, Trash2, UserPlus, Wifi, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import { dataHora } from '@/lib/formato'
import { api } from '@/lib/ponte'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'

type Usuario = { usuario: string; nome: string; ativo: boolean; criadoEm: number; visto: { quando: number; ip: string; bancada?: string } | null }
type Estado = {
  ligado: boolean; porta: number; endereco: string; ipRede: string; erro: string; usuarios: Usuario[]
  modo: 'rede' | 'local'; nome: string; google: { final: string } | null
}

const MODOS = [
  { id: 'local' as const, Icone: Laptop, titulo: 'Neste computador', texto: 'A bancada roda aqui mesmo. Nada fica aberto na rede.' },
  { id: 'rede' as const, Icone: Network, titulo: 'Em outro computador da rede', texto: 'A bancada acha este computador sozinha, na mesma rede Wi-Fi ou cabo.' },
]

function CartaoModo({ modo, atual, desabilitado, aoEscolher }: {
  modo: (typeof MODOS)[number]; atual: boolean; desabilitado: boolean; aoEscolher: () => void
}) {
  const { Icone } = modo
  return (
    <button type='button' role='radio' aria-checked={atual} disabled={desabilitado || atual} onClick={aoEscolher}
      className={`grid h-full grid-cols-[40px_1fr] items-start gap-3 rounded-lg border p-4 text-left transition-colors disabled:cursor-default ${atual ? 'border-foreground ring-1 ring-foreground' : 'hover:bg-muted/50'}`}>
      <span className='flex size-10 items-center justify-center rounded-md bg-muted'><Icone className='size-5' aria-hidden='true' /></span>
      <span className='grid gap-1'>
        <span className='flex flex-wrap items-center gap-2 font-medium'>{modo.titulo}{atual && <Badge>Em uso</Badge>}</span>
        <span className='text-xs text-muted-foreground'>{modo.texto}</span>
      </span>
    </button>
  )
}

function SecaoGoogle({ data, salvar }: { data: Estado; salvar: (b: Record<string, unknown>) => void }) {
  const arquivo = useRef<HTMLInputElement>(null)
  const [remover, setRemover] = useState(false)
  async function enviar(f: File | undefined) {
    if (!f) return
    if (f.size > 20000) { toast.error('Esse arquivo não é a credencial (grande demais).'); return }
    salvar({ googleCliente: await f.text() })
    if (arquivo.current) arquivo.current.value = ''
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className='flex items-center gap-2'><Cloud className='size-5 text-muted-foreground' aria-hidden='true' /> Conta do Google (vídeos no Drive)</CardTitle>
        <CardDescription>Envie aqui, uma vez, a credencial do Google da loja. Cada bancada recebe sozinha e mostra o botão "Fazer login com o Google".</CardDescription>
      </CardHeader>
      <CardContent className='grid gap-4'>
        <div className='flex flex-wrap items-center justify-between gap-4 rounded-lg border p-4'>
          <div className='min-w-0'>
            <p className='text-xs text-muted-foreground'>Credencial</p>
            <p className='mt-1 flex items-center gap-2 text-base font-semibold'>
              {data.google ? <>Enviada <Badge variant='secondary'>final {data.google.final}</Badge></> : 'Ainda não enviada'}
            </p>
          </div>
          <div className='flex flex-wrap gap-2'>
            <input ref={arquivo} type='file' accept='application/json,.json' className='hidden' onChange={(e) => enviar(e.target.files?.[0])} />
            <Button size='sm' onClick={() => arquivo.current?.click()}><FileUp className='size-4' aria-hidden='true' /> {data.google ? 'Trocar arquivo' : 'Enviar arquivo da credencial'}</Button>
            {data.google && <Button size='sm' variant='outline' onClick={() => setRemover(true)}><Trash2 className='size-4' aria-hidden='true' /> Remover</Button>}
          </div>
        </div>
        <Collapsible>
          <CollapsibleTrigger className='group flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground'>
            <ChevronDown className='size-4 transition-transform group-data-[state=open]:rotate-180' aria-hidden='true' /> Como criar a credencial no Google (uma vez)
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ol className='mt-3 grid list-decimal gap-1.5 ps-5 text-sm text-muted-foreground'>
              <li>Em console.cloud.google.com, com a conta da loja, crie um projeto e ative a Google Drive API.</li>
              <li>Tela de consentimento: tipo Externo, escopo só drive.file. Depois clique em Publicar o app (Em produção); em Teste o login cai a cada 7 dias.</li>
              <li>Credenciais &gt; Criar ID do cliente OAuth &gt; tipo App para computador. Baixe o arquivo JSON.</li>
              <li>Envie esse arquivo aqui. Ele fica só neste computador, fora de qualquer pasta compartilhada.</li>
            </ol>
          </CollapsibleContent>
        </Collapsible>
      </CardContent>
      <AlertDialog open={remover} onOpenChange={setRemover}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover a credencial do Google?</AlertDialogTitle>
            <AlertDialogDescription>Bancadas que já entraram na conta continuam enviando. Uma bancada nova não consegue fazer login até enviar outra credencial.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => salvar({ googleCliente: null })}>Remover</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

function CampoSenha({ id, valor, aoMudar }: { id: string; valor: string; aoMudar: (v: string) => void }) {
  const [ver, setVer] = useState(false)
  return (
    <div className='relative'>
      <Input id={id} type={ver ? 'text' : 'password'} autoComplete='new-password' value={valor} onChange={(e) => aoMudar(e.target.value)} className='pe-10' />
      <button type='button' onClick={() => setVer(!ver)} aria-label={ver ? 'Esconder senha' : 'Mostrar senha'}
        className='absolute inset-y-0 end-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground'>
        {ver ? <EyeOff className='size-4' aria-hidden='true' /> : <Eye className='size-4' aria-hidden='true' />}
      </button>
    </div>
  )
}

function DialogoUsuario({ alvo, aoFechar, aoSalvar, salvando }: {
  alvo: Usuario | 'novo' | null; aoFechar: () => void; aoSalvar: (b: Record<string, unknown>) => void; salvando: boolean
}) {
  const novo = alvo === 'novo'
  const [usuario, setUsuario] = useState('')
  const [nome, setNome] = useState('')
  const [senha, setSenha] = useState('')
  const [confirma, setConfirma] = useState('')
  const nomeOk = !novo || /^[a-z0-9._-]{3,32}$/.test(usuario)
  const senhaOk = senha.length >= 8 && senha === confirma
  return (
    <Dialog open={alvo !== null} onOpenChange={(v) => { if (!v) aoFechar() }}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>{novo ? 'Cadastrar quem embala' : `Trocar a senha de ${typeof alvo === 'object' && alvo ? alvo.usuario : ''}`}</DialogTitle>
          <DialogDescription>A pessoa usa este usuário e senha para entrar na bancada. O vídeo registra quem embalou.</DialogDescription>
        </DialogHeader>
        <form className='grid gap-4' onSubmit={(e) => {
          e.preventDefault()
          if (!nomeOk || !senhaOk) return
          aoSalvar(novo ? { usuario, nome, senha } : { usuario: (alvo as Usuario).usuario, senha })
        }}>
          {novo && (
            <>
              <div className='grid gap-1.5'>
                <Label htmlFor='bu-usuario'>Usuário</Label>
                <Input id='bu-usuario' autoComplete='off' value={usuario} onChange={(e) => setUsuario(e.target.value.toLowerCase().trim())} placeholder='ex.: ana' />
                <p className='text-xs text-muted-foreground'>3 a 32 letras minúsculas, números, ponto ou hífen.</p>
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='bu-nome'>Nome</Label>
                <Input id='bu-nome' value={nome} onChange={(e) => setNome(e.target.value)} placeholder='ex.: Ana Souza' />
              </div>
            </>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='bu-senha'>Senha</Label>
            <CampoSenha id='bu-senha' valor={senha} aoMudar={setSenha} />
            <p className='text-xs text-muted-foreground'>Pelo menos 8 caracteres.</p>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='bu-confirma'>Repita a senha</Label>
            <CampoSenha id='bu-confirma' valor={confirma} aoMudar={setConfirma} />
            {confirma && senha !== confirma && <p className='text-xs text-destructive'>As senhas não são iguais.</p>}
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={aoFechar}>Cancelar</Button>
            <Button type='submit' disabled={!nomeOk || !senhaOk || salvando}>{salvando ? 'Salvando...' : 'Salvar'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function SecaoBancadaRede() {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['bancada-rede'], queryFn: () => api<Estado>('/api/bancada-rede'), refetchInterval: 10000 })
  const [dialogo, setDialogo] = useState<Usuario | 'novo' | null>(null)
  const salvar = useMutation({
    mutationFn: (b: Record<string, unknown>) => api<Estado>('/api/bancada-rede', b),
    onSuccess: (e) => { qc.setQueryData(['bancada-rede'], e); setDialogo(null); toast.success('Salvo') },
    onError: (e) => toast.error((e as Error).message),
  })
  if (!data) return <Skeleton className='h-64 w-full' />
  const ativos = data.usuarios.filter((u) => u.ativo).length
  return (
    <div className='grid gap-6'>
      <Card>
        <CardHeader>
          <CardTitle className='flex items-center gap-2'><MonitorSmartphone className='size-5 text-muted-foreground' aria-hidden='true' /> Bancada na rede</CardTitle>
          <CardDescription>A bancada de vídeo busca aqui o lote do dia (comprador, pedido e itens) e avisa o que já foi embalado.</CardDescription>
        </CardHeader>
        <CardContent className='grid gap-4'>
          <div role='radiogroup' aria-label='Onde fica a bancada' className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
            {MODOS.map((m) => (
              <CartaoModo key={m.id} modo={m} atual={data.modo === m.id} desabilitado={salvar.isPending} aoEscolher={() => salvar.mutate({ modo: m.id })} />
            ))}
          </div>
          <div className='flex items-center justify-between gap-4 rounded-lg border p-4'>
            <div className='min-w-0'>
              <Label htmlFor='br-ligado' className='text-sm font-medium'>Deixar a bancada buscar o lote</Label>
              <p className='mt-0.5 text-xs text-muted-foreground'>{data.modo === 'local' ? 'Só neste computador (127.0.0.1) e só com usuário e senha.' : 'Só na rede local e só com usuário e senha.'} Desligado, nenhuma porta fica aberta.</p>
            </div>
            <Switch id='br-ligado' checked={data.ligado} disabled={salvar.isPending || (!data.ligado && ativos === 0)}
              onCheckedChange={(v) => salvar.mutate({ ligado: v })} />
          </div>
          {!data.ligado && ativos === 0 && <p className='text-xs text-muted-foreground'>Cadastre pelo menos uma pessoa antes de ligar.</p>}
          {data.erro && <Alert variant='destructive'><WifiOff className='size-4' aria-hidden='true' /><AlertDescription>{data.erro}</AlertDescription></Alert>}
          <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
            <div className='rounded-lg border p-4'>
              <p className='text-xs text-muted-foreground'>{data.modo === 'local' ? 'Endereço (a bancada usa sozinha)' : `A bancada acha "${data.nome}" sozinha; se não achar, use`}</p>
              <p className='mt-1 font-mono text-base font-semibold tabular-nums'>{data.endereco || (data.modo === 'local' ? `http://127.0.0.1:${data.porta}` : data.ipRede ? `http://${data.ipRede}:${data.porta}` : 'sem rede local')}</p>
            </div>
            <div className='rounded-lg border p-4'>
              <p className='text-xs text-muted-foreground'>Situação</p>
              <p className='mt-1 flex items-center gap-2 text-base font-semibold'>
                {data.endereco ? <><Wifi className='size-4 text-emerald-600' aria-hidden='true' /> Ligada</> : <><WifiOff className='size-4 text-muted-foreground' aria-hidden='true' /> Desligada</>}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <SecaoGoogle data={data} salvar={(b) => salvar.mutate(b)} />

      <Card>
        <CardHeader className='flex flex-row items-start justify-between gap-4'>
          <div>
            <CardTitle>Quem embala</CardTitle>
            <CardDescription>Usuário e senha de cada pessoa. A senha fica guardada só como código (hash), nunca em texto.</CardDescription>
          </div>
          <Button size='sm' onClick={() => setDialogo('novo')}><UserPlus className='size-4' aria-hidden='true' /> Cadastrar</Button>
        </CardHeader>
        <CardContent>
          {!data.usuarios.length ? <p className='py-6 text-center text-sm text-muted-foreground'>Ninguém cadastrado ainda.</p> : (
            <ul className='divide-y rounded-lg border'>
              {data.usuarios.map((u) => (
                <li key={u.usuario} className='flex flex-wrap items-center justify-between gap-3 px-4 py-3'>
                  <div className='min-w-0'>
                    <p className='flex items-center gap-2 font-medium'>{u.nome || u.usuario}
                      <Badge variant={u.ativo ? 'secondary' : 'outline'}>{u.ativo ? 'Ativo' : 'Desativado'}</Badge>
                    </p>
                    <p className='text-xs text-muted-foreground'>
                      {u.usuario} · {u.visto ? `última vez ${dataHora(new Date(u.visto.quando).toISOString())} (${u.visto.ip})` : 'ainda não entrou'}
                    </p>
                  </div>
                  <div className='flex flex-wrap gap-2'>
                    <Button size='sm' variant='outline' onClick={() => setDialogo(u)}><KeyRound className='size-4' aria-hidden='true' /> Trocar senha</Button>
                    <Button size='sm' variant='outline' disabled={salvar.isPending} onClick={() => salvar.mutate({ usuario: u.usuario, ativo: !u.ativo })}>
                      {u.ativo ? 'Desativar' : 'Ativar'}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <DialogoUsuario key={dialogo === null ? 'f' : dialogo === 'novo' ? 'n' : dialogo.usuario} alvo={dialogo} aoFechar={() => setDialogo(null)} aoSalvar={(b) => salvar.mutate(b)} salvando={salvar.isPending} />
    </div>
  )
}
