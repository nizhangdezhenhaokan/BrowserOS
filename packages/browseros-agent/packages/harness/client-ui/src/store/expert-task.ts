import {
  type ExpertCancellation,
  type ExpertTaskObservation,
  expertTaskState,
  isTerminalExpertTask,
} from '@browseros/harness-protocol/app/expert-task'
import type { ExpertTurnView } from '@browseros/harness-protocol/app/expert-turn'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import type { ExpertTaskSnapshot } from './expert-turn'

export const remoteStatus: Record<
  ExpertTaskObservation['state'],
  [StateDotState, string]
> = {
  submitted: ['ongoing', '已提交'],
  working: ['ongoing', '处理中'],
  completed: ['done', '已完成'],
  failed: ['error', '失败'],
  canceled: ['done', '已取消'],
  'input-required': ['warning', '等待输入'],
  rejected: ['error', '已拒绝'],
  'auth-required': ['warning', '等待授权'],
}

/** 与 Shell 共用一次会话观察。查询执行失败和远端任务失败分别展示。 */
export function expertProgress({
  phase,
  task,
  busy,
}: Pick<ExpertTaskSnapshot, 'phase' | 'busy'> & {
  task: Pick<ExpertTaskSnapshot['task'], 'attempt'>
}) {
  if (
    phase.state !== 'ready' ||
    phase.view.reply?.kind !== 'task' ||
    !phase.remote
  )
    return undefined
  if (phase.remote === 'unavailable') return { unavailable: true } as const
  const { phase: status, taskId } = phase.remote
  if (taskId !== phase.view.reply.taskId) return undefined
  const state = expertTaskState(phase.remote, phase.view.reply.state)
  const [dot, label] = remoteStatus[state]
  const pending =
    busy ||
    status === 'refreshing' ||
    phase.remote.cancellation?.receipt?.outcome === 'active' ||
    task.attempt === 'cancel' ||
    task.attempt === 'cancel-approval'
  const notice =
    status === 'refreshing'
      ? '正在查询远端任务…'
      : task.attempt === 'query'
        ? '未确认本次查询接纳，当前显示最近记录。'
        : status === 'failed'
          ? '查询失败，仍显示上次核验的状态。'
          : null
  return {
    unavailable: false,
    state,
    dot,
    label,
    pending,
    notice,
    terminal: isTerminalExpertTask(state),
    canRefresh: phase.remote.cancellation?.canRefresh !== false,
  } as const
}

export const local = {
  created: '已接纳',
  running: '运行中',
  waiting_approval: '等待审批',
  waiting_remote: '等待回复',
  cancelling: '正在停止',
  completed: '本地执行已结束',
  failed: '本地执行失败',
  cancelled: '本地执行已取消',
  interrupted: '本地执行已中断',
}

export function describeExpertTurn(view: ExpertTurnView) {
  if (view.pending) return '等待审批'
  if (view.decision?.decision === 'reject') return '已拒绝'
  if (view.reply?.kind === 'unconfirmed') return '首次执行回执未确认'
  if (view.status === 'completed' && !view.reply)
    return '本地已结束，未取得首次回执'
  return local[view.status]
}

export function describeExpertCancellation(
  receipt: ExpertCancellation,
  canRefresh: boolean,
  terminal: boolean,
) {
  if (receipt.decision?.decision === 'reject')
    return '已拒绝取消，未发送远端取消请求。'
  if (receipt.closed?.status === 'expired')
    return '取消审批已到期，未发送远端取消请求。'
  if (receipt.outcome === 'not-dispatched') return '取消调用未派发。'
  if (receipt.outcome === 'active') {
    if (receipt.decision) return '取消已批准，正在等待调用结算。'
    return receipt.pending
      ? '取消已接纳，等待审批。'
      : '取消已接纳，正在核对审批状态。'
  }
  const check = canRefresh && !terminal ? '可刷新远端任务核实。' : ''
  if (!receipt.observation) return `取消调用结果未确认，不会重复发送。${check}`
  const state = receipt.observation.state
  if (!isTerminalExpertTask(state))
    return terminal
      ? '取消调用已结算，远端终态已由后续查询确认。'
      : `取消调用已结算，远端尚未确认终态。${check}`
  return `取消调用已结算，远端任务${remoteStatus[state][1]}。`
}
