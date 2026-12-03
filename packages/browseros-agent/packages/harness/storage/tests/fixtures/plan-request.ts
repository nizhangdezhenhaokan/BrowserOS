import type { PlanCreate } from '@browseros/harness-protocol/domain/plan'

/** 让确认版本与原 Turn 的输入可由进程外 SQLite 查询核对。 */
export function planRequest(threadId: string, requestId = 'draft'): PlanCreate {
  return {
    threadId,
    requestId,
    node: {
      kind: 'agent',
      nodeId: 'first',
      budget: { maxModelAttempts: 1, maxToolCalls: 0 },
      input: [{ type: 'text', text: '执行确认后的计划' }],
    },
  }
}
