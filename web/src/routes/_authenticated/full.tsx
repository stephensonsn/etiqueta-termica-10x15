import { createFileRoute } from '@tanstack/react-router'
import { TelaEmbutida } from '@/features/embutida'

export const Route = createFileRoute('/_authenticated/full')({
  component: () => (
    <TelaEmbutida titulo='Envio Full' descricao='Lista de preparação, etiqueta do produto e conferência por volume para o Mercado Livre Full' endereco='/full' />
  ),
})
