import type {
  QuestionAnswer,
  QuestionSnapshot,
  QuestionTarget,
  QuestionTurnTarget,
} from '@browseros/harness-protocol/domain/question'

/** 持久问答绑定原工具核销，进程内唤醒句柄由 Interaction 持有。 */
export interface QuestionBinding {
  readonly snapshot: QuestionSnapshot
  readonly hostEpoch: string
  readonly agentInstanceId: string
  readonly claimRevision: string
}

export interface QuestionReader {
  readonly read: (target: QuestionTarget) => Promise<QuestionBinding | null>
  readonly pending: (
    target: QuestionTurnTarget,
  ) => Promise<QuestionSnapshot | null>
}

export type QuestionClosure = 'expired' | 'cancelled' | 'interrupted'

export interface QuestionWriter {
  readonly open: (binding: QuestionBinding) => Promise<boolean>
  readonly answer: (
    request: QuestionAnswer,
  ) => Promise<QuestionSnapshot | 'conflict' | 'invalid' | null>
  readonly close: (
    target: QuestionTarget,
    reason: QuestionClosure,
  ) => Promise<void>
  /** 复用正常 Turn 结算和旧 Host 启动恢复事务。 */
  readonly closeForTurn: (
    target: QuestionTurnTarget,
    reason: 'cancelled' | 'interrupted',
  ) => Promise<void>
}
