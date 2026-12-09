// Emojis como CONTEÚDO da etiqueta: desenhados no canvas e convertidos para 1 bit (preto e branco, como sai
// na térmica de 203 dpi). A interface nunca mostra o emoji colorido: a grade usa a versão em 1 bit.
export type EmojiBits = { id: string; nome: string; l: number; a: number; b64: string; imagem: string }

export const EMOJIS: { id: string; car: string; nome: string; busca: string }[] = [
  { id: 'caixa', car: '\u{1F4E6}', nome: 'Caixa', busca: 'caixa pacote envio' },
  { id: 'atencao', car: '⚠️', nome: 'Atenção', busca: 'atencao aviso cuidado' },
  { id: 'coracao', car: '❤️', nome: 'Coração', busca: 'coracao amor carinho' },
  { id: 'estrela', car: '⭐', nome: 'Estrela', busca: 'estrela avaliacao' },
  { id: 'presente', car: '\u{1F381}', nome: 'Presente', busca: 'presente brinde' },
  { id: 'urso', car: '\u{1F9F8}', nome: 'Urso de pelúcia', busca: 'urso pelucia brinquedo' },
  { id: 'obrigado', car: '\u{1F64F}', nome: 'Obrigado', busca: 'obrigado gratidao maos' },
  { id: 'sorriso', car: '\u{1F60A}', nome: 'Sorriso', busca: 'sorriso feliz rosto' },
  { id: 'mao', car: '✋', nome: 'Pare', busca: 'mao pare cuidado' },
  { id: 'guarda-chuva', car: '☂️', nome: 'Guarda-chuva', busca: 'guarda-chuva chuva seco' },
  { id: 'reciclar', car: '♻️', nome: 'Reciclar', busca: 'reciclar reciclavel' },
  { id: 'caminhao', car: '\u{1F69A}', nome: 'Entrega', busca: 'caminhao entrega frete' },
  { id: 'tesoura', car: '✂️', nome: 'Tesoura', busca: 'tesoura cortar abrir' },
  { id: 'fogo', car: '\u{1F525}', nome: 'Calor', busca: 'fogo calor quente' },
  { id: 'floco', car: '❄️', nome: 'Frio', busca: 'floco neve frio' },
  { id: 'gota', car: '\u{1F4A7}', nome: 'Gota', busca: 'gota agua liquido' },
  { id: 'gato', car: '\u{1F431}', nome: 'Gato', busca: 'gato bicho' },
  { id: 'cachorro', car: '\u{1F436}', nome: 'Cachorro', busca: 'cachorro bicho' },
  { id: 'balao', car: '\u{1F388}', nome: 'Balão', busca: 'balao festa' },
  { id: 'brilho', car: '✨', nome: 'Brilho', busca: 'brilho novo' },
  { id: 'joinha', car: '\u{1F44D}', nome: 'Joinha', busca: 'joinha positivo ok' },
  { id: 'cadeado', car: '\u{1F512}', nome: 'Lacrado', busca: 'cadeado lacrado seguro' },
  { id: 'flor', car: '\u{1F338}', nome: 'Flor', busca: 'flor delicado carinho' },
  { id: 'arco-iris', car: '\u{1F308}', nome: 'Arco-íris', busca: 'arco-iris cores' },
]

const cache = new Map<string, EmojiBits>()
const LADO = 64

export function emojiEmBits(id: string): EmojiBits | null {
  const e = EMOJIS.find((x) => x.id === id)
  if (!e) return null
  if (cache.has(id)) return cache.get(id)!
  const c = document.createElement('canvas')
  c.width = LADO; c.height = LADO
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.font = `${LADO * 0.82}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`
  ctx.fillText(e.car, LADO / 2, LADO / 2 + 3)
  const px = ctx.getImageData(0, 0, LADO, LADO).data
  const lb = LADO / 8, bytes = new Uint8Array(lb * LADO)
  const out = ctx.createImageData(LADO, LADO)
  // preto: partes escuras do desenho + contorno de 2 pontos (amarelo e cores claras sumiriam no limiar)
  const opaco = (x: number, y: number) => x >= 0 && y >= 0 && x < LADO && y < LADO && px[(y * LADO + x) * 4 + 3] > 128
  const borda = (x: number, y: number) => {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (dx * dx + dy * dy <= 5 && !opaco(x + dx, y + dy)) return true
    return false
  }
  for (let i = 0; i < LADO * LADO; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2], al = px[i * 4 + 3]
    const x = i % LADO, y = Math.floor(i / LADO)
    const preto = al > 128 && ((r * 299 + g * 587 + b * 114) / 1000 < 150 || borda(x, y))
    if (preto) bytes[Math.floor(i / LADO) * lb + ((i % LADO) >> 3)] |= 0x80 >> (i % LADO & 7)
    const v = preto ? 0 : 255
    out.data[i * 4] = out.data[i * 4 + 1] = out.data[i * 4 + 2] = v; out.data[i * 4 + 3] = 255
  }
  ctx.putImageData(out, 0, 0)
  let bin = ''
  bytes.forEach((b) => { bin += String.fromCharCode(b) })
  const r: EmojiBits = { id, nome: e.nome, l: LADO, a: LADO, b64: btoa(bin), imagem: c.toDataURL('image/png') }
  cache.set(id, r)
  return r
}
