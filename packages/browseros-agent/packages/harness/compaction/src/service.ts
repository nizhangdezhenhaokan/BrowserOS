/** 编排一次压缩候选，模型调用交给 Core 提供的回调。 */
import type { CompactionService } from '@browseros/harness-core-api/ports/compaction'
import { checkpointUnitId } from '@browseros/harness-core-api/ports/context-data'
import { buildCompactionCheckpoint } from './checkpoints/checkpoint'
import {
  buildSummarizationInput,
  SUMMARY_STRATEGY,
  validateSummaryResult,
} from './strategies/summarize'
import { validateCompactionPlan } from './validation/validate-plan'

/** 本地报告取消，无须转交原信号的私有原因。 */
function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('上下文压缩已取消', 'AbortError')
}

export function createCompactionService(): CompactionService {
  return Object.freeze<CompactionService>({
    async compact(request) {
      const { signal } = request
      throwIfCancelled(signal)

      const { plan, history, compactionId, runModel } = request
      const validated = validateCompactionPlan(plan, history)
      checkpointUnitId(validated.history, compactionId)
      const input = buildSummarizationInput(validated)
      throwIfCancelled(signal)

      let result: Awaited<ReturnType<typeof runModel>>
      try {
        // 即使取消，也等待原回调收尾，结算仍由 Core 负责。
        result = await runModel(input, signal)
      } finally {
        throwIfCancelled(signal)
      }

      const summary = validateSummaryResult(result)
      return buildCompactionCheckpoint(validated, summary, {
        ...SUMMARY_STRATEGY,
        compactionId,
      })
    },
  })
}
