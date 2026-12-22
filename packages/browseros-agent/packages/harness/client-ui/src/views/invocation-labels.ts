import type { ApprovalDecision } from '@browseros/harness-protocol/app/approval'
import type {
  ApprovalItemStatus,
  ToolInvocationStatus,
} from '@browseros/harness-protocol/app/item'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'

export type Label = [StateDotState, string]
export const approval: Record<
  Exclude<ApprovalItemStatus, 'decided'> | ApprovalDecision,
  Label
> = {
  pending: ['warning', '尚无决定'],
  approve_once: ['done', '已批准一次'],
  reject: ['warning', '已拒绝'],
  cancelled: ['warning', '已取消'],
  expired: ['warning', '已过期'],
}
export const tool: Record<ToolInvocationStatus, Label> = {
  prepared: ['ongoing', '准备中'],
  authorized: ['ongoing', '已授权'],
  dispatched: ['ongoing', '已派发'],
  succeeded: ['done', '成功'],
  failed: ['error', '失败'],
  cancelled: ['warning', '已取消'],
  indeterminate: ['warning', '结果待核对'],
}
