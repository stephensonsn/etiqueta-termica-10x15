import { Link } from '@tanstack/react-router'
import { Download, Loader2 } from 'lucide-react'
import { useAtualizacao } from '@/lib/ponte'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'

// Rodapé do menu (17/12/2026): a versão instalada e, quando há uma nova, o aviso que leva a Configurações > Atualização.
export function VersaoPrograma() {
  const { data } = useAtualizacao()
  if (!data?.instalada) return null
  const instalando = !!data.pedido || ['pedido', 'baixando', 'conferindo', 'esperando', 'instalando'].includes(data.andamento?.passo || '')
  const texto = instalando ? `Atualizando para a ${data.andamento?.versao || data.ultima}` : data.disponivel ? `Versão ${data.ultima} disponível` : `Versão ${data.instalada}`
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size='sm' asChild tooltip={texto}
          className={data.disponivel || instalando ? 'font-medium text-emerald-700 hover:text-emerald-800 dark:text-emerald-400' : 'text-muted-foreground'}>
          <Link to='/configuracoes' search={{ secao: 'atualizacao' }}>
            {instalando ? <Loader2 className='animate-spin' aria-hidden='true' /> : <Download aria-hidden='true' />}
            <span className='truncate'>{texto}</span>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
