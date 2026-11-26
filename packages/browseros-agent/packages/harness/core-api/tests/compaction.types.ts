/** 仅由 tsc 核对压缩请求、回调和待提交结果的边界。 */
import type {
  CompactionModelInput,
  CompactionRequest,
  CompactionResult,
  CompactionService,
} from '@browseros/harness-core-api/ports/compaction'
import type {
  ContextCompactionCheckpoint,
  ContextCompactionPlan,
  ContextHistorySnapshot,
} from '@browseros/harness-core-api/ports/context'
import type { ModelResult } from '@browseros/harness-core-api/ports/model'
import { checkpoint, compacted, history, older, plan } from './context.types'
import { rootContext } from './execution-context.types'
import { call, completed, tool } from './model.types'

type Same<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false
type Assert<T extends true> = T

/** 确认共享计划、历史和检查点类型贯穿入口与结果。 */
export type ContractCoverage = [
  Assert<Same<CompactionRequest['plan'], ContextCompactionPlan>>,
  Assert<Same<CompactionRequest['history'], ContextHistorySnapshot>>,
  Assert<Same<CompactionResult['checkpoint'], ContextCompactionCheckpoint>>,
  Assert<Same<CompactionResult['effectiveHistory'], ContextHistorySnapshot>>,
  Assert<
    Same<
      ReturnType<CompactionRequest['runModel']>,
      Promise<Extract<ModelResult, { status: 'completed' }>>
    >
  >,
]

const summaryInput: CompactionModelInput = {
  instructions: [],
  messages: older.messages,
  tools: [],
  toolChoice: 'none',
}

/** 正常组合只向摘要回调传入数据和本次取消信号。 */
export const request: CompactionRequest = {
  plan,
  history,
  compactionId: checkpoint.compactionId,
  signal: rootContext.signal,
  runModel: async (_input, signal) => {
    signal.throwIfAborted()
    if (completed.status !== 'completed')
      throw new Error('模型 attempt 尚未完成')
    return completed
  },
}

/** 模拟的类型消费者组装候选，实际校验与提交由运行时各自完成。 */
export const service: CompactionService = {
  async compact(request) {
    await request.runModel(summaryInput, request.signal)
    return { checkpoint, effectiveHistory: compacted }
  },
}

/** 拒绝提供工具、指定普通 step 或把取消当成可用摘要结果。 */
export function rejectCallback(): void {
  // @ts-expect-error 摘要输入只能携带空工具列表。
  void request.runModel({ ...summaryInput, tools: [tool] }, request.signal)
  // @ts-expect-error 摘要模型的工具选择必须关闭。
  void request.runModel({ ...summaryInput, toolChoice: 'auto' }, request.signal)
  // @ts-expect-error 模型调用身份由 Core 在回调内分配。
  void request.runModel({ ...summaryInput, call }, request.signal)
  // @ts-expect-error 回调不能把取消报告作为成功结果交付。
  const cancelled: CompactionRequest['runModel'] = async () => ({
    status: 'cancelled',
    response: completed.response,
    usage: completed.usage,
    providerRequestId: null,
    error: null,
  })
  void cancelled
}

/** 候选只读，提交仍归 Core。 */
export function rejectOwnership(result: CompactionResult): void {
  const runModel = request.runModel
  // @ts-expect-error 压缩服务不提供持久提交入口。
  service.commit(result)
  // @ts-expect-error 消费者不能改变检查点的原历史边界。
  result.checkpoint.source.revision = 'another-history'
  // @ts-expect-error 端口只读，调用方不能替换已注入的回调。
  request.runModel = runModel
}
