/** 仅由 tsc 检查的消费者样例；拒绝样例不执行，不证明真实授权或取消行为。 */

import type {
  CallerContext,
  ExecutionAuthorization,
  ExecutionBudget,
  ExecutionBudgetLimits,
  ExecutionContext,
  ExecutionPrincipal,
  ExecutionResourceReference,
  ExecutionResources,
  TurnExecutionContext,
  TurnExecutionIdentity,
  TurnExecutionLineage,
} from '@browseros/harness-core-api/execution-context'
import type { InitializeSession } from '@browseros/harness-protocol/app/initialize'
import type { TurnBudgetLimits } from '@browseros/harness-protocol/app/turn'

/** 正常连接复用协议身份，不另建可由业务参数覆盖的身份字段。 */
export const session: Readonly<InitializeSession> = {
  profileId: 'profile-1',
  subjectId: 'subject-1',
  connectionId: 'connection-1',
}

/** 连接调用者与内部调用者共用同一 Host，内部入口无需伪造连接。 */
export const callers: readonly CallerContext[] = [
  { type: 'connection', hostEpoch: 'host-1', session },
  {
    type: 'internal',
    hostEpoch: 'host-1',
    principal: { profileId: session.profileId, subjectId: session.subjectId },
  },
]

/** 显式有效上限；null 的含义只限本层，0 保留禁止该活动的协议语义。 */
export const limits: ExecutionBudgetLimits = {
  maxSteps: 20,
  maxModelAttempts: 25,
  maxToolCalls: 30,
  maxInputTokens: null,
  maxOutputTokens: 8000,
  timeoutMs: 180000,
  maxConcurrency: 1,
  maxArtifactBytes: 0,
}

/** 共用预算、授权和资源描述；这些字符串只作类型样例，不对应真实运行记录。 */
export const baseContext: ExecutionContext = {
  hostEpoch: 'host-1',
  principal: { profileId: session.profileId, subjectId: session.subjectId },
  authorization: {
    scopeId: 'authorization-1',
    policyRevision: 'policy-1',
    readOnly: true,
  },
  budget: { accountId: 'budget-1', limits },
  signal: new AbortController().signal,
  deadlineAt: 1800000000000,
  resources: { scopeId: 'resources-1', workspace: null, references: [] },
}

/** 根 Turn 具有独立持久定位及运行实例，不携带连接生命周期。 */
export const rootContext: TurnExecutionContext = {
  ...baseContext,
  execution: {
    threadId: 'thread-1',
    turnId: 'turn-1',
    agentInstanceId: 'agent-1',
  },
  lineage: { type: 'root' },
}

/** 子执行使用自己的身份、资源 scope 和信号，预算仍关联根任务账户。 */
export const childContext: TurnExecutionContext = {
  ...baseContext,
  execution: {
    threadId: 'thread-2',
    turnId: 'turn-2',
    agentInstanceId: 'agent-2',
  },
  budget: {
    accountId: rootContext.budget.accountId,
    limits: { ...limits, maxSteps: 5 },
  },
  signal: new AbortController().signal,
  resources: {
    scopeId: 'resources-2',
    workspace: { namespace: 'fs.workspace', resourceId: 'workspace-2' },
    references: [{ namespace: 'browser.tab', resourceId: 'tab-reference-2' }],
  },
  lineage: {
    type: 'delegation',
    delegationId: 'delegation-1',
    parentThreadId: rootContext.execution.threadId,
    parentTurnId: rootContext.execution.turnId,
    parentItemId: 'item-1',
    parentInvocationId: 'invocation-1',
  },
}

/** 消费者按来源收窄，连接身份和内部主体不会成为可选字段集合。 */
export function readPrincipal(caller: CallerContext): ExecutionPrincipal {
  const principal =
    caller.type === 'connection' ? caller.session : caller.principal
  return { profileId: principal.profileId, subjectId: principal.subjectId }
}

