import type { SlotRegistrar } from '@browseros/harness-client-ui/slots'
import { WorkspaceTaskProgress } from '@browseros/harness-client-ui/workspace-progress'
import { useContext } from 'react'
import { WorkspaceProgressContext } from '@/components/layout/WorkspaceTaskShell'

function WorkspaceProgress() {
  const workspaceProgress = useContext(WorkspaceProgressContext)
  if (!workspaceProgress) return null
  return <WorkspaceTaskProgress workspaceProgress={workspaceProgress} />
}

export function registerWorkspaceProgress(
  slots: SlotRegistrar,
  onConflict: (error: unknown) => void,
) {
  slots.inject(
    {
      name: 'sidebar.task-progress',
      id: 'browseros.workspace-read',
      component: WorkspaceProgress,
    },
    onConflict,
  )
}
