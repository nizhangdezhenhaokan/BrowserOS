import type {
  GoalCreate,
  GoalReceipt,
  GoalSnapshot,
  GoalTarget,
} from '@browseros/harness-protocol/domain/goal'
import {
  type AgentJobRequest,
  AgentJobRequestSchema,
} from '@browseros/harness-protocol/domain/job'

export interface PersistedGoal {
  readonly request: GoalCreate
  readonly receipt: GoalReceipt
  readonly snapshot: GoalSnapshot
}

/** 同一 Goal 始终使用同一派生键和原执行输入。 */
export function goalAgentJobRequest(
  request: GoalCreate,
  goalId: string,
): AgentJobRequest {
  return AgentJobRequestSchema.parse({
    jobRequestId: `goal:${goalId}`,
    threadId: request.threadId,
    input: request.input,
    budget: request.budget,
    deadlineAt: request.deadlineAt,
  })
}

export interface GoalReader {
  readonly find: (requestId: string) => Promise<PersistedGoal | null>
  readonly atRevision: (
    target: GoalTarget,
    revision: number,
  ) => Promise<GoalSnapshot | null>
  readonly read: (target: GoalTarget) => Promise<PersistedGoal | null>
}

export interface GoalWriter {
  /** 只绑定本次事务新入队且与原请求逐项一致的 Agent Job。 */
  readonly insert: (
    request: GoalCreate,
    goalId: string,
    jobId: string,
  ) => Promise<PersistedGoal | 'conflict'>
}
