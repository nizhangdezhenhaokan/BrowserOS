import { z } from 'zod'
import type { JsonRpcRequest, JsonRpcSuccessResponse } from '../rpc/messages'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { DriverKindSchema } from './capabilities'

/** 接纳新一轮执行的方法名。 */
export const TURN_START_METHOD = 'turn/start' as const

/** 查询指定执行快照的方法名。 */
export const TURN_READ_METHOD = 'turn/read' as const

/** 独立授权的根会话执行状态读取。 */
export const THREAD_TURN_READ_METHOD = 'thread/turn/read' as const

/** 显式中断指定执行的方法名。 */
export const TURN_INTERRUPT_METHOD = 'turn/interrupt' as const

/** Turn 生命周期；首期不包含 pause、steer 或等待子委派的新状态。 */
export const TurnStatusSchema = z.enum([
  'created',
  'running',
  'waiting_approval',
  'waiting_remote',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])

/** 执行状态类型，由 Schema 单向推导。 */
export type TurnStatus = z.infer<typeof TurnStatusSchema>

/** 明确终态；cancelling 仍占用线程的活跃执行槽位。 */
export const TurnTerminalStatusSchema = TurnStatusSchema.extract([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])

/** 终态类型，interrupted 表示异常中断，与用户取消分开。 */
export type TurnTerminalStatus = z.infer<typeof TurnTerminalStatusSchema>

/** 复用终态 Schema 的取值，避免分类集合和协议枚举分别维护。 */
const terminalTurnStatuses: ReadonlySet<TurnStatus> = new Set(
  TurnTerminalStatusSchema.options,
)

/** 判断并收窄终态类型，不执行状态迁移。 */
export function isTerminalTurnStatus(
  status: TurnStatus,
): status is TurnTerminalStatus {
  return terminalTurnStatuses.has(status)
}

/** 首期输入项仅接受文本，媒体和 artifact 引用随对应协议另行扩展。 */
export const TurnInputItemSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 输入项判别字段，不能传入角色、工具结果或授权。 */
    type: z.literal('text'),
    /** 非空原文，不自动 trim 或改写内容。 */
    text: z.string().min(1),
  }),
)

/** 单个输入项类型。 */
export type TurnInputItem = z.infer<typeof TurnInputItemSchema>

/** 一次执行至少提交一个输入项，并保留输入顺序。 */
export const TurnInputSchema = JsonValueSchema.pipe(
  z.array(TurnInputItemSchema).min(1),
)

/** 一次执行的输入类型。 */
export type TurnInput = z.infer<typeof TurnInputSchema>

/** 调用方请求的预算上限，只能收紧服务端策略，不是有效授权或已用量。 */
export const TurnBudgetLimitsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 最大 Loop 步数，0 表示不允许模型循环步骤。 */
    maxSteps: z.int().nonnegative().exactOptional(),
    /** 模型请求尝试上限，包括失败后的重试。 */
    maxModelAttempts: z.int().nonnegative().exactOptional(),
    /** 工具调用次数上限，0 表示不允许工具调用。 */
    maxToolCalls: z.int().nonnegative().exactOptional(),
    /** 本轮累计输入 token 上限。 */
    maxInputTokens: z.int().nonnegative().exactOptional(),
    /** 本轮累计输出 token 上限。 */
    maxOutputTokens: z.int().nonnegative().exactOptional(),
    /** 从接纳起计算的墙钟毫秒上限，包含审批和远端等待。 */
    timeoutMs: z.int().positive().exactOptional(),
    /** 本轮执行活动的并发上限，不放宽线程互斥或委派限制。 */
    maxConcurrency: z.int().positive().exactOptional(),
    /** 本轮新产出 artifact 的累计字节上限。 */
    maxArtifactBytes: z.int().nonnegative().exactOptional(),
  }),
)

/** 可选预算限制；省略字段沿用服务端策略，不自动填充默认值。 */
export type TurnBudgetLimits = z.infer<typeof TurnBudgetLimitsSchema>

/** 已接纳执行的脱敏错误摘要，与 RPC 请求错误分开。 */
export const TurnErrorSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 执行错误标识，不限定为 RPC 的九类业务错误。 */
    code: z.string().min(1),
    /** 可对客户端展示的简短错误，不包含凭据或原始堆栈。 */
    message: z.string().min(1),
  }),
)

