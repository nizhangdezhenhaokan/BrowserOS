import type { FC } from 'react'
import { SidebarNavigation } from './SidebarNavigation'
import { SidebarSettingsFooter } from './SidebarSettingsFooter'

export interface AppSidebarProps {
  onNavigate?: () => void
  onNewConversation?: () => void
  historyFocusRequest?: number
}

export const AppSidebar: FC<AppSidebarProps> = ({
  onNavigate,
  onNewConversation,
  historyFocusRequest,
}) => {
  return (
    <div className="flex h-full w-64 flex-col border-r bg-sidebar text-sidebar-foreground">
      <SidebarNavigation
        expanded
        onNavigate={onNavigate}
        onNewConversation={onNewConversation}
        historyFocusRequest={historyFocusRequest}
      />
      <SidebarSettingsFooter onNavigate={onNavigate} />
    </div>
  )
}
