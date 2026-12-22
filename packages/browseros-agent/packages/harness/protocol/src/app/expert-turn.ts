import { z } from 'zod'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { AgentExpertSkillsParamsSchema } from './agent'
import {
  ApprovalRespondParamsSchema,
  ApprovalRespondResultSchema,
  canRecordApproval,
  PendingApprovalSchema,
} from './approval'
import { SignedTurnTextSchema } from './common'
import { TurnStartResultSchema, TurnStatusSchema } from './turn'

export const EXPERT_TURN_AGENT = 'native-expert-text'

/** 原目录引用只用于选择。执行范围、模型、路由和凭据由 Host 另行决定。 */
export const ExpertTurnSelectionSchema = AgentExpertSkillsParamsSchema.out
export type ExpertTurnSelection = z.infer<typeof ExpertTurnSelectionSchema>

const identity = z.string().min(1).max(128)
export const ExpertTurnTextSchema = SignedTurnTextSchema
export const ExpertTurnStartParamsSchema = ExpertTurnSelectionSchema.extend({
  threadId: identity,
  clientRequestId: identity,
  text: ExpertTurnTextSchema,
})
export type ExpertTurnStartParams = z.infer<typeof ExpertTurnStartParamsSchema>

/** 会话仅保存正文摘要。Host 从原接纳还原文本，并核验完整的规范化请求。 */
export const ExpertTurnAdmissionParamsSchema = ExpertTurnStartParamsSchema.omit(
  { text: true },
).extend({ textDigest: z.string().regex(/^[a-f0-9]{64}$/u) })
export type ExpertTurnAdmissionParams = z.infer<
  typeof ExpertTurnAdmissionParamsSchema
>
/** 核对沿用完整原请求。null 只表示本次未查到，不是再次发包的许可。 */
export const ExpertTurnAdmissionResultSchema = z.strictObject({
  receipt: TurnStartResultSchema.nullable(),
})
export type ExpertTurnAdmissionResult = z.infer<
  typeof ExpertTurnAdmissionResultSchema
>
export const ExpertTurnTargetSchema = ExpertTurnAdmissionParamsSchema.extend({
  turnId: identity,
  acceptedSeq: z.int().positive(),
})
export type ExpertTurnTarget = z.infer<typeof ExpertTurnTargetSchema>
export const ExpertTurnApprovalParamsSchema = ExpertTurnTargetSchema.extend(
  ApprovalRespondParamsSchema.out.pick({
    approvalId: true,
    invocationId: true,
    decision: true,
  }).shape,
)
export type ExpertTurnApprovalParams = z.infer<
  typeof ExpertTurnApprovalParamsSchema
>

const publicText = z.string().max(2048)
const external = { source: z.literal('external-agent-data') }
export const ExpertTaskObservationSchema = z.strictObject({
  ...external,
  kind: z.literal('task'),
  taskId: z.uuidv4(),
  text: publicText,
  state: z.enum([
    'submitted',
    'working',
    'completed',
    'failed',
    'canceled',
    'input-required',
    'rejected',
    'auth-required',
  ]),
})

/** 仅展示首次发送得到的有界文本及本地句柄。远端 Task 状态与根 Turn 相互独立。 */
export const ExpertFirstReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...external,
    kind: z.literal('message'),
    text: publicText.refine((text) => !!text.trim()),
  }),
  ExpertTaskObservationSchema,
  z.strictObject({ kind: z.literal('unconfirmed') }),
])
export type ExpertFirstReply = z.infer<typeof ExpertFirstReplySchema>

export const ExpertTurnViewSchema = ExpertTurnTargetSchema.extend({
  approvalText: ExpertTurnTextSchema.nullable(),
  status: TurnStatusSchema,
  throughSeq: z.int().positive(),
  pending: PendingApprovalSchema.nullable(),
  decision: ApprovalRespondResultSchema.nullable(),
  reply: ExpertFirstReplySchema.nullable(),
}).refine((view) => {
  const { pending, decision, reply, threadId, turnId } = view
  const proof = pending ?? decision
  return (
    view.throughSeq >= view.acceptedSeq &&
    (!proof || (proof.threadId === threadId && proof.turnId === turnId)) &&
    !!pending === (view.approvalText !== null) &&
    (!pending ||
      (!decision &&
        !reply &&
        pending.toolName === 'call_expert_agent' &&
        !pending.delegationId &&
        canRecordApproval(view.status))) &&
    (!decision ||
      (decision.decidedSeq > view.acceptedSeq &&
        decision.decidedSeq <= view.throughSeq)) &&
    (!reply || decision?.decision === 'approve_once')
  )
})
export type ExpertTurnView = z.infer<typeof ExpertTurnViewSchema>

