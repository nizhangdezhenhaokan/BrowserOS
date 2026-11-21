/** 仅由 tsc 检查工具消费者；样例不执行，不证明真实授权、持久化、派发或清理。 */

import type { ExecutionContext } from '@browseros/harness-core-api/execution-context'
import type {
  ToolApprovalConsumption,
  ToolDescriptor,
  ToolDispatchAuthorization,
  ToolEffect,
  ToolEffects,
  ToolExecutionEvent,
  ToolExecutionLimits,
  ToolExecutionRequest,
  ToolExecutionResult,
  ToolExecutor,
  ToolInvocationIntent,
  ToolInvocationOrigin,
  ToolInvocationOutcome,
  ToolInvocationReadRequest,
  ToolInvocationSnapshot,
  ToolOutput,
  ToolRegistrationReference,
  ToolResourceEffect,
  ToolRun,
} from '@browseros/harness-core-api/ports/tool-executor'
import type {
  ApprovalRespondResult,
  PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import type {
  ToolCallItemPayload,
  ToolInvocationStatus,
} from '@browseros/harness-protocol/app/item'
import {
  baseContext,
  callers,
  childContext,
  rootContext,
} from './execution-context.types'
import { tool } from './model.types'

/** 双向比较保证协议状态、身份和已有文本/Schema 类型没有被静默复制或扩宽。 */
type Same<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false

/** 必须由编译器确认的关系。 */
type Assert<T extends true> = T

/** 七态快照、四种操作终态、来源上下文与批准决定继续服从现有契约。 */
export type ContractCoverage = [
  Assert<
    Same<
      Extract<
        ToolExecutionResult,
        { status: 'unconfirmed'; dispatch: 'dispatched' }
      >['intent'],
      ToolInvocationIntent
    >
  >,
  Assert<
    Same<
      Extract<
        ToolExecutionResult,
        { status: 'unconfirmed'; dispatch: 'unknown' }
      >['authorization'],
      ToolDispatchAuthorization
    >
  >,
  Assert<
    Same<
      NonNullable<
        Extract<
          ToolExecutionResult,
          { status: 'unconfirmed'; dispatch: 'unknown' }
        >['outcome']
      >['status'],
      'indeterminate'
    >
  >,
  Assert<
    Same<
      NonNullable<
        Extract<
          ToolExecutionResult,
          { status: 'unconfirmed'; dispatch: 'not-dispatched' }
        >['outcome']
      >['status'],
      'failed' | 'cancelled'
    >
  >,
  Assert<Same<ToolInvocationSnapshot['status'], ToolInvocationStatus>>,
  Assert<
    Same<
      Extract<ToolInvocationSnapshot, { status: 'authorized' }>['status'],
      'authorized'
    >
  >,
  Assert<
    Same<
      Extract<ToolInvocationSnapshot, { status: 'dispatched' }>['status'],
      'dispatched'
    >
  >,
  Assert<
    Same<
      ToolInvocationOutcome['status'],
      Extract<
        ToolInvocationStatus,
        'succeeded' | 'failed' | 'cancelled' | 'indeterminate'
      >
    >
  >,
  Assert<
    Same<
      ToolExecutionRequest['invocationId'],
      ToolCallItemPayload['invocationId']
    >
  >,
  Assert<
    Same<
      ToolOutput['artifactIds'][number],
      ToolCallItemPayload['artifactIds'][number]
    >
  >,
  Assert<
    Same<
      ToolApprovalConsumption['decision']['decision'],
      Extract<ApprovalRespondResult['decision'], 'approve_once'>
    >
  >,
  Assert<
    Same<
      Extract<ToolExecutionRequest, { source: 'model' }>,
      ToolExecutionRequest<'model'>
    >
  >,
  Assert<
    Same<
      Extract<ToolExecutionRequest, { source: 'tool-task' }>,
      ToolExecutionRequest<'tool-task'>
    >
  >,
  Assert<
    Same<
      Extract<ToolExecutionRequest, { source: 'external-mcp' }>,
      ToolExecutionRequest<'external-mcp'>
    >
  >,
  Assert<Same<ReturnType<ToolExecutor['execute']>, ToolRun>>,
  Assert<
    Same<
      ReturnType<ToolExecutor['read']>,
      Promise<ToolInvocationSnapshot | null>
    >
  >,
]

/** 可信注册绑定，不携带具体 execute 函数。 */
export const reference: ToolRegistrationReference = {
  registrationId: 'registration-tabs-1',
  revision: 'tool-revision-1',
  toolName: 'tabs',
}

/** 效果来自受信任 action 策略，而非工具的外部 hints。 */
export const readEffect: ToolEffect = 'read'

/** 描述的 Schema 和名称复用模型类型，但完整注册信息只供 Core 使用。 */
export const descriptor: ToolDescriptor = {
  reference,
  namespace: 'browser',
  ownerId: 'browser-owner-1',
  scopeId: 'profile-scope-1',
  schemaVersion: 1,
  description: tool.description,
  inputSchema: tool.inputSchema,
  outputSchema: {
    type: 'object',
    properties: { count: { type: 'integer' } },
    required: ['count'],
    additionalProperties: false,
  },
  effects: [readEffect, 'write'],
  requiredCapabilities: ['browser.tabs'],
  timeoutMs: 30000,
  concurrencyKey: 'browser-tabs',
  idempotency: 'none',
}

/** 本次容量全部显式设置，字节数算法和真实预算不由静态样例证明。 */
export const limits: ToolExecutionLimits = {
  maxArgumentsBytes: 4096,
  maxResultBytes: 10000,
  maxModelContentBytes: 2000,
  maxArtifacts: 2,
  maxResourceEffects: 10,
}

/** 持久来源只投影所需字段，不能直接把整个 request/context 当作 JSON 保存。 */
export const origin: Extract<ToolInvocationOrigin, { source: 'model' }> = {
  source: 'model',
  turn: rootContext.execution,
  lineage: rootContext.lineage,
  call: {
    modelRequestId: 'model-request-1',
    attempt: 1,
    purpose: { type: 'step', step: 1 },
  },
  modelCallId: 'provider-call-1',
  itemId: 'tool-item-1',
}

/** 模型提议已解析成真实 JSON，但 Executor 仍须校验 Schema、规范化和重新授权。 */
export const modelRequest: ToolExecutionRequest<'model'> = {
  ...origin,
  invocationId: 'invocation-1',
  context: rootContext,
  tool: reference,
  arguments: { operation: 'list' },
  signal: new AbortController().signal,
  deadlineAt: 1800000000000,
  limits,
}

/** 确定性任务没有模型 call ID，真实子身份和父委派均保留。 */
export const taskRequest: ToolExecutionRequest<'tool-task'> = {
  source: 'tool-task',
  turn: childContext.execution,
  lineage: childContext.lineage,
  itemId: 'child-tool-item-1',
  invocationId: 'invocation-task-1',
  context: childContext,
  tool: reference,
  arguments: { operation: 'list' },
  signal: new AbortController().signal,
  deadlineAt: 1800000000000,
  limits,
}

/** MCP 样例单独分配账本/资源作用域，不借用交互 Agent 的活动租约。 */
export const externalContext: ExecutionContext = {
  ...baseContext,
  budget: { ...baseContext.budget, accountId: 'external-budget-1' },
  resources: {
    scopeId: 'external-resources-1',
    workspace: null,
    references: [],
  },
  signal: new AbortController().signal,
}

/** 独立 MCP 调用不需要也不允许伪造用户 Turn。 */
export const externalRequest: ToolExecutionRequest<'external-mcp'> = {
  source: 'external-mcp',
  clientId: 'authenticated-mcp-client-1',
  auditId: 'audit-1',
  invocationId: 'invocation-mcp-1',
  context: externalContext,
  tool: reference,
  arguments: { operation: 'list' },
  signal: new AbortController().signal,
  deadlineAt: 1800000000000,
  limits,
}

/** 意图只持久化显式选出的非秘密字段；没有 signal 或可执行资源句柄。 */
export const intent: ToolInvocationIntent = {
  invocationId: modelRequest.invocationId,
  revision: 'intent-1',
  origin,
  context: {
    hostEpoch: rootContext.hostEpoch,
    principal: rootContext.principal,
    authorization: rootContext.authorization,
    budget: rootContext.budget,
    resources: rootContext.resources,
    deadlineAt: rootContext.deadlineAt,
  },
  descriptor,
  arguments: modelRequest.arguments,
  argumentsDigest: 'normalized-arguments-digest-1',
  effects: ['read'],
  resources: [{ namespace: 'browser.tab', resourceId: 'tab-1' }],
  deadlineAt: modelRequest.deadlineAt,
  limits,
}

/** 待决审批只能关联实际 Turn、调用、参数和策略，不能作为派发凭据。 */
export const pending: PendingApproval = {
  approvalId: 'approval-1',
  profileId: rootContext.principal.profileId,
  threadId: rootContext.execution.threadId,
  turnId: rootContext.execution.turnId,
  invocationId: modelRequest.invocationId,
  toolName: reference.toolName,
  reason: '需要确认本次操作',
  argumentsDigest: intent.argumentsDigest,
  argumentsSummary: '本次参数说明',
  resourceScopeSummary: '当前任务资源',
  policyRevision: 'policy-1',
  requestedAt: 1799999900000,
  expiresAt: 1800000000000,
}

/** 记录凭据和一次性消费是两个不同对象；此样例不证明真实消费事务已完成。 */
export const consumption: ToolApprovalConsumption = {
  consumptionId: 'consumption-1',
  decision: {
    approvalId: pending.approvalId,
    threadId: pending.threadId,
    turnId: pending.turnId,
    invocationId: pending.invocationId,
    decision: 'approve_once',
    status: 'recorded',
    decidedAt: 1799999950000,
    decidedSeq: 10,
  },
  intentRevision: intent.revision,
  consumedAt: 1799999960000,
}

/** 授权仍不是可直接传给网关的 grant；最终操作点必须重新核对。 */
export const authorization: ToolDispatchAuthorization = {
  authorizationId: 'authorization-record-1',
  invocationId: modelRequest.invocationId,
  intentRevision: intent.revision,
  policyRevision: 'policy-1',
  scopeId: rootContext.authorization.scopeId,
  authorizedAt: 1799999960000,
  approval: consumption,
}

/** 资源变化是已观察事实；本只读列表样例没有变化，不代表全局无副作用。 */
export const observedEffect: ToolResourceEffect = {
  resource: { namespace: 'browser.tab', resourceId: 'new-tab-1' },
  operation: 'created',
}

/** 覆盖范围必须明确，opaque 远端结果可以是 unknown。 */
export const effects: ToolEffects = { coverage: 'complete', resources: [] }

/** 实际结构化值与模型投影同时保留，公开 resultSummary 不能代替它们。 */
export const output: ToolOutput = {
  value: { count: 1 },
  modelContent: [{ type: 'text', text: '找到一个标签页' }],
  artifactIds: [],
  delegation: null,
  effects,
}

/** 正常成功不能因为之后信号取消就被无条件改报 cancelled。 */
export const success: Extract<ToolInvocationOutcome, { status: 'succeeded' }> =
  {
    status: 'succeeded',
    dispatch: 'dispatched',
    output,
    error: null,
  }

/** 明确区分派发前拒绝/取消、已派发失败/取消和发送窗口/结果未知。 */
export const outcomes: readonly ToolInvocationOutcome[] = [
  success,
  {
    status: 'failed',
    dispatch: 'not-dispatched',
    output: null,
    error: { code: 'DENIED', message: '本次操作被拒绝' },
  },
  {
    status: 'failed',
    dispatch: 'dispatched',
    output,
    error: { code: 'TOOL_FAILED', message: '执行边界确认失败' },
  },
  {
    status: 'cancelled',
    dispatch: 'not-dispatched',
    output: null,
    error: null,
  },
  {
    status: 'cancelled',
    dispatch: 'dispatched',
    output: {
      ...output,
      effects: { coverage: 'partial', resources: [observedEffect] },
    },
    error: null,
  },
  {
    status: 'indeterminate',
    dispatch: 'dispatched',
    output: null,
    error: { code: 'RESULT_UNKNOWN', message: '已派发结果待核对' },
  },
  {
    status: 'indeterminate',
    dispatch: 'unknown',
    output,
    error: { code: 'DISPATCH_UNKNOWN', message: '无法确认边界接收情况' },
  },
]

/** 基础快照元数据不使用 Thread seq 作为账本版本。 */
const snapshotBase = {
  invocationId: modelRequest.invocationId,
  origin,
  tool: reference,
  revision: 'record-1',
  requestedAt: 1799999900000,
  updatedAt: 1799999970000,
}

/** 三种活跃状态都不是最终操作结果。 */
export const prepared: ToolInvocationSnapshot = {
  ...snapshotBase,
  status: 'prepared',
  intent: null,
  authorization: null,
}
export const authorized: ToolInvocationSnapshot = {
  ...snapshotBase,
  status: 'authorized',
  intent,
  authorization,
}
export const dispatched: ToolInvocationSnapshot = {
  ...snapshotBase,
  status: 'dispatched',
  intent,
  authorization,
}

/** 已提交的成功快照；字段类型不能证明真实 SQLite 提交。 */
export const succeeded: Extract<
  ToolInvocationSnapshot,
  { status: 'succeeded' }
> = {
  ...snapshotBase,
  ...success,
  intent,
  authorization,
}

/** 四种终态均可查询，未派发拒绝可以尚无完整 intent。 */
export const terminal: readonly ToolInvocationSnapshot[] = [
  succeeded,
  {
    ...snapshotBase,
    status: 'failed',
    dispatch: 'not-dispatched',
    output: null,
    error: { code: 'INVALID_ARGUMENTS', message: '参数无效' },
    intent: null,
    authorization: null,
  },
  {
    ...snapshotBase,
    status: 'cancelled',
    dispatch: 'not-dispatched',
    output: null,
    error: null,
    intent: null,
    authorization: null,
  },
  {
    ...snapshotBase,
    status: 'indeterminate',
    dispatch: 'unknown',
    output: null,
    error: { code: 'UNKNOWN', message: '待核对' },
    intent,
    authorization,
  },
]

/** 操作成功但结果提交未确认，必须保留派发位置和完整证据。 */
export const unconfirmedSuccess: Extract<
  ToolExecutionResult,
  { status: 'unconfirmed'; dispatch: 'dispatched' }
> = {
  status: 'unconfirmed',
  dispatch: 'dispatched',
  invocationId: modelRequest.invocationId,
  origin,
  tool: reference,
  intent,
  authorization,
  outcome: success,
  error: { code: 'COMMIT_UNKNOWN', message: '结果记录提交待核对' },
}

/** 确认未派发的准备失败，允许尚无规范观察/intent/授权。 */
export const unconfirmedPreparation: Extract<
  ToolExecutionResult,
  { status: 'unconfirmed'; dispatch: 'not-dispatched' }
> = {
  ...unconfirmedSuccess,
  dispatch: 'not-dispatched',
  intent: null,
  authorization: null,
  outcome: null,
}

/** 发送窗口未知仍保留派发前已经确认的 intent/授权，观察本身可以尚未形成。 */
export const unconfirmedUnknown: Extract<
  ToolExecutionResult,
  { status: 'unconfirmed'; dispatch: 'unknown' }
> = {
  ...unconfirmedSuccess,
  dispatch: 'unknown',
  outcome: null,
}

/** 已派发失败保留明确错误，不能借结果提交失败丢弃原执行关联。 */
const dispatchedFailure: ToolInvocationOutcome & {
  status: 'failed'
  dispatch: 'dispatched'
} = {
  status: 'failed',
  dispatch: 'dispatched',
  output: null,
  error: { code: 'FAILED', message: '执行边界确认失败' },
}

/** 只有权威确认取消才使用 cancelled，不表示副作用回滚。 */
const dispatchedCancellation: ToolInvocationOutcome & {
  status: 'cancelled'
  dispatch: 'dispatched'
} = {
  status: 'cancelled',
  dispatch: 'dispatched',
  output: null,
  error: null,
}

/** 操作未知独立于结果提交未知，不以未知观察推导可重试。 */
const unknownObservation: ToolInvocationOutcome & {
  status: 'indeterminate'
  dispatch: 'unknown'
} = {
  status: 'indeterminate',
  dispatch: 'unknown',
  output: null,
  error: { code: 'UNKNOWN', message: '发送窗口待核对' },
}

/** 同一未知分类也允许已经确认派发，只是无法确定操作结果。 */
const dispatchedUnknownObservation: ToolInvocationOutcome & {
  status: 'indeterminate'
  dispatch: 'dispatched'
} = {
  ...unknownObservation,
  dispatch: 'dispatched',
}

/** 所有合法操作观察及 null 都按顶层派发位置配对，提交轴不改变原观察。 */
export const results: readonly ToolExecutionResult[] = [
  { status: 'recorded', snapshot: succeeded },
  unconfirmedSuccess,
  unconfirmedPreparation,
  unconfirmedUnknown,
  {
    ...unconfirmedPreparation,
    outcome: {
      status: 'failed',
      dispatch: 'not-dispatched',
      output: null,
      error: { code: 'INVALID', message: '参数无效' },
    },
  },
  {
    ...unconfirmedPreparation,
    outcome: {
      status: 'cancelled',
      dispatch: 'not-dispatched',
      output: null,
      error: null,
    },
  },
  { ...unconfirmedSuccess, outcome: dispatchedFailure },
  { ...unconfirmedSuccess, outcome: dispatchedCancellation },
  { ...unconfirmedSuccess, outcome: dispatchedUnknownObservation },
  { ...unconfirmedSuccess, outcome: null },
  {
    ...unconfirmedSuccess,
    outcome: null,
    partialObservation: {
      observedStatus: 'succeeded',
      effects,
      error: { code: 'INVALID_OUTPUT', message: '完整输出无法通过校验' },
    },
  },
  { ...unconfirmedUnknown, outcome: unknownObservation },
]

/** 已跨执行边界的失败/取消/未知及空观察都不能丢弃核对证据或伪称未派发。 */
export function rejectUnconfirmedEvidence(): void {
  const { dispatch, ...missingBoundary } = unconfirmedSuccess
  // @ts-expect-error 缺少明确派发位置，不能区分准备失败和已派发观察缺失。
  const noBoundary: ToolExecutionResult = missingBoundary
  const successNoIntent = { ...unconfirmedSuccess, intent: null }
  // @ts-expect-error 已派发成功必须保留完整 intent。
  const badSuccessIntent: ToolExecutionResult = successNoIntent
  const successNoAuthorization = { ...unconfirmedSuccess, authorization: null }
  // @ts-expect-error 已派发成功必须保留原授权。
  const badSuccessAuthorization: ToolExecutionResult = successNoAuthorization
  const failureNoEvidence = {
    ...unconfirmedSuccess,
    outcome: dispatchedFailure,
    intent: null,
    authorization: null,
  }
  // @ts-expect-error 已派发失败也不能删除原关联。
  const badFailure: ToolExecutionResult = failureNoEvidence
  const cancellationNoEvidence = {
    ...unconfirmedSuccess,
    outcome: dispatchedCancellation,
    intent: null,
    authorization: null,
  }
  // @ts-expect-error 已确认取消不等于允许丢掉派发证据。
  const badCancellation: ToolExecutionResult = cancellationNoEvidence
  const unknownNoIntent = {
    ...unconfirmedUnknown,
    outcome: unknownObservation,
    intent: null,
  }
  // @ts-expect-error 发送窗口未知必须保留完整 intent。
  const badUnknownIntent: ToolExecutionResult = unknownNoIntent
  const unknownNoAuthorization = {
    ...unconfirmedUnknown,
    outcome: unknownObservation,
    authorization: null,
  }
  // @ts-expect-error 发送窗口未知必须保留原授权。
  const badUnknownAuthorization: ToolExecutionResult = unknownNoAuthorization
  const dispatchedUnknownNoIntent = {
    ...unconfirmedSuccess,
    outcome: dispatchedUnknownObservation,
    intent: null,
  }
  // @ts-expect-error 已知派发但结果未知也不能删除 intent。
  const badDispatchedUnknown: ToolExecutionResult = dispatchedUnknownNoIntent
  const nullDispatchedNoIntent = {
    ...unconfirmedSuccess,
    outcome: null,
    intent: null,
  }
  // @ts-expect-error 已派发但无法规范化观察时仍保留 intent。
  const badNullDispatchedIntent: ToolExecutionResult = nullDispatchedNoIntent
  const nullDispatchedNoAuthorization = {
    ...unconfirmedSuccess,
    outcome: null,
    authorization: null,
  }
  // @ts-expect-error 已派发且观察为空仍须保留授权。
  const badNullDispatchedAuthorization: ToolExecutionResult =
    nullDispatchedNoAuthorization
  const nullUnknownNoIntent = { ...unconfirmedUnknown, intent: null }
  // @ts-expect-error 观察为空不能掩盖未知发送窗口的 intent。
  const badNullUnknownIntent: ToolExecutionResult = nullUnknownNoIntent
  const nullUnknownNoAuthorization = {
    ...unconfirmedUnknown,
    authorization: null,
  }
  // @ts-expect-error 观察为空不能掩盖原派发授权。
  const badNullUnknownAuthorization: ToolExecutionResult =
    nullUnknownNoAuthorization
  const beforeWithSuccess = { ...unconfirmedPreparation, outcome: success }
  // @ts-expect-error 未派发不能报告成功派发观察。
  const badBefore: ToolExecutionResult = beforeWithSuccess
  const afterWithBefore = {
    ...unconfirmedSuccess,
    outcome: {
      status: 'cancelled',
      dispatch: 'not-dispatched',
      output: null,
      error: null,
    } satisfies ToolInvocationOutcome,
  }
  // @ts-expect-error 顶层已派发不能配未派发观察。
  const badAfter: ToolExecutionResult = afterWithBefore
  const unknownWithSuccess = { ...unconfirmedUnknown, outcome: success }
  // @ts-expect-error 未知派发窗口不能冒充已知派发成功。
  const badUnknownSuccess: ToolExecutionResult = unknownWithSuccess
  const unknownWithDispatched = {
    ...unconfirmedUnknown,
    outcome: dispatchedUnknownObservation,
  }
  // @ts-expect-error 两层 dispatch 即使同为未知结果，也不能互相矛盾。
  const badUnknownBoundary: ToolExecutionResult = unknownWithDispatched
  // @ts-expect-error 派发位置是只读证据，不能由消费者改写。
  unconfirmedUnknown.dispatch = 'dispatched'
  void [
    dispatch,
    noBoundary,
    badSuccessIntent,
    badSuccessAuthorization,
    badFailure,
    badCancellation,
    badUnknownIntent,
    badUnknownAuthorization,
    badDispatchedUnknown,
    badNullDispatchedIntent,
    badNullDispatchedAuthorization,
    badNullUnknownIntent,
    badNullUnknownAuthorization,
    badBefore,
    badAfter,
    badUnknownSuccess,
    badUnknownBoundary,
  ]
}

/** 事件只能投递已提交的活跃快照、待决审批及唯一明确结算。 */
export const events: readonly ToolExecutionEvent[] = [
  { type: 'snapshot', snapshot: prepared },
  { type: 'approval-required', approval: pending },
  { type: 'snapshot', snapshot: authorized },
  { type: 'snapshot', snapshot: dispatched },
  { type: 'settled', result: { status: 'recorded', snapshot: succeeded } },
]

/** 查询信号独立于执行取消，便于取消后核对当前账本。 */
export const query: ToolInvocationReadRequest = {
  caller: callers[0],
  invocationId: modelRequest.invocationId,
  signal: new AbortController().signal,
}

/** 默认来源联合可在顶层收窄，三类请求无需类型断言。 */
export function inspectRequest(request: ToolExecutionRequest): string {
  switch (request.source) {
    case 'model':
      return `${request.context.execution.turnId}:${request.call.modelRequestId}:${request.modelCallId}`
    case 'tool-task':
      return `${request.context.execution.turnId}:${request.itemId}`
    case 'external-mcp':
      return `${request.clientId}:${request.auditId}:${request.context.principal.subjectId}`
  }
}

/** 结果确认与持久状态可分别收窄，不以异常或 Promise 完成猜测工具成功。 */
export function inspectResult(result: ToolExecutionResult): string {
  if (result.status === 'unconfirmed') {
    // 顶层派发位置可直接收窄证据，即使规范观察为空也不需类型断言。
    if (result.dispatch === 'not-dispatched') return result.error.code
    if (result.partialObservation)
      return (
        result.partialObservation.effects?.coverage ??
        result.partialObservation.error.code
      )
    return result.intent.argumentsDigest + result.authorization.authorizationId
  }
  const snapshot = result.snapshot
  switch (snapshot.status) {
    case 'succeeded':
      return snapshot.intent.argumentsDigest
    case 'failed':
    case 'indeterminate':
      return snapshot.error.code
    case 'cancelled':
      return snapshot.dispatch
  }
}

/** 签名实现不执行工具，也不模拟一次性消费、持久幂等、真实授权或退出时机。 */
export const executor: ToolExecutor = {
  execute: (request): ToolRun => {
    // 仅检查完整来源请求可被消费；真实实现须自行逐次核对全部绑定。
    void inspectRequest(request)
    return {
      events: (async function* (): AsyncIterable<ToolExecutionEvent> {
        yield {
          type: 'settled',
          result: { status: 'recorded', snapshot: succeeded },
        }
      })(),
      // 样例没有启动活动，不为真实清理完成提供证据。
      finished: Promise.resolve(),
    }
  },
  read: async (request): Promise<ToolInvocationSnapshot | null> => {
    // 仅检查查询参数；实际实现必须授权、查询已提交账本且不触发工具。
    void request.caller.hostEpoch
    return succeeded
  },
}

/** 三类入口调用同一窄执行契约，返回各自 invocation 的双通道句柄。 */
export function startExamples(service: ToolExecutor): readonly ToolRun[] {
  return [
    service.execute(modelRequest),
    service.execute(taskRequest),
    service.execute(externalRequest),
  ]
}

/** 来源与真实身份配对，拒绝把主体、辅助模型或活动 Turn 交给错误入口。 */
export function rejectOrigins(): void {
  const missingExecution = { ...modelRequest, context: baseContext }
  // @ts-expect-error 模型来源要求真实 Turn 上下文。
  const noTurn: ToolExecutionRequest = missingExecution
  const auxiliary = { ...origin.call, purpose: { type: 'compaction' as const } }
  const recursive: ToolExecutionRequest<'model'> = {
    ...modelRequest,
    // @ts-expect-error 辅助压缩不能提出普通工具执行。
    call: auxiliary,
  }
  const borrowed = { ...externalRequest, context: rootContext }
  // @ts-expect-error MCP 独立调用不借用交互 Agent 的 Turn/祖先。
  const borrowedTurn: ToolExecutionRequest = borrowed
  const missingAudit = {
    source: 'external-mcp' as const,
    invocationId: 'i',
    context: externalContext,
    tool: reference,
    arguments: null,
    signal: query.signal,
    deadlineAt: 1,
    limits,
  }
  // @ts-expect-error 独立入口须有已认证调用方和持久审计关联。
  const noAudit: ToolExecutionRequest = missingAudit
  const stringSignal = { ...modelRequest, signal: new AbortController() }
  // @ts-expect-error 只传 AbortSignal，不授予取消整个执行的控制器。
  const controller: ToolExecutionRequest = stringSignal
  const missingSignal = { ...modelRequest, signal: undefined }
  // @ts-expect-error invocation 独立信号必填。
  const noSignal: ToolExecutionRequest = missingSignal
  const noDeadline = { ...modelRequest, deadlineAt: null }
  // @ts-expect-error 必须有明确的单次截止时间。
  const indefinite: ToolExecutionRequest = noDeadline
  const functionArguments = {
    ...modelRequest,
    arguments: { execute: () => 'unsafe' },
  }
  // @ts-expect-error 参数是严格 JSON 数据，不接收执行函数。
  const callback: ToolExecutionRequest = functionArguments
  const undefinedArguments = {
    ...modelRequest,
    arguments: { value: undefined },
  }
  // @ts-expect-error JSON 内不能出现 undefined。
  const invalidJson: ToolExecutionRequest = undefinedArguments
  // @ts-expect-error 不能由请求直接跳过审批。
  executor.execute({ ...modelRequest, approved: true })
  // @ts-expect-error 不接收可执行工具实现。
  executor.execute({ ...modelRequest, execute: () => output })
  // @ts-expect-error 不能由模型自选 effect 或伪称只读。
  executor.execute({ ...modelRequest, effects: ['read'] })
  // @ts-expect-error 不接收任意服务容器。
  executor.execute({ ...modelRequest, container: {} })
  void [
    noTurn,
    recursive,
    borrowedTurn,
    noAudit,
    controller,
    noSignal,
    indefinite,
    callback,
    invalidJson,
  ]
}

/** 描述与 intent 是固定数据，不能携带 SDK、秘密、活动信号或无效果分类。 */
export function rejectIntent(): void {
  // @ts-expect-error 描述至少声明一种受信任效果类别。
  const noEffects: ToolDescriptor = { ...descriptor, effects: [] }
  const foreignEffect = { ...descriptor, effects: ['readonly-hint'] as const }
  // @ts-expect-error 不把外部 readOnlyHint 变成效果类别。
  const hint: ToolDescriptor = foreignEffect
  const implementation: ToolDescriptor = {
    ...descriptor,
    // @ts-expect-error 描述不携带实际实现函数。
    execute: () => output,
  }
  // @ts-expect-error 没有 SDK/provider options 逃生口。
  const sdk: ToolDescriptor = { ...descriptor, client: {} }
  const callbackSchema = {
    ...descriptor,
    inputSchema: { parse: () => 'unsafe' },
  }
  // @ts-expect-error 工具 Schema 必须为纯 JSON 数据。
  const schema: ToolDescriptor = callbackSchema
  const unlimited = { ...limits, maxResultBytes: null }
  // @ts-expect-error 本次完整输出字节上限不能为空。
  const noCap: ToolExecutionLimits = unlimited
  // @ts-expect-error 所有容量都须显式给出。
  const incompleteLimits: ToolExecutionLimits = { maxArgumentsBytes: 1024 }
  const liveIntent = {
    ...intent,
    context: { ...intent.context, signal: query.signal },
  }
  const live: ToolInvocationIntent['context'] = {
    ...liveIntent.context,
    // @ts-expect-error 显式构造的 intent 上下文不能写入活动 signal。
    signal: query.signal,
  }
  // @ts-expect-error 完整 intent 不携带控制器或原生授权 token。
  const grant: ToolInvocationIntent = { ...intent, nativeGrant: 'raw' }
  void [
    noEffects,
    hint,
    implementation,
    sdk,
    schema,
    noCap,
    incompleteLimits,
    live,
    grant,
  ]
}

/** 客户端记录凭据、一次性消费与派发授权保持独立，不允许 session 批准或 reject 冒充批准。 */
export function rejectApprovals(): void {
  const rejectedDecision = {
    ...consumption.decision,
    decision: 'reject' as const,
  }
  const rejected: ToolApprovalConsumption = {
    ...consumption,
    // @ts-expect-error reject 不可能作为已消费的一次批准。
    decision: rejectedDecision,
  }
  const sessionDecision = {
    ...consumption.decision,
    decision: 'approve_session' as const,
  }
  const cached: ToolApprovalConsumption = {
    ...consumption,
    // @ts-expect-error 不支持会话批准。
    decision: sessionDecision,
  }
  // @ts-expect-error 单纯决定记录不等于消费记录。
  const receiptAsConsumption: ToolApprovalConsumption = consumption.decision
  const plainReceipt = { ...authorization, approval: consumption.decision }
  // @ts-expect-error 派发授权不能直接使用客户端记录凭据。
  const unconsumed: ToolDispatchAuthorization = plainReceipt
  const executableGrant: ToolDispatchAuthorization = {
    ...authorization,
    // @ts-expect-error 授权关联不携带实际 execute 能力。
    execute: () => 'unsafe',
  }
  void [rejected, cached, receiptAsConsumption, unconsumed, executableGrant]
}

/** 真实结果、公共摘要和副作用未知不能混淆。 */
export function rejectOutputs(): void {
  const callbackValue = { ...output, value: () => 'unsafe' }
  // @ts-expect-error 工具结果也必须可无损 JSON 化。
  const executable: ToolOutput = callbackValue
  const fakeContent = { ...output, modelContent: [toolCallForTest] }
  // @ts-expect-error 工具模型投影不能伪造新工具请求。
  const toolInOutput: ToolOutput = fakeContent
  const rawSummary = { resultSummary: '成功', artifactIds: [] }
  // @ts-expect-error 公共摘要没有完整值、模型投影和覆盖信息。
  const summary: ToolOutput = rawSummary
  const absentCoverage = { ...output, effects: { resources: [] } }
  // @ts-expect-error 空变化列表不能省略覆盖语义。
  const noCoverage: ToolOutput = absentCoverage
  const effectCallback: ToolResourceEffect = {
    resource: observedEffect.resource,
    // @ts-expect-error 资源变化不是任意可执行 effects 回调。
    operation: 'execute',
  }
  const beforeSuccess = { ...success, dispatch: 'not-dispatched' as const }
  // @ts-expect-error 未派发不能声称工具成功。
  const impossibleSuccess: ToolInvocationOutcome = beforeSuccess
  const absentOutput = { ...success, output: null }
  // @ts-expect-error 已知成功必须有完整输出，JSON null 应放在 output.value。
  const noOutput: ToolInvocationOutcome = absentOutput
  const fakeFailed = {
    status: 'failed' as const,
    dispatch: 'unknown' as const,
    output: null,
    error: { code: 'E', message: '未知' },
  }
  // @ts-expect-error 发送窗口未知不能归一化成已确认失败。
  const unknownAsFailure: ToolInvocationOutcome = fakeFailed
  const prematureOutput = {
    status: 'cancelled' as const,
    dispatch: 'not-dispatched' as const,
    output,
    error: null,
  }
  // @ts-expect-error 派发前取消不能伪造实际工具输出。
  const fakeOutput: ToolInvocationOutcome = prematureOutput
  const noUnknownError = {
    status: 'indeterminate' as const,
    dispatch: 'dispatched' as const,
    output: null,
    error: null,
  }
  // @ts-expect-error 结果未知必须有可控错误摘要。
  const hiddenUnknown: ToolInvocationOutcome = noUnknownError
  const rawError = {
    status: 'failed' as const,
    dispatch: 'dispatched' as const,
    output: null,
    error: new Error('raw'),
  }
  // @ts-expect-error 原始 Error 不能代替脱敏摘要。
  const raw: ToolInvocationOutcome = rawError
  void [
    executable,
    toolInOutput,
    summary,
    noCoverage,
    effectCallback,
    impossibleSuccess,
    noOutput,
    unknownAsFailure,
    fakeOutput,
    hiddenUnknown,
    raw,
  ]
}

/** 只为拒绝样例提供非文本模型工具块，避免数组结构问题掩盖真实内容类型检查。 */
const toolCallForTest = {
  type: 'tool-call' as const,
  modelCallId: 'call',
  toolName: 'tabs',
  argumentsText: '{}',
}

/** 状态、提交确认和本地退出是不同阶段。 */
export function rejectSettlement(run: ToolRun): void {
  const noAuthorization = { ...succeeded, authorization: null }
  // @ts-expect-error 已派发成功必须有原 intent/授权关联。
  const unapproved: ToolInvocationSnapshot = noAuthorization
  const noIntent = { ...succeeded, intent: null }
  // @ts-expect-error 已派发不能丢失最终稳定 intent。
  const unprepared: ToolInvocationSnapshot = noIntent
  const activeResult: ToolExecutionResult = {
    status: 'recorded',
    // @ts-expect-error 活跃快照不是已记录终态。
    snapshot: authorized,
  }
  // @ts-expect-error 唯一结果必须区分提交确认，不能直接返回裸操作成功。
  const bareOutcome: ToolExecutionResult = success
  const terminalProgress: ToolExecutionEvent = {
    type: 'snapshot',
    // @ts-expect-error 终态快照不能通过普通活跃进展事件投递。
    snapshot: succeeded,
  }
  const unknownEvent = { type: 'sdk-result', result: output }
  // @ts-expect-error 不接受任意 SDK 事件。
  const foreign: ToolExecutionEvent = unknownEvent
  const rawFailure: ToolExecutionEvent = {
    // @ts-expect-error 工具结算错误也不能重用其他模块的裸 error 事件。
    type: 'error',
    error: new Error('raw'),
  }
  // @ts-expect-error 不能只返回裸迭代器而省略本地退出屏障。
  const nakedStream: ToolExecutor['execute'] = () => run.events
  const wrongFinished: ToolRun = {
    events: run.events,
    // @ts-expect-error 本地退出不是一个业务结果 Promise。
    finished: Promise.resolve(success),
  }
  // @ts-expect-error 缺少本次退出屏障。
  const noFinished: ToolRun = { events: run.events }
  // @ts-expect-error 不存在重置后再发的自动重试入口。
  executor.retry(modelRequest)
  // @ts-expect-error 单次调用不能通过释放整个共享 Executor 来停止。
  executor.dispose()
  void [
    unapproved,
    unprepared,
    activeResult,
    bareOutcome,
    terminalProgress,
    foreign,
    rawFailure,
    nakedStream,
    wrongFinished,
    noFinished,
  ]
}

/** 查询只读且使用独立身份/信号；观察结果不授予重做能力。 */
export function rejectReadsAndMutation(): void {
  // @ts-expect-error 查询不能只传一个调用字符串。
  executor.read(modelRequest.invocationId)
  const noCaller = {
    invocationId: modelRequest.invocationId,
    signal: query.signal,
  }
  // @ts-expect-error 只读核对也需要认证调用者。
  const unauthenticated: ToolInvocationReadRequest = noCaller
  // @ts-expect-error 不允许请求回放顺便执行工具。
  executor.read({ ...query, replay: true })
  // @ts-expect-error 查询不会接受可执行回调。
  executor.read({ ...query, execute: () => output })
  // @ts-expect-error 工具注册版本只读。
  reference.revision = 'latest'
  // @ts-expect-error 规范参数摘要只读。
  intent.argumentsDigest = 'changed'
  // @ts-expect-error 嵌套结果数组也只读。
  output.artifactIds.push('artifact-1')
  // @ts-expect-error 消费记录不能改写为另一个 intent。
  consumption.intentRevision = 'different-intent'
  // @ts-expect-error 嵌套 Schema 也只读。
  descriptor.inputSchema.type = 'array'
  // @ts-expect-error 调用者不能替换核心执行入口。
  executor.execute = () => ({ events: [], finished: Promise.resolve() })
  void unauthenticated
}
