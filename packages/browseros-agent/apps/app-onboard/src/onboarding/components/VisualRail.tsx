import { ArrowDownToLine, Cpu, ShieldCheck } from 'lucide-react'

/** Persistent value rail beside the onboarding steps, in the app theme. */
export function VisualRail() {
  return (
    <div className="onboarding-rail hidden w-[280px] shrink-0 flex-col justify-between overflow-hidden border-border border-r p-9 lg:flex xl:w-[360px]">
      <div className="flex items-center gap-2.5">
        {/* Must stay a literal public path: importing the asset or inlining it
            breaks scripts/verify-chromium-build.ts (allowlist, no data: URLs). */}
        <img
          alt=""
          aria-hidden
          className="size-[38px] shrink-0 object-contain"
          src="/icon/128.png"
        />
        <div className="font-extrabold text-[17px] tracking-tight">
          智慧小财神
        </div>
      </div>
      <div>
        <div className="mb-[22px] font-semibold text-[21px] text-ink leading-snug">
          <span className="text-accent-ink">智能体浏览器</span>
          ，帮你自动完成各种网页任务
        </div>
        <div className="flex flex-col gap-3">
          {FEATURES.map((feature) => {
            const Icon = feature.icon
            return (
              <div key={feature.title} className="flex items-start gap-[11px]">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-tint text-accent-ink">
                  <Icon className="size-[15px]" />
                </span>
                <div>
                  <div className="font-bold text-[13.5px]">{feature.title}</div>
                  <div className="text-[12px] text-ink-2">
                    {feature.description}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <div className="text-[11.5px] text-ink-3">
        本地优先，隐私安全。
      </div>
    </div>
  )
}

const FEATURES = [
  {
    icon: ArrowDownToLine,
    title: '轻松迁移浏览器数据',
    description: '导入历史记录、书签和已保存的登录信息。',
  },
  {
    icon: Cpu,
    title: '按你的方式使用智能体',
    description: '让智能体帮你处理财务工作，更轻松、更便捷。',
  },
  {
    icon: ShieldCheck,
    title: '在你的设备上运行',
    description: '本地优先，保护隐私。',
  },
] as const
