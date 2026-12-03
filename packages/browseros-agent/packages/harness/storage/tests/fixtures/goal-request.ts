import type { GoalCreate } from '@browseros/harness-protocol/domain/goal'

export const goalText = '任务已完成'

/** 固定助手文本便于从独立 SQLite 连接核对判定。 */
export function goalRequest(
  threadId: string,
  requestId = 'original',
): GoalCreate {
  return {
    threadId,
    requestId,
    deadlineAt: Date.now() + 60_000,
    budget: { maxModelAttempts: 1, maxToolCalls: 0 },
    input: [{ type: 'text', text: '执行持久 Goal' }],
    successCondition: { kind: 'assistant-text-equals', text: goalText },
  }
}
