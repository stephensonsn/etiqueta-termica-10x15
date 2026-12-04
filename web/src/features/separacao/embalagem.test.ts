import { describe, expect, it } from 'vitest'
import { textoEmbalagem } from './IconeEmbalagem'

describe('embalagem sugerida do pacote', () => {
  it('nome, volumes e peso em formato brasileiro', () => {
    expect(textoEmbalagem({ numero: 4, tipo: 'caixa', nome: 'Caixa M', volumes: 1, peso: 0.72 })).toBe('Caixa M · 0,72 kg')
    expect(textoEmbalagem({ numero: 5, tipo: 'caixa', nome: 'Caixa G', volumes: 3, peso: 12 })).toBe('Caixa G (3 volumes) · 12 kg')
  })
  it('sem tamanho de produto pede a escolha', () => {
    expect(textoEmbalagem({ numero: null, faltam: [{ chave: 'sku:A', titulo: 'A', sku: 'A' }] })).toBe('Sem tamanho de 1 produto: escolha a embalagem')
    expect(textoEmbalagem({ numero: null, faltam: [{ chave: 'sku:A', titulo: 'A', sku: 'A' }, { chave: 'sku:B', titulo: 'B', sku: 'B' }] })).toBe('Sem tamanho de 2 produtos: escolha a embalagem')
  })
})
