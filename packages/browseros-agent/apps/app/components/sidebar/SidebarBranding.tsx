import type { FC } from 'react'
import { ThemeToggle } from '@/components/elements/theme-toggle'
import { cn } from '@/lib/utils'

export interface SidebarBrandingProps {
  expanded?: boolean
}

export const SidebarBranding: FC<SidebarBrandingProps> = ({
  expanded = true,
}) => {
  return (
    <div className="flex h-14 shrink-0 items-center justify-between border-b px-2">
      <div className="flex min-w-0 items-center gap-2 rounded-lg p-1.5">
        <span
          className={cn(
            'truncate font-semibold transition-opacity duration-200',
            expanded ? 'opacity-100' : 'hidden',
          )}
        >
          GensideAI
        </span>
      </div>
      <div
        className={cn(
          'shrink-0 transition-opacity duration-200',
          expanded ? 'opacity-100' : 'hidden',
        )}
      >
        <ThemeToggle className="h-8 w-8" iconClassName="h-4 w-4" />
      </div>
    </div>
  )
}
