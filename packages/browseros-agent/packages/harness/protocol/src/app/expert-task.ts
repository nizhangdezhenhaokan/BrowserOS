import { z } from 'zod'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import {
  ApprovalRespondParamsSchema,
  ApprovalRespondResultSchema,
  ApprovalTargetSchema,
  canRecordApproval,
  PendingApprovalSchema,
} from './approval'
import {
  ExpertTaskObservationSchema,
  ExpertTurnTargetSchema,
} from './expert-turn'
import { isTerminalTurnStatus, TurnStatusSchema } from './turn'

/** 只有首次回执发布的本地句柄可用于查询和取消。无远端标识、端点或凭据。 */
export { ExpertTaskObservationSchema }
export type ExpertTaskObservation = z.infer<typeof ExpertTaskObservationSchema>
export function isTerminalExpertTask(state: ExpertTaskObservation['state']) {
  return (
    state === 'completed' ||
    state === 'failed' ||
    state === 'canceled' ||
    state === 'rejected'
  )
}

export const ExpertTaskTargetSchema = ExpertTurnTargetSchema.extend({
  taskId: ExpertTaskObservationSchema.shape.taskId,
})
export type ExpertTaskTarget = z.infer<typeof ExpertTaskTargetSchema>

/** 宿主回执、控制请求和只读结果必须指向同一原请求与本地任务句柄。 */
export function sameExpertTaskTarget(a: ExpertTaskTarget, b: ExpertTaskTarget) {
  return (
    a.taskId === b.taskId &&
    a.expertId === b.expertId &&
    a.expertRevision === b.expertRevision &&
    a.threadId === b.threadId &&
    a.turnId === b.turnId &&
    a.clientRequestId === b.clientRequestId &&
    a.textDigest === b.textDigest &&
    a.acceptedSeq === b.acceptedSeq
  )
}

/** 查询和取消共用一条管理线程。比较版本是最近一次管理接纳的序号，未接纳时为零。 */
const version = z.int().nonnegative()
export const ExpertTaskRefreshParamsSchema = ExpertTaskTargetSchema.extend({
  expectedVersion: version,
})
export type ExpertTaskRefreshParams = z.infer<
  typeof ExpertTaskRefreshParamsSchema
>
export const ExpertTaskRefreshResultSchema =
  ExpertTaskRefreshParamsSchema.extend({
    version: z.int().positive(),
  }).refine((receipt) => receipt.version > receipt.expectedVersion)
export type ExpertTaskRefreshResult = z.infer<
  typeof ExpertTaskRefreshResultSchema
>

/** 风险确认只请求一次接纳。外部副作用仍需针对实际工具调用单独审批。 */
export const ExpertTaskCancelParamsSchema =
  ExpertTaskRefreshParamsSchema.extend({
    confirmed: z.literal(true),
  })
export type ExpertTaskCancelParams = z.infer<
  typeof ExpertTaskCancelParamsSchema
>
export const ExpertTaskCancelResultSchema =
  ExpertTaskRefreshResultSchema.safeExtend({
    confirmed: z.literal(true),
  })
export type ExpertTaskCancelResult = z.infer<
  typeof ExpertTaskCancelResultSchema
>

export const ExpertTaskCancelApprovalParamsSchema =
  ExpertTaskTargetSchema.extend({
    version: z.int().positive(),
    approval: ApprovalRespondParamsSchema,
  })
export type ExpertTaskCancelApprovalParams = z.infer<
  typeof ExpertTaskCancelApprovalParamsSchema
>

/** threadId、turnId 属于独立的本地管理执行。只有核验过的 observation 能更新远端状态。 */
export const ExpertCancellationSchema = z
  .strictObject({
    expectedVersion: version,
    version: z.int().positive(),
    threadId: ExpertTurnTargetSchema.shape.threadId,
    turnId: ExpertTurnTargetSchema.shape.turnId,
    status: TurnStatusSchema,
    pending: PendingApprovalSchema.nullable(),
    decision: ApprovalRespondResultSchema.nullable(),
    // 审批答复未确认时，只有原审批的持久关闭事实可证明它已不可能派发。
    closed: ApprovalTargetSchema.extend({
      status: z.enum(['expired', 'cancelled']),
    }).exactOptional(),
    outcome: z.enum(['active', 'not-dispatched', 'unconfirmed', 'settled']),
    observation: ExpertTaskObservationSchema.nullable(),
  })
  .refine(
    ({
      version,
      expectedVersion,
      threadId,
      turnId,
      status,
      pending,
      decision,
      closed,
      outcome,
      observation,
    }) => {
      const proof = pending ?? decision ?? closed
      return (
        version > expectedVersion &&
        (!proof || (proof.threadId === threadId && proof.turnId === turnId)) &&
        (!pending ||
          (!decision &&
            canRecordApproval(status) &&
            pending.toolName === 'cancel_expert_task' &&
            !pending.delegationId)) &&
        (!decision || decision.decidedSeq > version) &&
        (!closed || (!pending && !decision && outcome === 'not-dispatched')) &&
        (outcome === 'active') === !isTerminalTurnStatus(status) &&
        (outcome === 'settled') === !!observation &&
        (status === 'completed') === !!observation &&
        ((outcome !== 'settled' && outcome !== 'unconfirmed') ||
          decision?.decision === 'approve_once')
      )
    },
  )
