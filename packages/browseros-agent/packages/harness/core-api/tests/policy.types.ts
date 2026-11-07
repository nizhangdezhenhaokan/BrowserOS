/** 仅由 tsc 检查策略消费者；样例不执行，不证明真实撤权、消费、事务或最终授权。 */

import type {
  PolicyService,
  ToolPolicyApprovalRequirement,
  ToolPolicyDecision,
  ToolPolicyDenial,
  ToolPolicyDispatchDecision,
  ToolPolicyDispatchRequest,
  ToolPolicyEvaluation,
  ToolPolicyEvaluationRequest,
} from '@browseros/harness-core-api/ports/policy'
import type {
  ToolDispatchAuthorization,
  ToolInvocationIntent,
} from '@browseros/harness-core-api/ports/tool-executor'
import type {
  ApprovalRespondResult,
  PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import type { ItemError } from '@browseros/harness-protocol/app/item'
import { rootContext } from './execution-context.types'
import {
  authorization,
  consumption,
  externalRequest,
  intent,
  modelRequest,
  origin,
  pending,
  taskRequest,
} from './tool-executor.types'

/** 双向关系检查，避免审批字段、来源配对或端口返回类型被静默扩宽。 */
type Same<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false

/** 必须由编译器确认的契约关系。 */
type Assert<T extends true> = T

/** 复用既有类型，并确认三类来源及两个评估阶段各自封闭。 */
export type ContractCoverage = [
  Assert<
    Same<
      ToolPolicyApprovalRequirement,
      Readonly<
        Pick<
          PendingApproval,
          'reason' | 'argumentsSummary' | 'resourceScopeSummary' | 'expiresAt'
        >
      >
    >
  >,
  Assert<Same<ToolPolicyDenial['message'], ItemError['message']>>,
  Assert<
    Same<
      ToolPolicyEvaluation['invocationId'],
      ToolInvocationIntent['invocationId']
    >
  >,
  Assert<
    Same<
      ToolPolicyEvaluation['policyRevision'],
      PendingApproval['policyRevision'] | null
    >
  >,
  Assert<
    Same<ToolPolicyDecision['decision'], 'allow' | 'deny' | 'approval-required'>
  >,
  Assert<Same<ToolPolicyDispatchDecision['decision'], 'allow' | 'deny'>>,
  Assert<
    Same<
      Extract<ToolPolicyEvaluationRequest, { source: 'model' }>,
      ToolPolicyEvaluationRequest<'model'>
    >
  >,
  Assert<
    Same<
      Extract<ToolPolicyEvaluationRequest, { source: 'tool-task' }>,
      ToolPolicyEvaluationRequest<'tool-task'>
    >
  >,
  Assert<
    Same<
      Extract<ToolPolicyEvaluationRequest, { source: 'external-mcp' }>,
      ToolPolicyEvaluationRequest<'external-mcp'>
    >
  >,
  Assert<
    Same<
      ToolPolicyDispatchRequest['authorization']['approval'],
      ToolDispatchAuthorization['approval']
    >
  >,
  Assert<
    Same<ReturnType<PolicyService['evaluate']>, Promise<ToolPolicyDecision>>
  >,
  Assert<
    Same<
      ReturnType<PolicyService['revalidateDispatch']>,
      Promise<ToolPolicyDispatchDecision>
    >
  >,
]

/** 模型来源绑定本次实际 Turn、普通 step 和全部规范 intent。 */
export const modelEvaluation: ToolPolicyEvaluationRequest<'model'> = {
  source: 'model',
  context: modelRequest.context,
  intent: { ...intent, origin },
  signal: modelRequest.signal,
}

/** 确定性子任务保留子身份与祖先，不能把父权限或预算复制成新额度。 */
export const taskEvaluation: ToolPolicyEvaluationRequest<'tool-task'> = {
  source: 'tool-task',
  context: taskRequest.context,
  intent: {
    ...intent,
    invocationId: taskRequest.invocationId,
    revision: 'task-intent-1',
    origin: {
      source: 'tool-task',
      turn: taskRequest.turn,
      lineage: taskRequest.lineage,
      itemId: taskRequest.itemId,
    },
    context: {
      ...intent.context,
      budget: taskRequest.context.budget,
      resources: taskRequest.context.resources,
    },
  },
  signal: taskRequest.signal,
}

/** 独立 MCP 只使用自身执行上下文及审计来源，不需要用户 Thread。 */
export const externalEvaluation: ToolPolicyEvaluationRequest<'external-mcp'> = {
  source: 'external-mcp',
  context: externalRequest.context,
  intent: {
    ...intent,
    invocationId: externalRequest.invocationId,
    revision: 'external-intent-1',
    origin: {
      source: 'external-mcp',
      clientId: externalRequest.clientId,
      auditId: externalRequest.auditId,
    },
    context: {
      ...intent.context,
      budget: externalRequest.context.budget,
      resources: externalRequest.context.resources,
    },
  },
  signal: externalRequest.signal,
}

/** 回执只作关联，真实版本/范围与 intent 的一致性仍须由服务验证。 */
export const evaluation: ToolPolicyEvaluation & {
  /** 固定本样例的准备阶段。 */
  readonly phase: 'preparation'
} = {
  phase: 'preparation',
  evaluationId: 'evaluation-1',
  invocationId: intent.invocationId,
  intentRevision: intent.revision,
  scopeId: authorization.scopeId,
  policyRevision: authorization.policyRevision,
  evaluatedAt: 1799999900000,
}

/** 不需人工审批不等于已经派发；后续仍要持久授权和再次检查。 */
export const allowed: Extract<ToolPolicyDecision, { decision: 'allow' }> = {
  ...evaluation,
  decision: 'allow',
  policyRevision: 'policy-1',
  approval: null,
  error: null,
}

/** 审批模板只描述本次操作，不分配审批身份或伪造一次消费。 */
export const requirement: ToolPolicyApprovalRequirement = {
  reason: pending.reason,
  argumentsSummary: pending.argumentsSummary,
  resourceScopeSummary: pending.resourceScopeSummary,
  expiresAt: pending.expiresAt,
}

/** 需要审批只允许继续审批流程，尚不能转换为 ToolDispatchAuthorization。 */
export const requiresApproval: Extract<
  ToolPolicyDecision,
  { decision: 'approval-required' }
> = {
  ...evaluation,
  decision: 'approval-required',
  policyRevision: 'policy-1',
  approval: requirement,
  error: null,
}

/** 复用公共错误形状，原因固定为策略端口明确支持的拒绝类别。 */
export const denial: ToolPolicyDenial = {
  code: 'resource-denied',
  message: '当前主体无权访问目标资源',
}

/** 读取失败不能伪造当前策略版本，也不能降级成默认允许。 */
export const denied: Extract<ToolPolicyDecision, { decision: 'deny' }> = {
  ...evaluation,
  decision: 'deny',
  policyRevision: null,
  approval: null,
  error: { code: 'policy-unavailable', message: '当前策略不可用' },
}

/** 审批响应只是决定凭据；这里复用已声明消费记录，不宣称样例执行过事务。 */
export const decisionReceipt: Readonly<ApprovalRespondResult> =
  consumption.decision

/** 完成一次消费和授权提交后，使用原规范 intent 与实时信号再次检查。 */
export const dispatchRequest: ToolPolicyDispatchRequest<'model'> = {
  ...modelEvaluation,
  evaluation: requiresApproval,
  authorization: { ...authorization, approval: consumption },
}

/** 不需人工审批的调用也必须经过同一派发复核。 */
export const directDispatch: ToolPolicyDispatchRequest<'external-mcp'> = {
  ...externalEvaluation,
  evaluation: {
    ...allowed,
    invocationId: externalRequest.invocationId,
    intentRevision: externalEvaluation.intent.revision,
  },
  authorization: {
    ...authorization,
    invocationId: externalRequest.invocationId,
    intentRevision: externalEvaluation.intent.revision,
    approval: null,
  },
}

/** 最后复核生成新的检查回执，仍没有网关 grant、执行函数或工具结果。 */
export const dispatchAllowed: Extract<
  ToolPolicyDispatchDecision,
  { decision: 'allow' }
> = {
  ...evaluation,
  phase: 'dispatch',
  evaluationId: 'dispatch-evaluation-1',
  evaluatedAt: 1799999961000,
  decision: 'allow',
  policyRevision: 'policy-1',
  error: null,
}

/** 检测到策略变化必须阻断，不能把旧批准搬到新版本。 */
export const dispatchDenied: ToolPolicyDispatchDecision = {
  ...evaluation,
  phase: 'dispatch',
  evaluationId: 'dispatch-evaluation-2',
  evaluatedAt: 1799999961000,
  policyRevision: 'policy-2',
  decision: 'deny',
  error: { code: 'policy-changed', message: '策略已变化，请重新准备' },
}

/** 无类型断言地按真实来源消费，MCP 不会出现可选的用户 Turn。 */
export function inspectRequest(request: ToolPolicyEvaluationRequest): string {
  switch (request.source) {
    case 'model':
      return (
        request.context.execution.turnId + request.intent.origin.modelCallId
      )
    case 'tool-task':
      return request.context.execution.turnId + request.intent.origin.itemId
    case 'external-mcp':
      return request.intent.origin.clientId + request.intent.origin.auditId
  }
}

/** 三分支需要显式处理；审批分支的版本和展示数据均有明确类型。 */
export function inspectDecision(result: ToolPolicyDecision): string {
  switch (result.decision) {
    case 'allow':
      return result.policyRevision
    case 'deny':
      return result.error.code + result.error.message
    case 'approval-required':
      return result.policyRevision + result.approval.reason
  }
}

/** 两个端口可独立消费，不把准备评估当作最后检查，也不执行任何工具。 */
export async function consumeService(
  service: PolicyService,
): Promise<readonly [ToolPolicyDecision, ToolPolicyDispatchDecision]> {
  const prepared: ToolPolicyDecision = await service.evaluate(taskEvaluation)
  const checked: ToolPolicyDispatchDecision =
    await service.revalidateDispatch(dispatchRequest)
  return [prepared, checked]
}

/** 拒绝来源错配、不完整 intent 和调用者自报批准/策略的输入。 */
export function rejectRequests(): void {
  // @ts-expect-error 策略输入不能省略规范 intent。
  const noIntent: ToolPolicyEvaluationRequest<'model'> = {
    source: 'model',
    context: rootContext,
    signal: modelRequest.signal,
  }
  // @ts-expect-error 参数尚未规范化的原工具请求不能直接充当策略输入。
  const rawRequest: ToolPolicyEvaluationRequest = modelRequest
  // @ts-expect-error 实时信号不能省略。
  const noSignal: ToolPolicyEvaluationRequest<'model'> = {
    source: 'model',
    context: rootContext,
    intent: modelEvaluation.intent,
  }
  const controller: ToolPolicyEvaluationRequest<'model'> = {
    ...modelEvaluation,
    // @ts-expect-error 原生 AbortSignal 不替换为控制器。
    signal: new AbortController(),
  }
  const borrowedTurn: ToolPolicyEvaluationRequest<'external-mcp'> = {
    ...externalEvaluation,
    // @ts-expect-error 外部 MCP 不能借入活动 Turn 上下文，即使来源字段正确。
    context: rootContext,
  }
  const noTurn: ToolPolicyEvaluationRequest<'model'> = {
    ...modelEvaluation,
    // @ts-expect-error 模型来源不能使用没有 Turn 的独立上下文。
    context: externalRequest.context,
  }
  const wrongOrigin: ToolPolicyEvaluationRequest<'tool-task'> = {
    ...taskEvaluation,
    // @ts-expect-error 顶层来源不能配模型 origin 与确定性任务。
    intent: modelEvaluation.intent,
  }
  const broadOrigin: ToolPolicyEvaluationRequest<'model'> = {
    ...modelEvaluation,
    // @ts-expect-error 未收窄的通用 intent 不能冒充已经核对过的模型来源。
    intent,
  }
  const chosenPolicy: ToolPolicyEvaluationRequest = {
    ...modelEvaluation,
    // @ts-expect-error 调用者不能直接选择当前策略版本。
    policyRevision: 'other-policy',
  }
  const selfApproved: ToolPolicyEvaluationRequest = {
    ...modelEvaluation,
    // @ts-expect-error 调用者不能用布尔值声明已批准。
    approved: true,
  }
  const suppliedApproval: ToolPolicyEvaluationRequest = {
    ...modelEvaluation,
    // @ts-expect-error 准备请求不能夹带审批决定以跳过权威消费。
    approval: decisionReceipt,
  }
  const execute: ToolPolicyEvaluationRequest = {
    ...modelEvaluation,
    // @ts-expect-error 请求不接受直接执行函数。
    execute: () => undefined,
  }
  const hinted: ToolPolicyEvaluationRequest<'model'> = {
    ...modelEvaluation,
    // @ts-expect-error effect 不能被描述文字或 MCP hint 替换。
    intent: { ...modelEvaluation.intent, effects: ['readOnlyHint'] },
  }
  const callableArguments: ToolPolicyEvaluationRequest<'model'> = {
    ...modelEvaluation,
    // @ts-expect-error 规范参数仍须是 JSON 数据。
    intent: { ...modelEvaluation.intent, arguments: () => undefined },
  }
  void [
    noIntent,
    rawRequest,
    noSignal,
    controller,
    borrowedTurn,
    noTurn,
    wrongOrigin,
    broadOrigin,
    chosenPolicy,
    selfApproved,
    suppliedApproval,
    execute,
    hinted,
    callableArguments,
  ]
}

/** 决定分支不能混用未知版本、缺少原因或会话级批准。 */
export function rejectDecisions(): void {
  // @ts-expect-error allow 必须具有当前明确策略版本。
  const unknownAllow: ToolPolicyDecision = { ...allowed, policyRevision: null }
  // @ts-expect-error 审批要求也不能绑定未知策略版本。
  const unknownApproval: ToolPolicyDecision = {
    ...requiresApproval,
    policyRevision: null,
  }
  // @ts-expect-error allow 不能同时要求审批。
  const allowAndAsk: ToolPolicyDecision = { ...allowed, approval: requirement }
  // @ts-expect-error 审批分支不能省略模板。
  const askWithoutTemplate: ToolPolicyDecision = {
    ...requiresApproval,
    approval: null,
  }
  // @ts-expect-error deny 必须给出明确原因。
  const denyWithoutError: ToolPolicyDecision = { ...denied, error: null }
  // @ts-expect-error 硬拒绝不能同时附带可消费的审批要求。
  const denyAndAsk: ToolPolicyDecision = { ...denied, approval: requirement }
  // @ts-expect-error allow 分支没有失败错误。
  const allowWithError: ToolPolicyDecision = { ...allowed, error: denial }
  const sessionApproval: ToolPolicyDecision = {
    ...allowed,
    // @ts-expect-error 未知决定不能默认放行。
    decision: 'approve_session',
  }
  // @ts-expect-error 通用允许/拒绝不能省略本次评估身份等关联。
  const noBinding: ToolPolicyDecision = {
    decision: 'allow',
    policyRevision: 'policy-1',
    approval: null,
    error: null,
  }
  // @ts-expect-error 审批模板不是已经持久化的 PendingApproval。
  const pendingFromTemplate: PendingApproval = requirement
  // @ts-expect-error 准备评估不能充当持久派发授权。
  const authorizationFromDecision: ToolDispatchAuthorization = allowed
  const cached: ToolPolicyApprovalRequirement = {
    ...requirement,
    // @ts-expect-error 审批模板不提供会话级批准字段。
    approveForSession: true,
  }
  // @ts-expect-error 未知错误码不属于封闭的策略拒绝原因。
  const unknownError: ToolPolicyDenial = { code: 'anything', message: '未知' }
  const nativeError: ToolPolicyDecision = {
    ...denied,
    // @ts-expect-error 原始异常不能替代可展示的明确错误。
    error: new Error('内部异常'),
  }
  // @ts-expect-error 审批最晚有效时间必须明确提供。
  const noExpiry: ToolPolicyApprovalRequirement = {
    reason: '确认',
    argumentsSummary: '',
    resourceScopeSummary: '当前目标',
  }
  void [
    unknownAllow,
    unknownApproval,
    allowAndAsk,
    askWithoutTemplate,
    denyWithoutError,
    denyAndAsk,
    allowWithError,
    sessionApproval,
    noBinding,
    pendingFromTemplate,
    authorizationFromDecision,
    cached,
    unknownError,
    nativeError,
    noExpiry,
  ]
}

/** 派发阶段要求原评估和持久授权，既不补审批，也不直接消费决定凭据。 */
export function rejectDispatch(service: PolicyService): void {
  // @ts-expect-error 准备阶段的 allow 也不能冒充派发阶段的 allow。
  const preparedAsDispatch: ToolPolicyDispatchDecision = allowed
  // @ts-expect-error 派发检查结果不能倒用为创建审批的初次评估。
  const dispatchAsPreparation: ToolPolicyDecision = dispatchAllowed
  // @ts-expect-error 原评估要求审批时，派发授权不能省略实际消费关联。
  const skippedConsumption: ToolPolicyDispatchRequest = {
    ...modelEvaluation,
    evaluation: requiresApproval,
    authorization: { ...authorization, approval: null },
  }
  // @ts-expect-error 原评估无需人工审批时，不能夹带其他批准的消费记录。
  const unrelatedConsumption: ToolPolicyDispatchRequest = {
    ...modelEvaluation,
    evaluation: allowed,
    authorization: { ...authorization, approval: consumption },
  }
  // @ts-expect-error 初次准备不能省略持久授权而进入最终复核。
  service.revalidateDispatch(modelEvaluation)
  const rejected: ToolPolicyDispatchRequest = {
    ...dispatchRequest,
    // @ts-expect-error 被拒绝的评估不能进入派发阶段。
    evaluation: denied,
  }
  // @ts-expect-error 不能缺少原评估关联。
  const noEvaluation: ToolPolicyDispatchRequest = {
    ...modelEvaluation,
    authorization,
  }
  const receipt: ToolPolicyDispatchRequest = {
    ...dispatchRequest,
    // @ts-expect-error 决定凭据不是派发授权，也不是一次消费记录。
    authorization: decisionReceipt,
  }
  const onlyConsumption: ToolPolicyDispatchRequest = {
    ...dispatchRequest,
    // @ts-expect-error 一次消费本身也不能代替完整派发授权。
    authorization: consumption,
  }
  const rejectedConsumption: ToolPolicyDispatchRequest = {
    ...dispatchRequest,
    authorization: {
      ...authorization,
      approval: {
        ...consumption,
        // @ts-expect-error 拒绝决定不能写入批准消费。
        decision: { ...decisionReceipt, decision: 'reject' },
      },
    },
  }
  const askAtDispatch: ToolPolicyDispatchDecision = {
    ...dispatchAllowed,
    // @ts-expect-error 派发复核不能再次请求审批。
    decision: 'approval-required',
  }
  // @ts-expect-error 无法读取当前版本时不能通过复核。
  const unknownVersion: ToolPolicyDispatchDecision = {
    ...dispatchAllowed,
    policyRevision: null,
  }
  // @ts-expect-error 复核拒绝需要明确错误。
  const silentDenial: ToolPolicyDispatchDecision = {
    ...dispatchAllowed,
    decision: 'deny',
    error: null,
  }
  const nativeGrant: ToolPolicyDispatchDecision = {
    ...dispatchAllowed,
    // @ts-expect-error 复核通过不能夹带原生 grant。
    grantId: 'native-grant',
  }
  const result: ToolPolicyDispatchDecision = {
    ...dispatchAllowed,
    // @ts-expect-error 复核通过不能夹带工具执行结果。
    output: { value: true },
  }
  // @ts-expect-error 两个服务方法都是必需的强制管线，不能只安装准备评估。
  const optionalRecheck: PolicyService = { evaluate: service.evaluate }
  const wrongReturn: PolicyService = {
    ...service,
    // @ts-expect-error 初次三分支决定不能代替最终两分支检查的返回类型。
    revalidateDispatch: service.evaluate,
  }
  void [
    preparedAsDispatch,
    dispatchAsPreparation,
    skippedConsumption,
    unrelatedConsumption,
    rejected,
    noEvaluation,
    receipt,
    onlyConsumption,
    rejectedConsumption,
    askAtDispatch,
    unknownVersion,
    silentDenial,
    nativeGrant,
    result,
    optionalRecheck,
    wrongReturn,
  ]
}

/** 消费者只能读取稳定快照，不能更换工具、参数、目标、scope 或策略结论。 */
export function rejectMutation(): void {
  // @ts-expect-error 回执的阶段不能由消费者改写。
  evaluation.phase = 'dispatch'
  // @ts-expect-error 请求判别字段只读。
  modelEvaluation.source = 'tool-task'
  // @ts-expect-error intent 的不可变版本不能在审批后原地更新。
  modelEvaluation.intent.revision = 'intent-2'
  // @ts-expect-error 参数字段只读，不允许审批后改值。
  modelEvaluation.intent.arguments = { operation: 'delete' }
  // @ts-expect-error 实际资源列表只读。
  modelEvaluation.intent.resources.push({
    namespace: 'browser.tab',
    resourceId: 'other',
  })
  // @ts-expect-error 最大授权范围只读。
  modelEvaluation.context.authorization.scopeId = 'wider-scope'
  // @ts-expect-error 审批最晚期限只读。
  requirement.expiresAt = 1900000000000
  // @ts-expect-error 评估结论不能由消费者改写。
  allowed.policyRevision = 'policy-2'
  // @ts-expect-error 持久授权的审批消费不能被消费者去掉。
  dispatchRequest.authorization.approval = null
}
