import type { WorkspaceReadResult } from '@browseros/harness-protocol/app/workspace-read'
import {
  createTaskProgress,
  type ObserveTask,
  type TaskProgressSource,
} from './task-progress'

/** 正文只交给展开的面板。失效信号不暴露原回执、授权或签名连接。 */
export type WorkspacePreview = Readonly<
  Pick<WorkspaceReadResult, 'text' | 'bytes' | 'omittedBytes'> & {
    invalidated: AbortSignal
  }
>
export type ObserveWorkspaceTask = ObserveTask<WorkspacePreview>
export type WorkspaceTaskProgressSource = TaskProgressSource<WorkspacePreview>

export {
  acceptsTaskSnapshot as acceptsWorkspaceTaskSnapshot,
  type TaskSnapshot as WorkspaceTaskSnapshot,
} from './task-progress'

export function createWorkspaceTaskProgress(
  watch: (
    offer: (task: ObserveWorkspaceTask | null) => void,
    select: (task: ObserveWorkspaceTask) => Promise<void>,
  ) => () => void,
) {
  return createTaskProgress<WorkspacePreview>('follow', watch)
}
