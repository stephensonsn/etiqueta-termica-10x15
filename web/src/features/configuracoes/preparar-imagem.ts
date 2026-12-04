// Prepara a imagem enviada para a embalagem (04/12/2026): tira o fundo branco que encosta na borda, recorta
// no desenho e deixa quadrada em 256 px, PNG. Assim toda imagem sai do mesmo tamanho na tela e no checklist A4.
const LADO = 256
const TOLERANCIA = 28

export async function prepararImagem(arquivo: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(arquivo.type)) throw new Error('Envie PNG, JPG ou WEBP.')
  if (arquivo.size > 15 * 1024 * 1024) throw new Error('Imagem grande demais (máximo 15 MB).')
  const bmp = await createImageBitmap(arquivo)
  const escala = Math.min(1, 1024 / Math.max(bmp.width, bmp.height))
  const w = Math.max(1, Math.round(bmp.width * escala)), h = Math.max(1, Math.round(bmp.height * escala))
  const tela = document.createElement('canvas')
  tela.width = w; tela.height = h
  const ctx = tela.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('O navegador não conseguiu abrir a imagem.')
  ctx.drawImage(bmp, 0, 0, w, h)
  const img = ctx.getImageData(0, 0, w, h)
  const px = img.data
  const visto = new Uint8Array(w * h)
  const pilha: number[] = []
  for (let x = 0; x < w; x++) pilha.push(x, (h - 1) * w + x)
  for (let y = 0; y < h; y++) pilha.push(y * w, y * w + w - 1)
  while (pilha.length) {
    const i = pilha.pop()!
    if (visto[i]) continue
    visto[i] = 1
    const o = i * 4
    const claro = px[o] > 255 - TOLERANCIA && px[o + 1] > 255 - TOLERANCIA && px[o + 2] > 255 - TOLERANCIA
    if (!claro && px[o + 3] > 10) continue
    px[o + 3] = 0
    const x = i % w, y = (i - x) / w
    if (x > 0) pilha.push(i - 1)
    if (x < w - 1) pilha.push(i + 1)
    if (y > 0) pilha.push(i - w)
    if (y < h - 1) pilha.push(i + w)
  }
  ctx.putImageData(img, 0, 0)
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px[(y * w + x) * 4 + 3] > 10) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
  }
  if (x1 < 0) throw new Error('A imagem ficou vazia depois de tirar o fundo branco.')
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1, m = Math.max(cw, ch)
  const saida = document.createElement('canvas')
  saida.width = LADO; saida.height = LADO
  const s = saida.getContext('2d')!
  const k = LADO / m
  s.imageSmoothingQuality = 'high'
  s.drawImage(tela, x0, y0, cw, ch, (LADO - cw * k) / 2, (LADO - ch * k) / 2, cw * k, ch * k)
  return saida.toDataURL('image/png')
}
