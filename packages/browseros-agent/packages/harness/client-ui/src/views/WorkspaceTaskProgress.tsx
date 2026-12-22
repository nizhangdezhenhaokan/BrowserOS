import type { TurnStatus } from '@browseros/harness-protocol/app/turn'
import { useSyncExternalStore } from 'react'
import type { WorkspaceTaskProgressSource } from '../store/workspace-task-progress'
import { WorkspaceReadPreviewPanel } from './WorkspaceReadPreviewPanel'

export const workspaceTurnStatusLabels: Record<TurnStatus, string> = {
  created: '已接纳',
  running: '读取中',
  waiting_approval: '等待批准',
  waiting_remote: '等待响应',
  cancelling: '正在取消',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}

/** 只显示已核验的 Host 状态。预览失效不改变任务终态。 */
export function WorkspaceTaskProgress({
  workspaceProgress,
}: {
  workspaceProgress: WorkspaceTaskProgressSource
}) {
  const progress = useSyncExternalStore(
    workspaceProgress.subscribe,
    workspaceProgress.getSnapshot,
  )
  if (progress.state === 'hidden') return null
  if (progress.state === 'available')
    return (
      <div className="workspace-task-progress">
        <button type="button" onClick={progress.view}>
          查看上次工作区读取
        </button>
      </div>
    )
  const status = progress.state === 'status' ? progress.status : progress.state
  const description =
    progress.state === 'status'
      ? workspaceTurnStatusLabels[progress.status]
      : {
          loading: '查询中',
          disconnected: '连接已断开',
          unavailable: '暂时无法查询',
        }[progress.state]
  return (
    <div className="workspace-task-progress" data-state={status}>
      <span role="status" aria-atomic="true">
        工作区读取 · {description}
      </span>
      {'retry' in progress && (
        <button type="button" onClick={progress.retry}>
          重新连接
        </button>
      )}
      {progress.state === 'status' &&
        progress.status === 'completed' &&
        progress.readResult && (
          <WorkspaceReadPreviewPanel readPreview={progress.readResult} />
        )}
      <button
        type="button"
        aria-label="收起工作区读取进度"
        onClick={progress.dismiss}
      >
        收起
      </button>
    </div>
  )
}
