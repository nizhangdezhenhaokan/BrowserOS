import { CalendarClock, Home, ListChecks, Settings, Video } from 'lucide-react'
import type { FC } from 'react'
import { NavLink, useLocation } from 'react-router'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { Feature } from '@/lib/browseros/capabilities'
import { cn } from '@/lib/utils'
import { useCapabilities } from '@/modules/browseros/capabilities.hooks'
import { SidebarHistory } from './SidebarHistory'

export interface SidebarNavigationProps {
  expanded?: boolean
  onExpand?: () => void
  onNavigate?: () => void
  historyFocusRequest?: number
}

type NavItem = {
  name: string
  to: string
  icon: typeof Home
}

const primaryNavItems: NavItem[] = [
  { name: '首页', to: '/home', icon: Home },
  { name: '技能录制', to: '/skill-recorder', icon: Video },
  { name: '原生任务', to: '/scheduled/native', icon: ListChecks },
  { name: '定时任务', to: '/scheduled', icon: CalendarClock },
  {
    name: '设置',
    to: '/settings/ai',
    icon: Settings,
  },
]

function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.to === '/settings/ai') {
    return pathname.startsWith('/settings')
  }

  return pathname === item.to
}

export const SidebarNavigation: FC<SidebarNavigationProps> = ({
  expanded = true,
  onExpand,
  onNavigate,
  historyFocusRequest,
}) => {
  const location = useLocation()
  const { supports } = useCapabilities()
  const showHistory = supports(Feature.NEWTAB_CHAT_HISTORY_SUPPORT)

  return (
    <TooltipProvider delayDuration={0}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-2">
        <nav className="shrink-0 space-y-1">
          {primaryNavItems.map((item) => {
            const Icon = item.icon
            const isActive = isNavItemActive(item, location.pathname)

            const navItem = (
              <NavLink
                to={item.to}
                onClick={onNavigate}
                className={cn(
                  'flex h-9 items-center gap-2 overflow-hidden whitespace-nowrap rounded-md px-3 font-medium text-sm transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
                  isActive &&
                    'bg-sidebar-accent text-sidebar-accent-foreground',
                )}
              >
                <Icon className="size-4 shrink-0" />
                <span
                  className={cn(
                    'truncate transition-opacity duration-200',
                    expanded ? 'opacity-100' : 'opacity-0',
                  )}
                >
                  {item.name}
                </span>
              </NavLink>
            )

            return (
              <div key={item.to}>
                {/* Expansion unmounts the content, so the trigger must own closing on pointer leave. */}
                <Tooltip disableHoverableContent>
                  <TooltipTrigger asChild>{navItem}</TooltipTrigger>
                  {!expanded && (
                    <TooltipContent side="right">{item.name}</TooltipContent>
                  )}
                </Tooltip>
              </div>
            )
          })}
        </nav>
        {/* The history list owns the remaining height and scrolls independently. */}
        {showHistory && (
          <SidebarHistory
            expanded={expanded}
            onExpand={onExpand}
            onNavigate={onNavigate}
            focusRequest={historyFocusRequest}
          />
        )}
      </div>
    </TooltipProvider>
  )
}