/** 执行错误类型，不声明自动重做工具或整轮执行的权限。 */
export type TurnError = z.infer<typeof TurnErrorSchema>

/** 精确的 Thread/Turn 对，不能以“当前执行”代替。 */
const turnTarget = z.strictObject({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
})

const stateFields = z.strictObject({
  /** 当前已提交状态。 */
  status: TurnStatusSchema,
  /** 本轮接纳事实所在的 Thread 事件序号。 */
  acceptedSeq: z.int().positive(),
  /** 持久接纳时间，使用 Unix 毫秒安全整数。 */
  createdAt: z.int().nonnegative(),
  /** 实际开始执行的时间，尚未开始或未观察到时为 null。 */
  startedAt: z.int().nonnegative().nullable(),
  /** 进入任一终态的时间，非终态为 null。 */
  completedAt: z.int().nonnegative().nullable(),
})

/** 两种视图校验同一组状态字段，保留已落库 Turn 的字段顺序。 */
function checkTurnState<T extends z.ZodType<z.infer<typeof stateFields>>>(
  schema: T,
) {
  return schema
    .refine(
      (turn) => turn.startedAt === null || turn.startedAt >= turn.createdAt,
      { path: ['startedAt'], error: '开始时间不能早于接纳时间' },
    )
    .refine(
      (turn) =>
        turn.completedAt === null ||
        turn.completedAt >= (turn.startedAt ?? turn.createdAt),
      { path: ['completedAt'], error: '结束时间不能早于接纳或开始时间' },
    )
    .refine(
      (turn) =>
        isTerminalTurnStatus(turn.status) === (turn.completedAt !== null),
      {
        path: ['completedAt'],
        error: '终态必须有结束时间，非终态不能有结束时间',
      },
    )
    .refine((turn) => turn.status !== 'created' || turn.startedAt === null, {
      path: ['startedAt'],
      error: 'created 状态尚未开始执行',
    })
    .refine(
      (turn) =>
        ![
          'running',
          'waiting_approval',
          'waiting_remote',
          'completed',
        ].includes(turn.status) || turn.startedAt !== null,
      { path: ['startedAt'], error: '已运行或完成的执行必须有开始时间' },
    )
}

/** 公共执行数据；Profile 归属及配置冻结由关联 Thread 和服务端记录管理。 */
export const TurnSchema = JsonValueSchema.pipe(
  checkTurnState(
    turnTarget.extend({
      /** Profile/Thread 范围内的持久接纳幂等键。 */
      clientRequestId: z.string().min(1),
      /** 本轮由服务端固定的唯一驱动种类。 */
      driver: DriverKindSchema,
      ...stateFields.shape,
      /** failed 必须有错误；异常中断可有摘要，其余状态为 null。 */
      error: TurnErrorSchema.nullable(),
    }),
  ),
).refine(
  (turn) =>
    turn.status === 'failed'
      ? turn.error !== null
      : turn.status === 'interrupted' || turn.error === null,
  { path: ['error'], error: '执行错误必须与 failed 或 interrupted 状态对应' },
)

/** 执行公共数据类型，由 Schema 单向推导。 */
export type Turn = z.infer<typeof TurnSchema>

/** 同一读取边界下的执行与 Thread 事件游标，不包含全部 Item。 */
export const TurnSnapshotSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 指定执行的已提交数据。 */
    turn: TurnSchema,
    /** 读取时已应用的所属 Thread 事件序号。 */
    throughSeq: z.int().positive(),
  }),
)
  .refine((snapshot) => snapshot.throughSeq >= snapshot.turn.acceptedSeq, {
    path: ['throughSeq'],
    error: '快照序号不能早于本轮接纳序号',
  })
  .refine(
    // 离开 created 需要后续持久事实，不能仍停在接纳事件的边界。
    (snapshot) =>
      snapshot.turn.status === 'created' ||
      snapshot.throughSeq > snapshot.turn.acceptedSeq,
    { path: ['throughSeq'], error: '非 created 状态必须应用到接纳之后的事件' },
  )

