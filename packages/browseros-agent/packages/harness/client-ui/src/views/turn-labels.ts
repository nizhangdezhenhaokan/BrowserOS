import type { TurnStatus } from '@browseros/harness-protocol/app/turn'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'

/** 根执行的结束并不证明工具、网页摘要或远端专家业务成功。 */
export const turnLabels: Record<TurnStatus, [StateDotState, string]> = {
  created: ['ongoing', '已接纳'],
  running: ['ongoing', '运行中'],
  waiting_approval: ['warning', '等待审批'],
  waiting_remote: ['ongoing', '等待响应'],
  cancelling: ['ongoing', '正在取消'],
  completed: ['done', '任务已结束'],
  failed: ['error', '执行失败'],
  cancelled: ['done', '已取消'],
  interrupted: ['error', '已中断'],
}
