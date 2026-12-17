// Configurações > Bancada na rede (07/12/2026): a bancada de vídeo roda em outro computador e busca aqui o lote do
// dia. Desligada até o dono ligar; escuta só no IP da rede local do Mac; cada pessoa entra com usuário e senha
// cadastrados aqui (a senha nunca é guardada em texto, só o hash).
// 17/12/2026: dois jeitos de montar (neste computador, só 127.0.0.1; ou outro da rede, que acha o Mac sozinho) e a
// credencial do Google ("App para computador"), enviada uma vez aqui e entregue às bancadas depois do login.
// 17/12/2026: "receber impressões": outro computador da casa (pareado por uma pessoa marcada "pode imprimir aqui")
// manda as etiquetas e elas saem na impressora deste.
// 17/12/2026 (0.5.10): e-mail de cada pessoa e o Resend, para a bancada ter "Esqueci a senha" com código.
import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Cloud, Printer, Eye, EyeOff, FileUp, KeyRound, Laptop, Mail, MonitorSmartphone, Network, Send, Trash2, UserPlus, Wifi, WifiOff } from 'lucide-react'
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

type Aparelho = { id: string; nome: string; criadoEm: number; vistoEm: number }
type Usuario = { usuario: string; nome: string; email: string; ativo: boolean; podeImprimir?: boolean; aparelhos?: Aparelho[]; criadoEm: number; visto: { quando: number; ip: string; bancada?: string } | null }
type Estado = {
  ligado: boolean; receberImpressoes?: boolean; porta: number; endereco: string; ipRede: string; erro: string; usuarios: Usuario[]
  modo: 'rede' | 'local'; nome: string; google: { final: string } | null; resend: { final: string; remetente: string } | null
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
              <li>Em console.cloud.google.com, com a conta da loja (a dona do Drive), crie um projeto e ative a Google Drive API.</li>
              <li>Tela de consentimento: se a conta for de empresa (Google Workspace), tipo Interno e pronto. Se for Gmail, tipo Externo, escopo só drive.file e depois Publicar o app (Em produção); em Teste o login cai a cada 7 dias.</li>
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

const emailOk = (s: string) => /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[^\s@<>]{2,}$/.test(s)

function SecaoResend({ data, salvar, salvando }: { data: Estado; salvar: (b: Record<string, unknown>) => void; salvando: boolean }) {
  const [chave, setChave] = useState('')
  const [remetente, setRemetente] = useState(data.resend?.remetente || '')
  const [teste, setTeste] = useState('')
  const [remover, setRemover] = useState(false)
  const chaveOk = /^re_[A-Za-z0-9_]{8,}$/.test(chave) || (!chave && !!data.resend)
  const remOk = emailOk((/<([^<>]+)>\s*$/.exec(remetente)?.[1] || remetente).trim())
  const semEmail = data.usuarios.filter((u) => u.ativo && !u.email).length
  return (
    <Card>
      <CardHeader>
        <CardTitle className='flex items-center gap-2'><Mail className='size-5 text-muted-foreground' aria-hidden='true' /> E-mail de recuperação de senha</CardTitle>
        <CardDescription>Com isto, a bancada mostra "Esqueci a senha": a pessoa recebe um código de 6 dígitos no e-mail dela e cria a senha nova ali mesmo.</CardDescription>
      </CardHeader>
      <CardContent className='grid gap-4'>
        <div className='flex flex-wrap items-center justify-between gap-4 rounded-lg border p-4'>
          <div className='min-w-0'>
            <p className='text-xs text-muted-foreground'>Resend</p>
            <p className='mt-1 flex flex-wrap items-center gap-2 text-base font-semibold'>
              {data.resend ? <>Configurado <Badge variant='secondary'>chave final {data.resend.final}</Badge></> : 'Não configurado: só o administrador troca a senha'}
            </p>
            {data.resend && <p className='mt-0.5 truncate text-xs text-muted-foreground'>Remetente: {data.resend.remetente}</p>}
          </div>
          {data.resend && <Button size='sm' variant='outline' onClick={() => setRemover(true)}><Trash2 className='size-4' aria-hidden='true' /> Remover</Button>}
        </div>
        <form className='grid grid-cols-1 gap-4 sm:grid-cols-2' onSubmit={(e) => {
          e.preventDefault()
          if (!chaveOk || !remOk) return
          salvar({ resend: { chave, remetente } }); setChave('')
        }}>
          <div className='grid content-start gap-1.5'>
            <Label htmlFor='rs-chave'>Chave da API</Label>
            <CampoSenha id='rs-chave' valor={chave} aoMudar={(v) => setChave(v.trim())} />
            {chave && !chaveOk ? <p className='text-xs text-destructive'>A chave do Resend começa com re_.</p>
              : <p className='text-xs text-muted-foreground'>{data.resend ? 'Vazio mantém a chave atual.' : 'Começa com re_.'}</p>}
          </div>
          <div className='grid content-start gap-1.5'>
            <Label htmlFor='rs-rem'>Remetente</Label>
            <Input id='rs-rem' value={remetente} onChange={(e) => setRemetente(e.target.value)} placeholder='Bancada <nao-responda@seudominio.com.br>' />
            {remetente && !remOk ? <p className='text-xs text-destructive'>Use um e-mail, ou Nome &lt;e-mail&gt;.</p>
              : <p className='text-xs text-muted-foreground'>De um domínio verificado no Resend.</p>}
          </div>
          <div className='sm:col-span-2'>
            <Button type='submit' size='sm' disabled={!chaveOk || !remOk || salvando || (!chave && remetente === data.resend?.remetente)}>Salvar</Button>
          </div>
        </form>
        {data.resend && (
          <form className='flex flex-wrap items-end gap-2' onSubmit={(e) => { e.preventDefault(); if (emailOk(teste)) salvar({ resendTeste: teste }) }}>
            <div className='grid min-w-0 flex-1 basis-60 gap-1.5'>
              <Label htmlFor='rs-teste'>Mandar um e-mail de teste para</Label>
              <Input id='rs-teste' type='email' value={teste} onChange={(e) => setTeste(e.target.value.trim())} placeholder='seu@email.com' />
            </div>
            <Button type='submit' size='sm' variant='outline' className='h-9' disabled={!emailOk(teste) || salvando}><Send className='size-4' aria-hidden='true' /> Enviar teste</Button>
          </form>
        )}
        {data.resend && semEmail > 0 && <p className='text-xs text-muted-foreground'>{semEmail === 1 ? '1 pessoa ativa está' : `${semEmail} pessoas ativas estão`} sem e-mail: só recupera a senha pelo administrador. Use "Senha e e-mail" na lista abaixo.</p>}
        <Collapsible>
          <CollapsibleTrigger className='group flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground'>
            <ChevronDown className='size-4 transition-transform group-data-[state=open]:rotate-180' aria-hidden='true' /> Onde pegar a chave e o remetente
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ol className='mt-3 grid list-decimal gap-1.5 ps-5 text-sm text-muted-foreground'>
              <li>Em resend.com, entre em API Keys e crie uma chave com permissão só de envio (Sending access).</li>
              <li>O remetente precisa ser de um domínio verificado em Domains, no Resend.</li>
              <li>A chave fica só neste computador. O painel mostra apenas o final dela.</li>
            </ol>
          </CollapsibleContent>
        </Collapsible>
      </CardContent>
      <AlertDialog open={remover} onOpenChange={setRemover}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover o e-mail de recuperação?</AlertDialogTitle>
            <AlertDialogDescription>A bancada deixa de enviar códigos. Quem esquecer a senha vai precisar que o administrador troque aqui no painel.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => { salvar({ resend: null }); setRemetente('') }}>Remover</AlertDialogAction>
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
  const [email, setEmail] = useState(typeof alvo === 'object' && alvo ? alvo.email || '' : '')
  const [senha, setSenha] = useState('')
  const [confirma, setConfirma] = useState('')
  const nomeOk = !novo || /^[a-z0-9._-]{3,32}$/.test(usuario)
  const mailOk = !email || emailOk(email)
  const senhaOk = (!novo && !senha && !confirma) || (senha.length >= 8 && senha === confirma)
  return (
    <Dialog open={alvo !== null} onOpenChange={(v) => { if (!v) aoFechar() }}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>{novo ? 'Cadastrar quem embala' : `Senha e e-mail de ${typeof alvo === 'object' && alvo ? alvo.usuario : ''}`}</DialogTitle>
          <DialogDescription>A pessoa usa este usuário e senha para entrar na bancada. O vídeo registra quem embalou.</DialogDescription>
        </DialogHeader>
        <form className='grid gap-4' onSubmit={(e) => {
          e.preventDefault()
          if (!nomeOk || !senhaOk || !mailOk) return
          aoSalvar(novo ? { usuario, nome, email, senha } : { usuario: (alvo as Usuario).usuario, email, ...(senha ? { senha } : {}) })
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
            <Label htmlFor='bu-email'>E-mail <span className='font-normal text-muted-foreground'>(opcional)</span></Label>
            <Input id='bu-email' type='email' autoComplete='off' value={email} onChange={(e) => setEmail(e.target.value.trim())} placeholder='ex.: ana@email.com' />
            {email && !mailOk ? <p className='text-xs text-destructive'>E-mail inválido.</p> : <p className='text-xs text-muted-foreground'>Para receber o código de "Esqueci a senha" na bancada.</p>}
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='bu-senha'>{novo ? 'Senha' : 'Senha nova'} {!novo && <span className='font-normal text-muted-foreground'>(vazio mantém a atual)</span>}</Label>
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
            <Button type='submit' disabled={!nomeOk || !senhaOk || !mailOk || salvando}>{salvando ? 'Salvando...' : 'Salvar'}</Button>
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
    onSuccess: (e, b) => { qc.setQueryData(['bancada-rede'], e); setDialogo(null); toast.success(b.resendTeste ? 'E-mail de teste enviado' : 'Salvo') },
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
          <div className='flex items-center justify-between gap-4 rounded-lg border p-4'>
            <div className='min-w-0'>
              <Label htmlFor='br-imprimir' className='flex items-center gap-2 text-sm font-medium'><Printer className='size-4 text-muted-foreground' aria-hidden='true' /> Receber impressões de outros computadores da casa</Label>
              <p className='mt-0.5 text-xs text-muted-foreground'>
                {data.modo === 'local' ? 'Precisa do modo "Em outro computador da rede".' : 'As etiquetas de outro computador saem na impressora deste.'} Só para quem estiver marcado como "pode imprimir aqui".
              </p>
            </div>
            <Switch id='br-imprimir' checked={!!data.receberImpressoes} disabled={salvar.isPending} onCheckedChange={(v) => salvar.mutate({ receberImpressoes: v })} />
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

      <SecaoResend key={data.resend?.remetente || 'sem'} data={data} salvar={(b) => salvar.mutate(b)} salvando={salvar.isPending} />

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
                    {u.podeImprimir && (
                      <p className='text-xs text-muted-foreground'>
                        {u.aparelhos?.length ? <>Imprime daqui: {u.aparelhos.map((a, i) => (
                          <span key={a.id}>{i ? ', ' : ''}{a.nome} ({a.vistoEm ? `última vez ${dataHora(new Date(a.vistoEm).toISOString())}` : 'ainda não mandou'}){' '}
                            <button type='button' className='underline underline-offset-2 hover:text-foreground' disabled={salvar.isPending}
                              onClick={() => salvar.mutate({ usuario: u.usuario, removerAparelho: a.id })}>remover</button>
                          </span>))}</> : 'Pode imprimir aqui: nenhum computador pareado ainda.'}
                      </p>
                    )}
                    <p className='text-xs text-muted-foreground'>
                      {u.usuario} · {u.email || 'sem e-mail'} · {u.visto ? `última vez ${dataHora(new Date(u.visto.quando).toISOString())} (${u.visto.ip})` : 'ainda não entrou'}
                    </p>
                  </div>
                  <div className='flex flex-wrap gap-2'>
                    <Button size='sm' variant='outline' onClick={() => setDialogo(u)}><KeyRound className='size-4' aria-hidden='true' /> Senha e e-mail</Button>
                    <Button size='sm' variant={u.podeImprimir ? 'secondary' : 'outline'} aria-pressed={!!u.podeImprimir} disabled={salvar.isPending} onClick={() => salvar.mutate({ usuario: u.usuario, podeImprimir: !u.podeImprimir })}>
                      <Printer className='size-4' aria-hidden='true' /> {u.podeImprimir ? 'Pode imprimir aqui' : 'Não imprime aqui'}
                    </Button>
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
