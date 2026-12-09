import { createFileRoute } from '@tanstack/react-router'
import { Padroes } from '@/features/padroes'

export const Route = createFileRoute('/_authenticated/padroes')({ component: Padroes })
