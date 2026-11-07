/**
 * Turn 的纯状态规则，状态与终态分类直接复用 protocol。
 * 这里只判断迁移路径，不处理等待解除、退出监督、授权或持久提交。
 */

import {
  isTerminalTurnStatus,
  type TurnStatus,
} from '@browseros/harness-protocol/app/turn'

/** 完整覆盖协议状态；新增状态时必须显式决定出边，不能默认放行。 */
const allowedTurnTransitions: Readonly<
  Record<TurnStatus, readonly TurnStatus[]>
> = {
  // 未启动也可能取消、启动失败，或被恢复流程确认异常中断。
  created: ['running', 'cancelling', 'failed', 'interrupted'],
  running: [
    'waiting_approval',
    'waiting_remote',
    'cancelling',
    'completed',
    'failed',
    'interrupted',
  ],
  // 等待解除或撤回且必要收尾完成后可直接结算，不要求补造 running 进展。
  waiting_approval: [
    'running',
    'cancelling',
    'completed',
    'failed',
    'interrupted',
  ],
  waiting_remote: [
    'running',
    'cancelling',
    'completed',
    'failed',
    'interrupted',
  ],
  // 已接纳取消后保持取消路径；迟到的操作结果仍由对应账本如实保存。
  cancelling: ['cancelled', 'interrupted'],
  // 终态不可重开，同态确认也不产生一次新迁移。
  completed: [],
  failed: [],
  cancelled: [],
  interrupted: [],
}

/**
 * 判断两个已校验状态间是否允许迁移，同态返回 false。
 * true 不代表真实等待已解除或活动已退出；Controller 仍须核对并同事务提交。
 */
export function canTransitionTurnStatus(
  from: TurnStatus,
  to: TurnStatus,
): boolean {
  return allowedTurnTransitions[from].includes(to)
}

/**
 * 判断已提交状态是否占用 Thread 活跃槽位，created 与 cancelling 都占用。
 * 这里只分类，不证明退出或提交已确认，也不负责释放实际槽位。
 */
export function occupiesActiveTurnSlot(status: TurnStatus): boolean {
  return !isTerminalTurnStatus(status)
}
