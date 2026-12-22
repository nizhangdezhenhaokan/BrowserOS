/** 普通模型步骤和辅助摘要共用的接纳边界，实际占用随请求一起提交。 */
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import { modelCount } from '@browseros/harness-core-api/ports/model-data'
import type { PersistenceTransaction } from '@browseros/harness-core-api/ports/persistence'
import type { ContextEvidence } from '@browseros/harness-protocol/app/inspection'
import { captureBudget } from '../access/execution-data'

type AdmitModelAttempt = PersistenceTransaction['modelAttempts']['admit']

export function createModelAttemptBudget(context: TurnExecutionContext) {
  // 在准备模型前捕获已接纳的预算。仓储在写事务中与原接纳记录核对。
  const expectedBudget = captureBudget(context.budget)
  const { signal } = context

  return async (
    tx: PersistenceTransaction,
    attempt: Parameters<AdmitModelAttempt>[0],
    inputUpperBoundTokens: number | undefined,
    contextEvidence?: ContextEvidence,
  ): Promise<boolean> => {
    if (signal.aborted) return false
    return tx.modelAttempts.admit(attempt, {
      expectedBudget,
      ...(contextEvidence && { contextEvidence }),
      inputUpperBoundTokens:
        inputUpperBoundTokens === undefined
          ? null
          : modelCount(inputUpperBoundTokens),
    })
  }
}
