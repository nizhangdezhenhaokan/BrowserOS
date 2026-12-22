import {
  BrowserTurnApprovalPanel,
  type BrowserTurnProgressSource,
  createBrowserTurnApproval,
  createTurnInterrupt,
  TurnInterruptPanel,
} from '@browseros/harness-client-ui/browser-progress'
import { createContext, type ReactNode, useEffect, useState } from 'react'
import { createSidebarBrowserProgress } from '@/lib/browseros/harness-browser-progress'

export const BrowserProgressContext =
  createContext<BrowserTurnProgressSource | null>(null)

/** 每次对话有独立的进度、停止和审批实例。操作面板由 Shell 直接挂载，不注入业务 Slot。 */
export function BrowserTurnShell({ children }: { children: ReactNode }) {
  const [{ progress, approvals, interrupt }] = useState(() => {
    const approvals = createBrowserTurnApproval()
    const interrupt = createTurnInterrupt()
    return {
      progress: createSidebarBrowserProgress(approvals, interrupt),
      approvals,
      interrupt,
    }
  })
  // 进度源在最后一个订阅者退出时清理。单个 Slot 卸载不能撤下 Shell 的停止或审批。
  useEffect(() => progress.subscribe(() => {}), [progress])
  return (
    <div className="harness-sidebar-tasks">
      <BrowserProgressContext.Provider value={progress}>
        {children}
      </BrowserProgressContext.Provider>
      <BrowserTurnApprovalPanel approval={approvals.source} />
      <TurnInterruptPanel kind="browser" interrupt={interrupt.source} />
    </div>
  )
}