/** 调用方不能通过静态接口修改身份、授权、预算、引用和父子关系。 */
export function rejectMutations(
  context: TurnExecutionContext,
  caller: CallerContext,
): void {
  // @ts-expect-error 执行主体只读。
  context.principal.subjectId = 'other-subject'
  // @ts-expect-error 取消控制器不交给上下文消费者。
  context.signal.abort()
  // @ts-expect-error 有效授权描述只读。
  context.authorization.readOnly = false
  // @ts-expect-error 预算账户不能由消费者替换。
  context.budget.accountId = 'new-account'
  // @ts-expect-error 有效预算不能由 Driver 扩大。
  context.budget.limits.maxSteps = 999
  // @ts-expect-error 资源列表只读。
  context.resources.references.push({
    namespace: 'browser.tab',
    resourceId: 'other-tab',
  })
  if (context.resources.workspace) {
    // @ts-expect-error 工作区引用自身也只读。
    context.resources.workspace.resourceId = 'other-workspace'
  }
  // @ts-expect-error 持久 Turn 身份只读。
  context.execution.turnId = 'other-turn'
  // @ts-expect-error 不能把执行信号替换为连接信号。
  context.signal = new AbortController().signal
  if (context.lineage.type === 'delegation') {
    // @ts-expect-error 真实父调用身份只读。
    context.lineage.parentInvocationId = 'other-invocation'
  }
  if (caller.type === 'connection') {
    // @ts-expect-error 初始化身份只读。
    caller.session.connectionId = 'other-connection'
  }
}

// @ts-expect-error 连接入口必须提供完整初始化身份。
export const missingSession: CallerContext = {
  type: 'connection',
  hostEpoch: 'host-1',
}
// @ts-expect-error 内部入口也必须绑定实际主体。
export const missingPrincipal: CallerContext = {
  type: 'internal',
  hostEpoch: 'host-1',
}
/** 无效内部入口的连接字段在其实际属性处产生编译诊断。 */
export const fakeInternal: CallerContext = {
  type: 'internal',
  hostEpoch: 'host-1',
  // @ts-expect-error 连接字段不能替代内部主体。
  session,
}
// @ts-expect-error 协议中的可选请求上限不能直接充当完整有效上限。
export const unresolvedLimits: ExecutionBudgetLimits = {} as TurnBudgetLimits
// @ts-expect-error 必须显式提供所有预算项，不能省略或默认为无限。
export const incompleteLimits: ExecutionBudgetLimits = { maxSteps: 1 }
/** 有效预算项必须为明确数值或 null。 */
export const undefinedLimit: ExecutionBudgetLimits = {
  ...limits,
  // @ts-expect-error 有效预算项拒绝 undefined，未设置上限须显式使用 null。
  maxSteps: undefined,
}
// @ts-expect-error 预算必须关联权威账户。
export const missingBudgetAccount: ExecutionBudget = { limits }
// @ts-expect-error 授权关联须提供策略版本。
export const missingPolicyRevision: ExecutionAuthorization = {
  scopeId: 'authorization-1',
  readOnly: true,
}
// @ts-expect-error 资源引用必须带解析器命名空间。
export const missingNamespace: ExecutionResourceReference = {
  resourceId: 'resource-1',
}
// @ts-expect-error 资源作用域不能缺失所有者关联。
export const missingResourceScope: ExecutionResources = {
  workspace: null,
  references: [],
}
// @ts-expect-error Turn 身份不能用连接身份代替。
export const connectionAsExecution: TurnExecutionIdentity = session
// @ts-expect-error 当前执行必须区分运行实例和持久 Thread/Turn。
export const missingInstance: TurnExecutionIdentity = {
  threadId: 'thread-2',
  turnId: 'turn-2',
}
// @ts-expect-error 委派必须保留真实父 Turn、Item 和 invocation 关联。
export const incompleteParent: TurnExecutionLineage = {
  type: 'delegation',
  delegationId: 'delegation-1',
  parentThreadId: 'thread-1',
}
// @ts-expect-error 即使其余父定位齐全，也必须提供实际父调用身份。
export const missingParentInvocation: TurnExecutionLineage = {
  type: 'delegation',
  delegationId: 'delegation-1',
  parentThreadId: 'thread-1',
  parentTurnId: 'turn-1',
  parentItemId: 'item-1',
}
/** 根分支不能声明父委派字段。 */
export const parentOnRoot: TurnExecutionLineage = {
  type: 'root',
  // @ts-expect-error 根执行不能携带委派父调用字段。
  parentInvocationId: 'invocation-1',
}
/** 执行上下文的显式字段不含连接身份。 */
export const connectionOnExecution: ExecutionContext = {
  ...baseContext,
  // @ts-expect-error TypeScript 消费者不能把连接 ID 填入通用执行上下文字段。
  connectionId: session.connectionId,
}
