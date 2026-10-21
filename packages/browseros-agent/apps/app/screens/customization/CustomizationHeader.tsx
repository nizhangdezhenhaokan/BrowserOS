import { Palette } from 'lucide-react'
import type { FC } from 'react'

export const CustomizationHeader: FC = () => {
  return (
    <div className="rounded-xl border border-border bg-card p-6 shadow-sm transition-all hover:shadow-md">
      <div className="flex items-start gap-4">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-orange)]/10">
          <Palette className="h-6 w-6 text-[var(--accent-orange)]" />
        </div>
        <div className="flex-1">
          <h2 className="mb-1 font-semibold text-xl">个性化设置</h2>
          <p className="text-muted-foreground text-sm">
            自定义外观、工具栏和浏览器界面
          </p>
        </div>
      </div>
    </div>
  )
}
