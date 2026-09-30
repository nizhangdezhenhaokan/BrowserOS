import { Globe } from 'lucide-react'
import type { FC } from 'react'
import { useRecentSites } from './recent-sites.hooks'

export const RecentSites: FC = () => {
  const recentSites = useRecentSites()

  if (!recentSites.length) return null

  return (
    <div className="space-y-4">
      <h2 className="text-center font-medium text-muted-foreground text-xs uppercase tracking-wide">
        最近访问
      </h2>
      <div className="flex flex-wrap items-center justify-center gap-6">
        {recentSites.map((site) => {
          return (
            <a
              key={site.url}
              href={site.url}
              className="group flex flex-col items-center gap-2 transition-transform hover:scale-110"
            >
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-border/50 bg-card shadow-sm transition-all group-hover:border-[var(--accent-orange)]/30 group-hover:shadow-md">
                <Globe className="h-7 w-7 text-foreground" />
              </div>
              <span className="line-clamp-1 max-w-18 text-muted-foreground text-xs transition-colors group-hover:text-foreground">
                {site.name}
              </span>
            </a>
          )
        })}
      </div>
    </div>
  )
}