/** 执行快照类型。 */
export type TurnSnapshot = z.infer<typeof TurnSnapshotSchema>

/** 新执行参数；不允许通过 start 覆盖 Agent/Driver、权限或父子关系。 */
export const TurnStartParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 接纳输入的目标线程。 */
    threadId: z.string().min(1),
    /** 客户端生成的持久幂等键，网络重试必须保留。 */
    clientRequestId: z.string().min(1),
    /** 本次执行的有序输入。 */
    input: TurnInputSchema,
    /** 可选的更严格预算，由服务端与现有策略求交。 */
    budget: TurnBudgetLimitsSchema.exactOptional(),
  }),
)

/** turn/start 的参数。 */
export type TurnStartParams = z.infer<typeof TurnStartParamsSchema>

/** 持久接纳凭据；幂等重试返回原凭据，当前状态另行查询。 */
export const TurnStartResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 接纳所属线程。 */
    threadId: z.string().min(1),
    /** 已接纳的执行标识。 */
    turnId: z.string().min(1),
    /** 描述接纳时的 created 事实，不代表响应到达时仍未运行。 */
    status: z.literal('created'),
    /** 输入、幂等记录及接纳事实提交后的事件序号。 */
    acceptedSeq: z.int().positive(),
  }),
)

/** turn/start 的成功结果。 */
export type TurnStartResult = z.infer<typeof TurnStartResultSchema>

/** 启动请求必须携带固定方法名、请求 ID 和完整参数。 */
export type TurnStartRequest = Omit<
  JsonRpcRequest<TurnStartParams>,
  'method' | 'params'
> & {
  /** 固定启动方法名。 */
  method: typeof TURN_START_METHOD
  /** 必填接纳参数。 */
  params: TurnStartParams
}

/** 接纳新执行的完整成功响应。 */
export type TurnStartSuccessResponse = JsonRpcSuccessResponse<TurnStartResult>

/** 校验完整启动请求；实际去重、互斥和持久提交由 Core/Storage 实现。 */
export const TurnStartRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(TURN_START_METHOD),
    params: TurnStartParamsSchema,
  }),
) satisfies z.ZodType<TurnStartRequest>

/** 校验启动成功响应，保留接纳凭据的固定格式。 */
export const TurnStartSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: TurnStartResultSchema,
  }),
) satisfies z.ZodType<TurnStartSuccessResponse>

/** 查询只定位一个 Thread/Turn 对，防止误读其他会话执行。 */
export const TurnReadParamsSchema = JsonValueSchema.pipe(turnTarget)

/** turn/read 的参数。 */
export type TurnReadParams = z.infer<typeof TurnReadParamsSchema>

/** 读取执行快照，不返回内部模型请求或全部历史正文。 */
export const TurnReadResultSchema = TurnSnapshotSchema

/** turn/read 的成功结果。 */
export type TurnReadResult = z.infer<typeof TurnReadResultSchema>

/** 查询执行的完整请求类型。 */
export type TurnReadRequest = Omit<
  JsonRpcRequest<TurnReadParams>,
  'method' | 'params'
> & {
  /** 固定查询方法名。 */
  method: typeof TURN_READ_METHOD
  /** 必填目标参数。 */
  params: TurnReadParams
}

/** 查询执行的完整成功响应。 */
export type TurnReadSuccessResponse = JsonRpcSuccessResponse<TurnReadResult>

/** 校验完整执行查询请求。 */
export const TurnReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(TURN_READ_METHOD),
    params: TurnReadParamsSchema,
  }),
) satisfies z.ZodType<TurnReadRequest>

/** 校验完整执行查询成功响应。 */
export const TurnReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: TurnReadResultSchema,
  }),
) satisfies z.ZodType<TurnReadSuccessResponse>

/** 按用户选择的根会话和上界定位一条原接纳。只返回引用，状态与正文须分别取权。 */
export const ThreadTurnLocateParamsSchema = JsonValueSchema.pipe(
  turnTarget
    .pick({ threadId: true })
    .extend({ throughSeq: z.int().positive() }),
)
export type ThreadTurnLocateParams = z.infer<
  typeof ThreadTurnLocateParamsSchema
