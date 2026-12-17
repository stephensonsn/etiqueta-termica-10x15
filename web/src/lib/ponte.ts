// Cliente da ponte local (127.0.0.1:9100). Todo POST leva o cabeçalho X-Ponte: a ponte recusa
// POST de página que não seja a dela (outro site não consegue mandar cabeçalho próprio sem CORS).
import { useQuery } from '@tanstack/react-query'

export type EstadoPedido = 'aguardando' | 'enviando' | 'impresso' | 'erro' | 'descartado'

export type EventoPedido = { quando: string; tipo: 'chegou' | 'impressa' | 'falhou' | 'descartada' | 'suspeita' | 'papel'; detalhe?: string }

export type Pedido = {
  jid: string
  id: string
  tipo: string
  origem: string
  hora: string
  estado: EstadoPedido
  erro?: string
  impressoes?: number
  rastreio?: string
  impressaEm?: string
  conferido?: boolean // a pessoa disse que saiu certo no papel
  suspeita?: string // sinal de problema logo depois do envio
  nome?: string // destinatário
  vendas?: string[] // números do pedido no marketplace
  comprador?: string // quem comprou (planilha da Separação ou lista de vendas do ML); a etiqueta traz quem recebe
  nick?: string // apelido do comprador no marketplace
  chaves?: string[] // pacote e rastreio da transportadora
  arquivo?: string
  repetir?: boolean
  eventos?: EventoPedido[]
}

export type Calib = {
  deslocXmm: number; deslocYmm: number; densidade: number; velocidade: number
  gapMm: number; offsetMm: number; faixaLinhas: number; crlfInicial: boolean
}

export type Conexao = { tipo: 'usb' | 'ble' | 'bluetooth' | 'rede' | string; bleNome?: string; host?: string; dispositivo?: string; portaRede?: number; fila?: string; uri?: string }

export type Config = {
  porta: number
  fila: string
  imprimir: 'direto' | 'conferir'
  modo: 'junto' | 'cheio'
  vigiarDownloads: boolean
  limparDownloads: boolean
  guardarHistorico: boolean
  historicoDias?: number
  configurado?: boolean
  atualizarSozinho?: boolean // Mac e Windows (17/12/2026); ausente = ligado
  calib: Calib
  conexao: Conexao
  ml?: { appId?: string; conectado?: boolean }
  mlEtiquetas?: { ligado: boolean; contas: string[] }
  automacao?: Automacao
}

// Impressão automática por loja (Configurações): chave geral + uma caixa por loja
export type Loja = 'mercadoLivre' | 'tiktok' | 'shopee'
export type Automacao = { ligado: boolean; lojas: Record<Loja, boolean>; alteradoEm?: number }

export type UsbPorta = { fila: string; nome: string; ligada: boolean; semFila?: boolean; uri?: string }

export type Estado = {
  config: Config
  limites: Record<string, [number, number]>
  bleVivo?: boolean
  bt?: number
  sistema?: 'windows' | 'mac' // ponte antiga não manda: trata como Mac
  conector?: { instalado: boolean; rodando: boolean }
  driver?: { instalado: boolean; modelos?: string[] }
  driverProprio?: boolean
  vigia?: { ativo: boolean; texto: string }
  fila: { ok: boolean; texto: string }
  conexoes: { usb: UsbPorta[]; bluetooth: { dispositivo: string; nome: string }[] }
  pedidos: Pedido[]
  log: string[]
  siteVisto?: number
}

export type Pendencia = { tipo: string; texto: string; envio?: string }

export class ErroPonte extends Error {}

