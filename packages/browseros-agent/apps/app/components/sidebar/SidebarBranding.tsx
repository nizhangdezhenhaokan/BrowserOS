import { PanelLeft } from 'lucide-react'
import type { FC } from 'react'
import GensideAILogo from '@/assets/gensideai-logo.png'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export interface SidebarBrandingProps {
  expanded?: boolean
  onToggle?: () => void
}

export const SidebarBranding: FC<SidebarBrandingProps> = ({
  expanded = true,
  onToggle,
}) => {
  return (
    <div
      className={cn(
        'flex h-14 shrink-0 items-center border-b px-2',
        expanded ? 'justify-between' : 'justify-center',
      )}
    >
      <div
        className={cn(
          'min-w-0 items-center gap-2 rounded-lg p-1.5',
          expanded ? 'flex' : 'hidden',
        )}
      >
        <img
          src={GensideAILogo}
          alt=""
          width={32}
          height={32}
          className="size-8 shrink-0 object-contain"
        />
        <span
          className={cn(
            'truncate font-semibold text-lg leading-none transition-opacity duration-200',
            expanded ? 'opacity-100' : 'hidden',
          )}
        >
          GensideAI
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onToggle && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                aria-label={expanded ? '隐藏侧边栏' : '显示侧边栏'}
                aria-expanded={expanded}
                aria-controls="app-sidebar"
                onClick={onToggle}
              >
                <PanelLeft className="size-4.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side={expanded ? 'bottom' : 'right'}>
              {expanded ? '隐藏侧边栏' : '显示侧边栏'}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  )
}
