import type { FC } from 'react'

export const IntegrationsSection: FC = () => (
  <section className="space-y-4">
    <div className="space-y-1">
      <h2 className="font-semibold text-lg leading-tight">专业智能体</h2>
      <p className="text-muted-foreground text-sm">
        通过 A2A 协议接入专业智能体，协同完成专业任务
      </p>
    </div>
    <div className="space-y-2 rounded-lg border border-border border-dashed bg-card px-4 py-6 text-center">
      <p className="font-medium text-sm">A2A 接入即将开放</p>
      <p className="text-muted-foreground text-sm">
        后续可在此配置专业智能体服务。
      </p>
    </div>
  </section>
)
