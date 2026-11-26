/** Core 与上下文压缩服务之间的进程内数据和单次回调。 */
import type {
  ContextCompactionCheckpoint,
  ContextCompactionPlan,
  ContextHistorySnapshot,
} from './context'
import type { ModelInput, ModelResult } from './model'

/** 摘要沿用规范模型输入，静态关闭工具提议。 */
export type CompactionModelInput = ModelInput & {
  readonly tools: readonly []
  readonly toolChoice: 'none'
}

/** 单次候选在 Core 已核对的执行范围内开始。 */
export interface CompactionRequest {
  /** Context 返回的固定候选，服务须核对完整原历史边界及覆盖范围。 */
  readonly plan: ContextCompactionPlan
  /** 可信 Core 物化的有效历史，必须与本次执行及计划处于同一边界。 */
  readonly history: ContextHistorySnapshot
  /** Core 为待提交检查点分配的固定身份，独立于模型请求及 attempt。 */
  readonly compactionId: ContextCompactionCheckpoint['compactionId']
  /** Core 合并 Turn、单次压缩取消和期限后提供的只读信号。 */
  readonly signal: AbortSignal
  /**
   * Core 在原 Turn 下监督一次 compaction attempt，检查授权和预算，派发前记录请求。
   * 等待该次调用收尾并确认结果与用量结算后才交付 completed；取消、故障或未确认时拒绝。
   * 只接收数据输入，策略仍须检查完成原因和文本，服务须转发本次 signal。
   */
  readonly runModel: (
    input: CompactionModelInput,
    signal: AbortSignal,
  ) => Promise<Extract<ModelResult, { status: 'completed' }>>
}

/** 本次压缩的冻结候选，交由 Core 复核并提交。 */
export interface CompactionResult {
  /** 带原边界、直接覆盖单元及策略版本的待提交检查点。 */
  readonly checkpoint: ContextCompactionCheckpoint
  /** 在原观察点替换区间后的候选历史，提交后仍须重新组装和计量。 */
  readonly effectiveHistory: ContextHistorySnapshot
}

/** 校验、组装摘要输入并构造检查点的窄端口。 */
export interface CompactionService {
  /**
   * 已取消时直接拒绝；校验通过后至多调用一次 runModel。
   * 等待已启动的回调收尾，并在构造候选前再次检查取消。
   * 只有成功构造候选才返回；Core 在写事务内复核原历史版本和执行资格。
   */
  readonly compact: (request: CompactionRequest) => Promise<CompactionResult>
}
