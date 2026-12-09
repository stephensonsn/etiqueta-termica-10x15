import { Boxes, ClipboardCheck, FileStack, House, PackageCheck, Printer, Settings2, Stamp, Store, TicketCheck } from 'lucide-react'
import { type SidebarData } from '../types'

export const sidebarData: SidebarData = {
  navGroups: [
    {
      title: 'Operação do dia',
      items: [
        { title: 'Início', url: '/', icon: House },
        { title: 'Fila de impressão', url: '/fila', icon: Printer },
        { title: 'Separação', url: '/separacao', icon: ClipboardCheck },
        { title: 'Arquivos', url: '/arquivos', icon: FileStack },
      ],
    },
    {
      title: 'Cadastros',
      items: [
        { title: 'Estoque', url: '/estoque', icon: Boxes },
        { title: 'Envio Full', url: '/full', icon: PackageCheck },
        { title: 'Padrões de impressão', url: '/padroes', icon: Stamp },
        { title: 'Mercado Livre', url: '/mercado-livre', icon: Store },
      ],
    },
    {
      title: 'Sistema',
      items: [
        { title: 'Impressora', url: '/impressora', icon: TicketCheck },
        { title: 'Configurações', url: '/configuracoes', icon: Settings2 },
      ],
    },
  ],
}
