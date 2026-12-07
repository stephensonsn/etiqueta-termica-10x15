import { createFileRoute } from '@tanstack/react-router'
import { Arquivos } from '@/features/arquivos'

export const Route = createFileRoute('/_authenticated/arquivos')({ component: Arquivos })
