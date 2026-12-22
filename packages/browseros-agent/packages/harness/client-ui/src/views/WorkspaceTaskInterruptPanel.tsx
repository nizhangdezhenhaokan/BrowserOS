import type { WorkspaceInterruptSource } from '../store/workspace-task-interrupt'
import { TurnInterruptPanel } from './TurnInterruptPanel'

export function WorkspaceTaskInterruptPanel({
  interrupt,
}: {
  interrupt: WorkspaceInterruptSource
}) {
  return <TurnInterruptPanel kind="workspace" interrupt={interrupt} />
}