export type ExpertCancellation = z.infer<typeof ExpertCancellationSchema>

/** 查询失败或进行中时保留上次已核验的成功结果，首次回执始终由 expert/turn/read 提供。 */
export const ExpertTaskViewSchema = ExpertTaskTargetSchema.extend({
  version,
  phase: z.enum(['initial', 'refreshing', 'updated', 'failed']),
  observedVersion: version,
  latest: ExpertTaskObservationSchema.nullable(),
  cancellation: z
    .strictObject({
      canRefresh: z.boolean(),
      receipt: ExpertCancellationSchema.nullable(),
    })
    .exactOptional(),
}).refine(
  ({
    taskId,
    version,
    phase,
    observedVersion,
    latest,
    cancellation,
    threadId,
  }) =>
    (cancellation?.canRefresh !== false || version === 0) &&
    (!cancellation?.receipt ||
      (cancellation.receipt.threadId !== threadId &&
        cancellation.receipt.version !== version &&
        (cancellation.receipt.version < version ||
          cancellation.receipt.expectedVersion >= version) &&
        (!latest ||
          !isTerminalExpertTask(latest.state) ||
          cancellation.receipt.version < observedVersion) &&
        (!cancellation.receipt.observation ||
          !isTerminalExpertTask(cancellation.receipt.observation.state) ||
          cancellation.receipt.version > version) &&
        (!cancellation.receipt.observation ||
          cancellation.receipt.observation.taskId === taskId) &&
        (cancellation.receipt.outcome !== 'active' ||
          (phase !== 'refreshing' && cancellation.receipt.version > version)) &&
        (phase !== 'refreshing' || version > cancellation.receipt.version))) &&
    (version === 0) === (phase === 'initial') &&
    (observedVersion === 0) === (latest === null) &&
    (!latest || latest.taskId === taskId) &&
    observedVersion <= version &&
    (version === 0 || (phase === 'updated') === (observedVersion === version)),
)
export type ExpertTaskView = z.infer<typeof ExpertTaskViewSchema>

export function expertTaskVersion(view: ExpertTaskView) {
  return Math.max(view.version, view.cancellation?.receipt?.version ?? 0)
}

/** 较晚的核验结果决定远端状态。保留独立的最近查询正文，空的取消回执不会将其覆盖。 */
export function expertTaskState(
  view: ExpertTaskView,
  initial: ExpertTaskObservation['state'],
) {
  const cancel = view.cancellation?.receipt
  return cancel?.observation && cancel.version > view.observedVersion
    ? cancel.observation.state
    : (view.latest?.state ?? initial)
}

export function canCancelExpertTask(
  view: ExpertTaskView,
  initial: ExpertTaskObservation['state'],
) {
  const control = view.cancellation
  return (
    !!control &&
    view.phase !== 'refreshing' &&
    !isTerminalExpertTask(expertTaskState(view, initial)) &&
    (!control.receipt || control.receipt.outcome === 'not-dispatched')
  )
}

const envelope = { jsonrpc: z.literal(JSON_RPC_VERSION), id: JsonRpcIdSchema }
export const ExpertTaskReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('expert/task/read'),
    params: ExpertTaskTargetSchema,
  }),
)
export const ExpertTaskReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    result: ExpertTaskViewSchema,
  }),
)
export const ExpertTaskRefreshRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('expert/task/refresh'),
    params: ExpertTaskRefreshParamsSchema,
  }),
)
export const ExpertTaskRefreshSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    result: ExpertTaskRefreshResultSchema,
  }),
)
export const ExpertTaskCancelRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('expert/task/cancel'),
    params: ExpertTaskCancelParamsSchema,
  }),
)
export const ExpertTaskCancelSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({ ...envelope, result: ExpertTaskCancelResultSchema }),
)
export const ExpertTaskCancelApprovalRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('expert/task/cancel/approval/respond'),
    params: ExpertTaskCancelApprovalParamsSchema,
  }),
)
