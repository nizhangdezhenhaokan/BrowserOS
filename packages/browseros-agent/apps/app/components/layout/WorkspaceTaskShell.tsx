import {
  createWorkspaceTaskInterrupt,
  WorkspaceTaskInterruptPanel,
  type WorkspaceTaskProgressSource,
} from '@browseros/harness-client-ui/workspace-progress'
import { createContext, type ReactNode, useEffect, useState } from 'react'
import { createSidebarWorkspaceProgress } from '@/lib/browseros/harness-workspace-progress'

export const WorkspaceProgressContext =
  createContext<WorkspaceTaskProgressSource | null>(null)

/** 只向进度贡献提供读取视图。单个贡献退出不影响 Shell 的停止和核对。 */
export function WorkspaceTaskShell({ children }: { children: ReactNode }) {
  const [{ progress, interrupt }] = useState(() => {
    const interrupt = createWorkspaceTaskInterrupt()
    return { progress: createSidebarWorkspaceProgress(interrupt), interrupt }
  })
  useEffect(() => progress.subscribe(() => {}), [progress])
  return (
    <>
      <WorkspaceProgressContext.Provider value={progress}>
        {children}
      </WorkspaceProgressContext.Provider>
      <WorkspaceTaskInterruptPanel interrupt={interrupt.source} />
    </>
  )
}
