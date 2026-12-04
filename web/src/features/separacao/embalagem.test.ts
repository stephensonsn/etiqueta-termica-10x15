import { describe, expect, it } from 'vitest'
import { textoEmbalagem } from './IconeEmbalagem'

describe('embalagem calculada do pacote', () => {
  it('nome, volumes e peso em formato brasileiro', () => {
    expect(textoEmbalagem({ numero: 2, sigla: 'M', tipo: 'envelope', nome: 'Envelope M', volumes: 1, peso: 0.72 })).toBe('Envelope M · 0,72 kg')
    expect(textoEmbalagem({ numero: 3, sigla: 'G', tipo: 'envelope', nome: 'Envelope G', volumes: 3, peso: 12 })).toBe('Envelope G (3 volumes) · 12 kg')
    expect(textoEmbalagem({ numero: null, sigla: 'CX', tipo: 'caixa', nome: 'Caixa 34×26×18 cm', volumes: 1, peso: null, medidas: [34, 26, 18] })).toBe('Caixa 34×26×18 cm')
  })
  it('sem medida de produto pede o tamanho', () => {
    expect(textoEmbalagem({ numero: null, faltam: [{ chave: 'sku:A', titulo: 'A', sku: 'A' }] })).toBe('Sem medida de 1 produto: informe o tamanho')
    expect(textoEmbalagem({ numero: null, faltam: [{ chave: 'sku:A', titulo: 'A', sku: 'A' }, { chave: 'sku:B', titulo: 'B', sku: 'B' }] })).toBe('Sem medida de 2 produtos: informe o tamanho')
  })
})
