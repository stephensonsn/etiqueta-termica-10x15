import { nomeProprio, nomesDiferentes } from '@/lib/formato'
import casos from '../../../../teste/nomes-casos.json'
import { describe, expect, it } from 'vitest'
import { type Pedido } from '@/lib/ponte'
import { compradorOutro } from './detalhe'
import { aConferir, agruparPorDia, combina, FILTRO, finalUnico, ordemDeImpressao, resumoLote, vezesImpresso } from './agrupar'

const p = (x: Partial<Pedido>): Pedido => ({ jid: '1-1', id: '', tipo: '', origem: '', hora: '2026-11-26T13:00:00Z', estado: 'aguardando', ...x })
const AGORA = new Date('2026-11-26T15:00:00Z') // 12h em São Paulo

describe('Fila: agrupar, ordenar e contar', () => {
  it('agrupa em Hoje, Ontem e data, mantendo a ordem', () => {
    const g = agruparPorDia([p({ jid: 'a', hora: '2026-11-26T14:00:00Z' }), p({ jid: 'b', hora: '2026-11-25T20:00:00Z' }), p({ jid: 'c', hora: '2026-11-23T12:00:00Z' })], AGORA)
    expect(g.map((x) => x.rotulo.toLowerCase())).toEqual(['hoje', 'ontem', expect.stringContaining('23/11')])
    expect(g[0].itens.map((x) => x.jid)).toEqual(['a'])
  })
  it('meia-noite conta pelo fuso de São Paulo', () => {
    // 01:30 UTC do dia 26 = 22:30 do dia 25 em São Paulo → Ontem
    expect(agruparPorDia([p({ hora: '2026-11-26T01:30:00Z' })], AGORA)[0].rotulo).toBe('Ontem')
  })
  it('lote imprime da mais antiga para a mais nova', () => {
    const ordem = ordemDeImpressao([p({ jid: 'n', hora: '2026-11-26T14:00:00Z' }), p({ jid: 'v', hora: '2026-11-26T10:00:00Z' })])
    expect(ordem.map((x) => x.jid)).toEqual(['v', 'n'])
  })
  it('vezes impressa soma as cópias do mesmo envio', () => {
    const todos = [p({ jid: 'a', id: 'TikTok NF 42', impressoes: 2 }), p({ jid: 'b', id: 'TikTok NF 42', impressoes: 1 }), p({ jid: 'c', id: 'outro', impressoes: 1 })]
    expect(vezesImpresso(todos[0], todos)).toBe(3)
    expect(vezesImpresso(p({ id: '', impressoes: 1 }), todos)).toBe(1)
  })
  it('abas: falha fica só em Com falha', () => {
    expect(FILTRO.fila(p({ estado: 'erro' }))).toBe(false)
    expect(FILTRO.falhas(p({ estado: 'erro' }))).toBe(true)
    expect(FILTRO.fila(p({ estado: 'enviando' }))).toBe(true)
  })
  it('resumo do lote', () => {
    expect(resumoLote(3, 0)).toBe('3 etiquetas enviadas para a impressora')
    expect(resumoLote(0, 2)).toBe('As 2 etiquetas falharam')
    expect(resumoLote(2, 1)).toBe('2 enviada(s) e 1 com falha')
  })
})

describe('final da etiqueta', () => {
  it('nunca repete entre envios diferentes; a cópia do mesmo envio mantém o mesmo final', () => {
    const l = [p({ id: 'TikTok NF 1', rastreio: '3320196502525' }), p({ id: 'TikTok NF 2', rastreio: '3320196412525' }), p({ id: '48680402525' }), p({ id: '48680450558' }), p({ id: '48680450558' })]
    const f = l.map((x) => finalUnico(x, l))
    expect(new Set(f.slice(0, 4)).size).toBe(4)
    expect(f[3]).toBe('50558')
    expect(f[4]).toBe('50558')
  })
})

describe('conferência do papel', () => {
  it('pergunta só pelas impressas sem resposta das últimas 24 h, suspeitas e últimas primeiro', () => {
    const l = [
      p({ jid: 'a', estado: 'impresso', impressaEm: '2026-11-26T14:00:00Z' }),
      p({ jid: 'b', estado: 'impresso', impressaEm: '2026-11-26T14:10:00Z', suspeita: 'caiu' }),
      p({ jid: 'c', estado: 'impresso', impressaEm: '2026-11-26T14:00:00Z', conferido: true }),
      p({ jid: 'd', estado: 'impresso', hora: '2026-11-20T10:00:00Z' }),
      p({ jid: 'e', estado: 'erro' }),
      p({ jid: 'f', estado: 'impresso', impressaEm: '2026-11-26T14:05:00Z' }),
    ]
    expect(aConferir(l, AGORA).map((x) => x.jid)).toEqual(['b', 'f', 'a'])
  })
})

describe('nome do destinatário', () => {
  it.each(casos as string[][])('%s -> %s', (entra, sai) => {
    expect(nomeProprio(entra)).toBe(sai)
    expect(nomeProprio(sai)).toBe(sai)
  })
})

describe('Busca da Fila', () => {
  const x = p({ id: '48687243152', nome: 'Stella Régis', vendas: ['2000019900420286'], chaves: ['2000011112222333', 'MEL48687243152FMDOF01'] })
  it.each(['2000019900420286', '#2000019900420286', ' 2000 0199 0042 0286 ', '48687243152', '#48687243152', '43152', 'mel48687243152', '2000011112222333', 'stella regis', 'Régis'])('acha por %s', (q) => expect(combina(x, q)).toBe(true))
  it.each(['2000019900420287', '48687243153', 'larissa'])('não acha por %s', (q) => expect(combina(x, q)).toBe(false))
})

// 03/12/2026: Lucas Rezende (LR20260505155210) comprou, a etiqueta saiu para Maria Beatriz
describe('Fila: comprador diferente de quem recebe', () => {
  const m = p({ id: '48704413876', nome: 'Maria Beatriz', comprador: 'Lucas Rezende', nick: 'LR20260505155210', vendas: ['2000019936947040'] })
  it.each(['Lucas Rezende', 'lucas', 'rezende', 'LR2026050515', 'lr20260505155210', 'Maria Beatriz'])('acha por %s', (q) => expect(combina(m, q)).toBe(true))
  it('observação só quando nenhuma palavra do nome coincide', () => {
    expect(compradorOutro(m)).toBe('Comprador: Lucas Rezende (LR20260505155210)')
    expect(compradorOutro(p({ nome: 'Maria Beatriz Souza', comprador: 'MARIA BEATRIZ' }))).toBe('')
    expect(compradorOutro(p({ nome: 'Ana Souza', comprador: 'José da Souza' }))).toBe('')
    expect(compradorOutro(p({ nome: 'Ana Souza' }))).toBe('')
    expect(nomesDiferentes('João de Deus', 'Pedro de Assis')).toBe(true)
    expect(nomesDiferentes('', 'Pedro')).toBe(false)
  })
})