>
const locatedTurn = z.strictObject({
  reference: turnTarget.extend({ acceptedSeq: z.int().positive() }).nullable(),
})
export type ThreadTurnLocateResult = z.infer<typeof locatedTurn>
export const ThreadTurnLocateRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal('thread/turn/locate'),
    params: ThreadTurnLocateParamsSchema,
  }),
)
export const ThreadTurnLocateSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: locatedTurn,
  }),
)

/** 原活动槽或公开 Item 所在的引用水位，不能用未来的引用读取本轮。 */
export const ThreadTurnReadParamsSchema = JsonValueSchema.pipe(
  turnTarget.extend({ throughSeq: z.int().positive() }),
)
export type ThreadTurnReadParams = z.infer<typeof ThreadTurnReadParamsSchema>

/** 当前持久状态的白名单。没有幂等键、驱动、错误正文或附带事件。 */
export const ThreadTurnViewSchema = JsonValueSchema.pipe(
  checkTurnState(
    turnTarget.extend({ ...stateFields.shape, throughSeq: z.int().positive() }),
  ),
).refine(
  (view) =>
    view.throughSeq > view.acceptedSeq ||
    (view.throughSeq === view.acceptedSeq && view.status === 'created'),
  { path: ['throughSeq'], error: '执行状态与持久水位冲突' },
)
export type ThreadTurnView = z.infer<typeof ThreadTurnViewSchema>

/** 核对原执行与原引用，当前状态的水位不推进历史分页。 */
export function matchesThreadTurn(
  target: ThreadTurnReadParams,
  view: ThreadTurnView,
) {
  return (
    target.threadId === view.threadId &&
    target.turnId === view.turnId &&
    view.acceptedSeq <= target.throughSeq &&
    target.throughSeq <= view.throughSeq
  )
}

/** 仅查询已授权根会话中的一轮执行。 */
export const ThreadTurnReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(THREAD_TURN_READ_METHOD),
    params: ThreadTurnReadParamsSchema,
  }),
)

/** 仅返回状态字段，完整 TurnSnapshot 留在 Host。 */
export const ThreadTurnReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: ThreadTurnViewSchema,
  }),
)

/** 中断必须指定预期执行，不接受“取消当前轮次”的模糊目标。 */
export const TurnInterruptParamsSchema = TurnReadParamsSchema

/** turn/interrupt 的参数。 */
export type TurnInterruptParams = z.infer<typeof TurnInterruptParamsSchema>

/** 中断确认可为取消中或已有终态，不承诺外部副作用已回滚。 */
export const TurnInterruptResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 本次中断检查的线程。 */
    threadId: z.string().min(1),
    /** 明确检查的目标执行，不能替换成新一轮的 ID。 */
    turnId: z.string().min(1),
    /** 取消已进入收尾，或目标本来已结束。 */
    status: z.union([z.literal('cancelling'), TurnTerminalStatusSchema]),
    /** 此确认对应的 Thread 已提交事件边界。 */
    throughSeq: z.int().positive(),
  }),
)

/** turn/interrupt 的成功结果。 */
export type TurnInterruptResult = z.infer<typeof TurnInterruptResultSchema>

/** 显式中断请求，不由 UI 断连自动构造。 */
export type TurnInterruptRequest = Omit<
  JsonRpcRequest<TurnInterruptParams>,
  'method' | 'params'
> & {
  /** 固定中断方法名。 */
  method: typeof TURN_INTERRUPT_METHOD
  /** 必填的预期 Thread/Turn。 */
  params: TurnInterruptParams
}

/** 中断请求的完整成功响应。 */
export type TurnInterruptSuccessResponse =
  JsonRpcSuccessResponse<TurnInterruptResult>

/** 校验完整中断请求，取消传播与目标匹配由控制服务执行。 */
export const TurnInterruptRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(TURN_INTERRUPT_METHOD),
    params: TurnInterruptParamsSchema,
  }),
) satisfies z.ZodType<TurnInterruptRequest>

/** 校验完整中断确认，实际终态继续通过查询或事件观察。 */
export const TurnInterruptSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: TurnInterruptResultSchema,
  }),
) satisfies z.ZodType<TurnInterruptSuccessResponse>
