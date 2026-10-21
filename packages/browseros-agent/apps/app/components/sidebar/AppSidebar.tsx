import type { FC } from 'react'
import { cn } from '@/lib/utils'
import { SidebarBranding } from './SidebarBranding'
import { SidebarNavigation } from './SidebarNavigation'
import { SidebarUserFooter } from './SidebarUserFooter'

export interface AppSidebarProps {
  expanded?: boolean
  onOpenShortcuts?: () => void
  onNavigate?: () => void
  onToggle?: () => void
  historyFocusRequest?: number
}

export const AppSidebar: FC<AppSidebarProps> = ({
  expanded = false,
  onOpenShortcuts,
  onNavigate,
  onToggle,
  historyFocusRequest,
}) => {
  return (
    <div
      className={cn(
        'flex h-full flex-col border-r bg-sidebar text-sidebar-foreground transition-all duration-200 ease-in-out',
        expanded ? 'w-64' : 'w-14',
      )}
    >
      <SidebarBranding expanded={expanded} onToggle={onToggle} />
      <SidebarNavigation
        expanded={expanded}
        onExpand={onToggle}
        onNavigate={onNavigate}
        historyFocusRequest={historyFocusRequest}
      />
      <SidebarUserFooter
        expanded={expanded}
        onOpenShortcuts={onOpenShortcuts}
      />
    </div>
  )
}
