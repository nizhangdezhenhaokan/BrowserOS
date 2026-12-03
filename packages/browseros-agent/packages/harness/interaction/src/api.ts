import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type {
  QuestionAnswer,
  QuestionReceipt,
  QuestionSnapshot,
  QuestionTarget,
  QuestionTurnTarget,
} from '@browseros/harness-protocol/domain/question'

export type InteractionCaller = Extract<CallerContext, { type: 'internal' }>

export interface InteractionAccess {
  readonly resolveScope: (
    caller: InteractionCaller,
    target: QuestionTurnTarget,
    operation: 'read' | 'answer',
    signal: AbortSignal,
  ) => Promise<PersistenceScope | null>
}

/** 可信 Host 可重新查询持久问题并答复原调用。 */
export interface InteractionService {
  readonly pending: (
    caller: InteractionCaller,
    target: QuestionTurnTarget,
  ) => Promise<RuntimeResult<QuestionSnapshot | null>>
  readonly read: (
    caller: InteractionCaller,
    target: QuestionTarget,
  ) => Promise<RuntimeResult<QuestionSnapshot>>
  readonly answer: (
    caller: InteractionCaller,
    request: QuestionAnswer,
  ) => Promise<RuntimeResult<QuestionReceipt>>
}