const envelope = { jsonrpc: z.literal(JSON_RPC_VERSION), id: JsonRpcIdSchema }
function request<M extends string, S extends z.ZodType>(method: M, params: S) {
  return z.strictObject({ ...envelope, method: z.literal(method), params })
}
function response<S extends z.ZodType>(result: S) {
  return z.strictObject({ ...envelope, result })
}

export const ExpertTurnCapabilitySchema = ExpertTurnSelectionSchema.extend({
  available: z.boolean(),
})
export type ExpertTurnCapability = z.infer<typeof ExpertTurnCapabilitySchema>
export const ExpertTurnCapabilityRequestSchema = JsonValueSchema.pipe(
  request('expert/turn/capability', ExpertTurnSelectionSchema),
)
export const ExpertTurnCapabilitySuccessResponseSchema = JsonValueSchema.pipe(
  response(ExpertTurnCapabilitySchema),
)
export const ExpertTurnThreadCreateRequestSchema = JsonValueSchema.pipe(
  request('expert/turn/thread/create', ExpertTurnSelectionSchema),
)
export const ExpertTurnStartRequestSchema = JsonValueSchema.pipe(
  request('expert/turn/start', ExpertTurnStartParamsSchema),
)
export const ExpertTurnAdmissionRequestSchema = JsonValueSchema.pipe(
  request('expert/turn/admission', ExpertTurnAdmissionParamsSchema),
)
export const ExpertTurnAdmissionSuccessResponseSchema = JsonValueSchema.pipe(
  response(ExpertTurnAdmissionResultSchema),
)
export const ExpertTurnReadRequestSchema = JsonValueSchema.pipe(
  request('expert/turn/read', ExpertTurnTargetSchema),
)
export const ExpertTurnReadSuccessResponseSchema = JsonValueSchema.pipe(
  response(ExpertTurnViewSchema),
)
export const ExpertTurnApprovalRequestSchema = JsonValueSchema.pipe(
  request('expert/turn/approval/respond', ExpertTurnApprovalParamsSchema),
)
export const ExpertTurnInterruptRequestSchema = JsonValueSchema.pipe(
  request('expert/turn/interrupt', ExpertTurnTargetSchema),
)

/** 只提交本主体原根引用。Host 在观察启用时给出已复核的规范目标，不交付正文或内部管理线程。 */
export const ExpertTurnWatchParamsSchema = ExpertTurnTargetSchema.pick({
  threadId: true,
  turnId: true,
  acceptedSeq: true,
})
export type ExpertTurnWatchParams = z.infer<typeof ExpertTurnWatchParamsSchema>
const watchId = z.uuidv4()
export const ExpertTurnWatchResultSchema = z.strictObject({
  watchId,
  target: ExpertTurnTargetSchema,
})
export type ExpertTurnWatchResult = z.infer<typeof ExpertTurnWatchResultSchema>
export const ExpertTurnWatchRequestSchema = JsonValueSchema.pipe(
  request('expert/turn/watch', ExpertTurnWatchParamsSchema),
)
export const ExpertTurnWatchSuccessResponseSchema = JsonValueSchema.pipe(
  response(ExpertTurnWatchResultSchema),
)
const release = ExpertTurnWatchParamsSchema.extend({ watchId })
export type ExpertTurnUnwatchParams = z.infer<typeof release>
export const ExpertTurnUnwatchRequestSchema = JsonValueSchema.pipe(
  request('expert/turn/unwatch', release),
)
const released = z.strictObject({
  status: z.enum(['unsubscribed', 'not_found']),
})
export type ExpertTurnUnwatchResult = z.infer<typeof released>
export const ExpertTurnUnwatchSuccessResponseSchema = JsonValueSchema.pipe(
  response(released),
)
const change = z.strictObject({
  watchId,
  status: z.enum(['changed', 'revoked']),
})
export type ExpertTurnChanged = z.infer<typeof change>
export const ExpertTurnChangedNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.literal('expert/turn/changed'),
    params: change,
  }),
)