export async function api<T = unknown>(caminho: string, corpo?: unknown): Promise<T> {
  let r: Response
  try {
    r = await fetch(caminho, corpo === undefined
      ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ponte': '1' }, body: JSON.stringify(corpo) })
  } catch {
    throw new ErroPonte('A ponte não respondeu. Confira se o programa de etiquetas está aberto.')
  }
  const tipo = r.headers.get('content-type') || ''
  const dados = tipo.includes('json') ? await r.json() : null
  if (!r.ok) throw new ErroPonte((dados && (dados.erro || dados.error)) || `A ponte recusou (${r.status}).`)
  return dados as T
}

export async function enviarArquivo(arquivo: File) {
  const r = await fetch('/api/zpl', { method: 'POST', headers: { 'X-Ponte': '1', 'X-Arquivo': encodeURIComponent(arquivo.name) }, body: arquivo })
  if (!r.ok) {
    const j = await r.json().catch(() => ({}))
    throw new ErroPonte(j.erro || 'A ponte não aceitou o arquivo.')
  }
}

export const useEstado = () =>
  useQuery({ queryKey: ['estado'], queryFn: () => api<Estado>('/api/estado'), refetchInterval: 2000, staleTime: 1000 })

export const usePendencias = () =>
  useQuery({ queryKey: ['pendencias'], queryFn: () => api<{ pendencias: Pendencia[] }>('/api/pendencias'), refetchInterval: 15000 })

// ---------- Separação (app Python da pasta separacao/, repassado pela ponte) ----------
export type ItemSeparacao = {
  final?: string
  id: string
  group: string
  channel: string
  order: string
  package: string
  buyer: string
  comprador?: string // quem comprou; buyer é o nome da planilha (no TikTok, quem recebe)
  nick?: string
  recebe?: string // nome de quem recebe, lido da etiqueta impressa
  code: string
  tracking: string
  title: string
  sku: string
  product_id: string
  variation: string
  quantity: number
  status: string
  ship_date?: string
  ship_late?: boolean
  ship_text?: string
  ship_hour?: string // hora limite do prazo ("16:00"), lida da etiqueta ou da planilha
  avulsa?: boolean // entrou pela etiqueta impressa, sem pedido em planilha (produto: conferir na etiqueta)
  impressa?: boolean // a etiqueta já saiu na ponte: vai hoje, mesmo com prazo futuro
  enviado?: number
  enviado_status?: string // status da planilha que deu o pacote como saído ("A caminho", "Entregue") // saiu da fila da loja hoje (epoch s): fica no lote até o fim do dia
}
// embalagem calculada por pacote (separacao/embalagem.py): envelope cadastrado, caixa (cadastrada ou no tamanho
// calculado, com medidas) ou "?" com os produtos sem medida
export type FaltaMedida = { chave: string; titulo: string; sku: string; peso?: number | null; quantidade?: number; anuncio?: string }
export type EmbalagemPacote =
  | { numero: number | null; sigla: string; tipo: 'envelope' | 'caixa'; nome: string; volumes: number; peso: number | null; medidas?: number[]; faltam?: undefined }
  | { numero: null; faltam: FaltaMedida[] }
export type Embalagem = {
  numero: number; sigla: string; tipo: 'envelope' | 'caixa'; nome: string; medidas: number[]; peso_max: number | null
  // imagem (data URL): a que já vem (envelopes P, M, G e caixa) ou a enviada por vocês; sigla_por_cima = imagem sem letra
  imagem?: string | null; imagem_propria?: boolean; sigla_por_cima?: boolean
}
export type QuandoNaoCabe = 'caixa' | 'maior'
// regra por produto: nome com estas palavras -> até `ate` unidades vai na embalagem `embalagem`
export type RegraEmbalagem = { palavras: string; ate: number; embalagem: number; valida?: boolean }
export type CadastroEmbalagens = { embalagens: Embalagem[]; quando_nao_cabe: QuandoNaoCabe; imagem_caixa?: string | null; regras?: RegraEmbalagem[] }
export type EstadoSeparacao = { items: ItemSeparacao[]; files: string[]; warnings: string[]; embalagens?: Record<string, EmbalagemPacote>; modalidades?: Record<string, 'Flex' | 'Turbo'> }

export const useSeparacao = () =>
  useQuery({ queryKey: ['separacao'], queryFn: () => api<EstadoSeparacao>('/api/separacao/state'), refetchInterval: 5000 })

export const useEmbalagens = () =>
  useQuery({ queryKey: ['embalagens'], queryFn: () => api<CadastroEmbalagens>('/api/separacao/embalagens', {}), staleTime: 60000 })
export const salvarEmbalagens = (lista: Embalagem[], quando_nao_cabe: QuandoNaoCabe, regras?: RegraEmbalagem[]) =>
  api<CadastroEmbalagens>('/api/separacao/embalagens', {
    lista: lista.map(({ numero, sigla, tipo, nome, medidas, peso_max }) => ({ numero, sigla, tipo, nome, medidas, peso_max })),
    quando_nao_cabe,
    ...(regras ? { regras: regras.map(({ palavras, ate, embalagem }) => ({ palavras, ate, embalagem })) } : {}),
  })
// imagem própria da embalagem (PNG em data URL); null volta para a imagem que já vem
export const enviarImagemEmbalagem = (numero: number, png: string | null) =>
  api<CadastroEmbalagens>('/api/separacao/imagem', { numero, png })
// "foi nesta embalagem": vale até a quantidade que coube; acima disso o cálculo sobe de envelope
export const informarEmbalagemUsada = (chave: string, embalagem: number, qtd: number, nome: string) =>
  api<EstadoSeparacao>('/api/separacao/medida', { chave, embalagem, qtd, nome })
// medida feita por vocês: comprimento, largura e altura de 1 unidade (cm) e o peso (kg), se souber
export const informarMedida = (chave: string, medidas: [number, number, number], peso: number | null, nome: string) =>
  api<EstadoSeparacao>('/api/separacao/medida', { chave, medidas, peso, nome })

// ---------- impressora de folha (checklist A4) ----------
export type Folha = { filas: string[]; escolhida: string }
export const useFolha = () => useQuery({ queryKey: ['folha'], queryFn: () => api<Folha>('/api/folha/impressoras'), refetchInterval: 60000 })
export const nomeImpressora = (f: string) => f.replace(/__.*$/, '').replace(/_\d+$/, '').replace(/_/g, ' ').trim()

// ---------- arquivos fixos (cartinha da loja) na impressora de folha ----------
export type ArquivoFixo = { id: string; nome: string; arquivo: string; tipo: string; bytes: number; em: string; usadoEm: string[] }
export type Canal = 'ml' | 'tiktok'
export type Papel = 'A4' | '10x15' | 'A6'
export type AcaoArquivo = { tipo: 'arquivo'; arquivo: string; copias: { modo: 'por_etiqueta' | 'fixo'; n: number }; fila: string; qualidade: 'rascunho' | 'normal'; papel: Papel; escala: 'ajustar' | 'real' }
export type AcaoChecklist = { tipo: 'checklist'; fila: string; copias: number; escopo: 'hoje' | 'todos' }
export type Acao = AcaoArquivo | AcaoChecklist
export type Situacao = 'enviando' | 'impresso' | 'nada' | 'falhou' | 'pulado'
export type Execucao = { chave?: string; em: string | null; qtd: number; situacao: Situacao; motivo?: string; erro?: string; acoes?: { tipo: string; situacao: Situacao; copias?: number; itens?: number; fila?: string; erro?: string }[] }
export type Regra = {
  id: string; nome: string; ligada: boolean
  quando: { horarios: string[]; dias: number[] }
  se: { canais: Canal[]; contas: string[]; lojasFora?: string[] }
  entao: Acao[]
  previa: number; copiasAgora: number; proxima: string | null; ultima: Execucao | null
}
export type RegraNova = Omit<Regra, 'id' | 'previa' | 'copiasAgora' | 'proxima' | 'ultima'> & { id?: string }
export type EstadoArquivos = {
  arquivos: ArquivoFixo[]; regras: Regra[]
  historico: (Execucao & { regra: string; nome: string; chave: string })[]
  opcoes: { contas: string[]; remetentes?: string[]; papeis: Papel[]; tolerancia: number }
}
export const useArquivos = () => useQuery({ queryKey: ['arquivos'], queryFn: () => api<EstadoArquivos>('/api/arquivos'), refetchInterval: 30000 })

// ---------- configuração e Mercado Livre (impressão automática) ----------
export const salvarConfig = (parcial: Record<string, unknown>) => api<Config>('/api/config', parcial)

export type MlEtiquetas = {
  ligado: boolean
  emitirNfe: boolean
  temApp: boolean
  contas: { uid: string; apelido: string }[]
  travados: { envio: string; motivo: string; conta: string }[]
  ultima: string
  pendencias: Pendencia[]
  eventos: { hora: string; txt: string }[]
}
export type MlApp = { appId?: string; temSegredo?: boolean; retorno?: string; conectado?: boolean; [k: string]: unknown }

export const useMlEtiquetas = () =>
  useQuery({ queryKey: ['ml-etiquetas'], queryFn: () => api<MlEtiquetas>('/api/ml-etiquetas'), refetchInterval: 30000 })
export const useMlApp = () =>
  useQuery({ queryKey: ['ml-app'], queryFn: () => api<MlApp>('/api/ml'), refetchInterval: 30000 })

// ---------- saúde (watchdog) e pendências de dado fiscal ----------
export type CheckSaude = { nome: string; ok: boolean; desde?: number; texto?: string; instrucao?: string }
export type Saude = { ok: boolean; checks: CheckSaude[]; pulso?: { quando: number; versao?: string } | null }
export const useSaude = () =>
  useQuery({ queryKey: ['saude'], queryFn: () => api<Saude>('/api/saude/detalhe'), refetchInterval: 30000 })

export type ProdutoFiscal = { id: string; nome: string; variacao?: string; imagem?: string; url: string }
export type PendenciaFiscal = { loja: 'TikTok' | 'Mercado Livre'; produto: ProdutoFiscal; pedidos: string[]; motivo: string; desde?: number }
export const usePendenciasFiscais = () =>
  useQuery({ queryKey: ['pendencias-fiscais'], queryFn: () => api<{ itens: PendenciaFiscal[]; tiktokConectado: boolean }>('/api/pendencias-fiscais'), refetchInterval: 30000 })

// ---------- atualização do programa (17/12/2026) ----------
export type PassoAtualizacao = 'pedido' | 'procurando' | 'baixando' | 'conferindo' | 'esperando' | 'instalando' | 'pronto' | 'erro' | 'nada' | 'adiado'
export type EstadoAtualizacao = {
  instalada: string; ultima: string; disponivel: boolean
  novidades: { versao: string; itens: string[] }[]
  procuradoEm: string; erro: string; semPublicacao: boolean; sozinho: boolean; sistema: 'mac' | 'windows'
  pedido: { em: string; versao: string } | null
  andamento: { passo: PassoAtualizacao; versao: string; em: string; erro: string } | null
}
// em andamento: consulta a cada 3 s (a ponte reinicia no meio da instalação e a consulta falha por alguns segundos)
export const useAtualizacao = () =>
  useQuery({
    queryKey: ['atualizacao'], queryFn: () => api<EstadoAtualizacao>('/api/atualizacao'), retry: false,
    refetchInterval: (q) => {
      const d = q.state.data
      const ativo = q.state.status === 'error' || !!d?.pedido || ['pedido', 'procurando', 'baixando', 'conferindo', 'esperando', 'instalando'].includes(d?.andamento?.passo || '')
      return ativo ? 3000 : 60000
    },
  })
export const procurarAtualizacao = () => api<EstadoAtualizacao>('/api/atualizacao/procurar', {})
export const instalarAtualizacao = () => api<EstadoAtualizacao>('/api/atualizacao/instalar', {})
