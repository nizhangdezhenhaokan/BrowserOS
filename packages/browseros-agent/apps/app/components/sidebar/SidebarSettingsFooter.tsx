import { CalendarClock, Library, Settings, Workflow } from 'lucide-react'
import type { FC } from 'react'
import { NavLink } from 'react-router'
import { cn } from '@/lib/utils'

export interface SidebarSettingsFooterProps {
  onNavigate?: () => void
}

const footerItems = [
  { name: '技能中心', to: '/skills', icon: Library },
  { name: '浏览器自动化中心', to: '/skill-recorder', icon: Workflow },
  { name: '定时任务', to: '/scheduled', icon: CalendarClock },
  { name: '设置', to: '/settings/ai', icon: Settings },
]

/** 功能入口统一固定在侧栏底部，历史对话在上方独立滚动。 */
export const SidebarSettingsFooter: FC<SidebarSettingsFooterProps> = ({
  onNavigate,
}) => (
  <nav
    aria-label="功能导航"
    className="mt-auto shrink-0 space-y-1 border-t p-2"
  >
    {footerItems.map(({ name, to, icon: Icon }) => (
      <NavLink
        key={to}
        to={to}
        onClick={onNavigate}
        className={({ isActive }) =>
          cn(
            'flex h-9 items-center gap-2 overflow-hidden whitespace-nowrap rounded-md px-3 font-medium text-sm transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
            isActive && 'bg-sidebar-accent text-sidebar-accent-foreground',
          )
        }
      >
        <Icon className="size-4 shrink-0" />
        <span className="truncate">{name}</span>
      </NavLink>
    ))}
  </nav>
)
