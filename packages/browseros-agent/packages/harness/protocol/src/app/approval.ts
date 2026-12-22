import { z } from 'zod'
import type { JsonRpcRequest, JsonRpcSuccessResponse } from '../rpc/messages'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import type { TurnStatus } from './turn'

/** 客户端提交持久审批决定的方法名。 */
export const APPROVAL_RESPOND_METHOD = 'approval/respond' as const

/** 仅批准当前调用一次或拒绝，不提供会话级和永久放行选项。 */
export const ApprovalDecisionSchema = z.enum(['approve_once', 'reject'])

/** 原任务视图与审批事务共用状态检查，停止收尾期间不再展示待答复的提示。 */
export function canRecordApproval(status: TurnStatus) {
  return status === 'running' || status === 'waiting_approval'
}

/** 审批决定类型，由 Schema 单向推导。 */
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>

/** 服务端发布的待决审批，供后续持久事件与重连查询复用。 */
export const PendingApprovalSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 服务端生成的持久审批身份，不等同本次 RPC id。 */
    approvalId: z.string().min(1),
    /** 宿主确认的 Profile 归属，不能由响应参数切换。 */
    profileId: z.string().min(1),
    /** 实际需要审批的线程，子委派使用子线程身份。 */
    threadId: z.string().min(1),
    /** 实际需要审批的执行轮次。 */
    turnId: z.string().min(1),
    /** 此审批唯一绑定的工具调用。 */
    invocationId: z.string().min(1),
    /** 需要审批的工具名称。 */
    toolName: z.string().min(1),
    /** 向用户说明本次操作为何需要审批。 */
    reason: z.string().min(1),
    /** 服务端规范化参数的摘要，作为不透明字符串展示或关联。 */
    argumentsDigest: z.string().min(1),
    /** 脱敏参数说明，可为空，不传递凭据或完整内部参数。 */
    argumentsSummary: z.string(),
    /** 可读资源范围说明，不是有效 grant 或机器授权规则。 */
    resourceScopeSummary: z.string().min(1),
    /** 审批创建时绑定的策略版本，由服务端核对当前有效性。 */
    policyRevision: z.string().min(1),
    /** 创建时间，使用 Unix 毫秒安全整数。 */
    requestedAt: z.int().nonnegative(),
    /** 有效截止时间，必须晚于创建时间，是否已到期由服务端判断。 */
    expiresAt: z.int().nonnegative(),
    /** 可选父委派记录；审批仍绑定实际子 Thread/Turn/invocation。 */
    delegationId: z.string().min(1).exactOptional(),
  }),
).refine((approval) => approval.expiresAt > approval.requestedAt, {
  path: ['expiresAt'],
  error: '审批截止时间必须晚于创建时间',
})

/** 待决审批数据，不是完整数据库记录或可直接派发的授权。 */
export type PendingApproval = z.infer<typeof PendingApprovalSchema>

/** 审批响应只回传目标与决定，不允许覆盖参数、资源或策略绑定。 */
export const ApprovalRespondParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 用户当前回答的持久审批身份，也是决定去重的依据。 */
    approvalId: z.string().min(1),
    /** 预期的实际审批线程，服务端核对归属与权限。 */
    threadId: z.string().min(1),
    /** 预期的实际执行轮次，不能用父 Turn 代替子 Turn。 */
    turnId: z.string().min(1),
    /** 预期的具体工具调用，不能把决定复用到其他调用。 */
    invocationId: z.string().min(1),
    /** 一次性决定；拒绝不隐式中断整个 Turn。 */
    decision: ApprovalDecisionSchema,
  }),
)

/** approval/respond 的参数。 */
export type ApprovalRespondParams = z.infer<typeof ApprovalRespondParamsSchema>

/** 只读核对和原答复使用同一组持久审批身份。 */
export const ApprovalTargetSchema = ApprovalRespondParamsSchema.out.omit({
  decision: true,
})

export type ApprovalTarget = z.infer<typeof ApprovalTargetSchema>

export function matchesApprovalTarget(
  left: ApprovalTarget,
  right: ApprovalTarget,
) {
  return (
    left.approvalId === right.approvalId &&
    left.threadId === right.threadId &&
    left.turnId === right.turnId &&
    left.invocationId === right.invocationId
  )
}

/** 确认用户看到的是同一份待审内容，不能只比较按钮对应的 ID。 */
export function samePendingApproval(
  current: PendingApproval,
  shown: PendingApproval,
) {
  return (
    matchesApprovalTarget(current, shown) &&
    current.profileId === shown.profileId &&
    current.toolName === shown.toolName &&
    current.argumentsDigest === shown.argumentsDigest &&
    current.argumentsSummary === shown.argumentsSummary &&
    current.resourceScopeSummary === shown.resourceScopeSummary &&
    current.reason === shown.reason &&
    current.policyRevision === shown.policyRevision &&
    current.requestedAt === shown.requestedAt &&
    current.expiresAt === shown.expiresAt &&
    current.delegationId === shown.delegationId
  )
}

/** 决定持久提交的凭据，不表示当前仍有执行权限或工具已经执行。 */
export const ApprovalRespondResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 已记录决定对应的审批。 */
    approvalId: z.string().min(1),
    /** 审批所属线程。 */
    threadId: z.string().min(1),
    /** 审批所属执行。 */
    turnId: z.string().min(1),
    /** 审批绑定的调用。 */
    invocationId: z.string().min(1),
    /** 原样确认已经持久记录的决定。 */
    decision: ApprovalDecisionSchema,
    /** 只确认决定已记录；reject 也可以得到成功提交凭据。 */
    status: z.literal('recorded'),
    /** 决定提交时间，使用 Unix 毫秒安全整数。 */
    decidedAt: z.int().nonnegative(),
    /** 原决定事实所在的 Thread 事件序号，幂等重试保留该值。 */
    decidedSeq: z.int().positive(),
  }),
)

/** approval/respond 的成功结果。 */
export type ApprovalRespondResult = z.infer<typeof ApprovalRespondResultSchema>

/** 独立审批请求，避免以长期挂起的 RPC 响应保存审批状态。 */
export type ApprovalRespondRequest = Omit<
  JsonRpcRequest<ApprovalRespondParams>,
  'method' | 'params'
> & {
  /** 固定审批响应方法名。 */
  method: typeof APPROVAL_RESPOND_METHOD
  /** 必填目标与决定。 */
  params: ApprovalRespondParams
}

/** 提交审批决定的完整成功响应。 */
export type ApprovalRespondSuccessResponse =
  JsonRpcSuccessResponse<ApprovalRespondResult>

/** 校验完整审批请求，真实授权、有效期和幂等消费由服务端实现。 */
export const ApprovalRespondRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(APPROVAL_RESPOND_METHOD),
    params: ApprovalRespondParamsSchema,
  }),
) satisfies z.ZodType<ApprovalRespondRequest>

/** 校验完整成功响应，不接受 grant、工具结果或新的执行状态。 */
export const ApprovalRespondSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: ApprovalRespondResultSchema,
  }),
) satisfies z.ZodType<ApprovalRespondSuccessResponse>
