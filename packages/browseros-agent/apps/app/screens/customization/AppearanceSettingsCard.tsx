import type { FC } from 'react'
import { ThemeToggle } from '@/components/elements/theme-toggle'

export const AppearanceSettingsCard: FC = () => {
  return (
    <section
      aria-labelledby="appearance-settings-title"
      className="rounded-xl border border-border bg-card p-6 shadow-sm transition-all hover:shadow-md"
    >
      <h3 id="appearance-settings-title" className="mb-4 font-semibold text-lg">
        外观设置
      </h3>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-0.5">
          <p className="font-medium text-sm">模式选择</p>
          <p className="text-muted-foreground text-xs">
            选择浅色、深色或跟随系统，设置会自动保存
          </p>
        </div>
        <ThemeToggle
          hideLabel={false}
          className="min-w-36 justify-start border border-border"
          iconClassName="size-4"
        />
      </div>
    </section>
  )
}
