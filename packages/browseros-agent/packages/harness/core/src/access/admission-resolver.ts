/** 接纳前固定执行元数据；不提交 Turn、不取得资源，也不启动 Driver。 */
import type { TurnConfigurationSnapshot } from '@browseros/harness-core-api/configuration'
import { parseNativeDriverData } from '@browseros/harness-core-api/configuration-data'
import type {
  CallerContext,
  ExecutionAuthorization,
  ExecutionBudget,
  ExecutionBudgetLimits,
  ExecutionPrincipal,
  ExecutionResourceReference,
  ExecutionResources,
  TurnExecutionContext,
  TurnExecutionIdentity,
  TurnExecutionLineage,
} from '@browseros/harness-core-api/execution-context'
import { isExpertCancelAdmission } from '@browseros/harness-core-api/ports/expert-task'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import { parseTurnConfigurationFields } from '@browseros/harness-core-api/preset-data'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type BrowserReadSelection,
  BrowserReadSelectionSchema,
} from '@browseros/harness-protocol/app/browser-turn'
import { DriverDescriptorSchema } from '@browseros/harness-protocol/app/capabilities'
import { ExpertTurnSelectionSchema } from '@browseros/harness-protocol/app/expert-turn'
import { InitializeSessionSchema } from '@browseros/harness-protocol/app/initialize'
import {
  type ThreadItem,
  ThreadItemSchema,
} from '@browseros/harness-protocol/app/item'
import {
  type ChatPresetSelection,
  ChatPresetSelectionSchema,
} from '@browseros/harness-protocol/app/preset'
import {
  type ThreadSnapshot,
  ThreadSnapshotSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  type Turn,
  type TurnBudgetLimits,
  type TurnStartParams,
  TurnStartParamsSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  HARNESS_ERROR_CODES,
  type HarnessErrorCode,
} from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import type { ExpertTurnBinding } from '../runtime/expert-turn'
import { expertCancellationTarget } from '../runtime/tool-task'
import type { CallerAccessResolver } from './caller-access'
import {
  captureAuthorization,
  captureBudget,
  captureExecution,
  capturePrincipal,
  captureResource,
  captureResources,
  deadline,
  freeze,
  identity,
  keys,
  limitFields,
  record,
  timestamp,
} from './execution-data'

/** 仅映射有限 DTO；signal、函数和服务句柄不进入此视图。 */
type ReadonlyData<T> = T extends readonly (infer TItem)[]
  ? readonly ReadonlyData<TItem>[]
  : T extends object
    ? { readonly [TKey in keyof T]: ReadonlyData<T[TKey]> }
    : T

/** Controller 提供已读取的 Thread 与新执行身份；实际唯一性由接纳事务保证。 */
export interface AdmissionRequest {
  readonly caller: CallerContext
  readonly thread: ReadonlyData<ThreadSnapshot>
  readonly params: ReadonlyData<TurnStartParams>
  readonly execution: TurnExecutionIdentity
  /** 仅内部命令提供，绑定真实父 owner 与本次工具。 */
  readonly delegation?: AdmissionParent
  /** 仅由内部 Turn 接纳入口设置。 */
  readonly source?: 'tool-task'
  /** 仅可信 ToolTask 能为本次接纳指定工作区。 */
  readonly workspace?: NonNullable<ExecutionResources['workspace']>
  /** 可信根入口选择的原 Tab 资源。 */
  readonly browserTab?: ExecutionResourceReference
  readonly browserRead?: Readonly<BrowserReadSelection>
  readonly expert?: ExpertTurnBinding
  readonly chatSelection?: ChatPresetSelection
}

/** 可信 owner 提供真实父上下文与工具 Item；公共摘要不能证明父执行仍存活。 */
export interface AdmissionParent {
  readonly context: Readonly<
    Pick<
      TurnExecutionContext,
      | 'hostEpoch'
      | 'principal'
      | 'execution'
      | 'authorization'
      | 'budget'
      | 'deadlineAt'
    >
  >
  readonly item: ReadonlyData<ThreadItem>
  /** 仅来自当前父工具派发证明，用于选择本次子资源。 */
  readonly approvedResources?: ExecutionResources['references']
}

/**
 * 可信配置/权限/预算/资源 owner 解析的非秘密引用，不含活资源或清理句柄。
 * budget.limits 是服务端与 Agent 的上限；委派的范围须已受父最大授权约束。
 */
export interface AdmissionPlan {
  readonly configuration: TurnConfigurationSnapshot
  readonly authorization: ExecutionAuthorization
  readonly budget: ExecutionBudget
  readonly resources: ExecutionResources
  readonly deadlineAt: TurnExecutionContext['deadlineAt']
  readonly parent: AdmissionParent | null
}

/** 元数据解析只取得可信主体、固定目标和请求上限，不读取输入正文或连接凭据。 */
export interface AdmissionPlanRequest {
  readonly hostEpoch: CallerContext['hostEpoch']
  readonly principal: ExecutionPrincipal
  readonly thread: ReadonlyData<ThreadSnapshot>
  readonly execution: TurnExecutionIdentity
  readonly requestedBudget: Readonly<TurnBudgetLimits>
  readonly parent?: AdmissionParent
  readonly workspace?: NonNullable<ExecutionResources['workspace']>
  readonly browserTab?: ExecutionResourceReference
  readonly browserRead?: Readonly<BrowserReadSelection>
  readonly expert?: ExpertTurnBinding
  readonly chatSelection?: ChatPresetSelection
}

/**
 * 必需的可信委托，不提供默认配置或默认放行。
 * 只解析已有引用，不取得租约、预留/扣减预算、提交记录或派发；取消须收尾自有查询。
 */
export type AdmissionPlanResolver = (
  request: AdmissionPlanRequest,
  signal: AbortSignal,
) => Promise<RuntimeResult<AdmissionPlan>>

/** 拟接纳的稳定快照；没有 acceptedSeq，也不是可直接交给 Driver 的接纳凭证。 */
export interface ResolvedAdmission {
  readonly thread: ReadonlyData<ThreadSnapshot>
  readonly request: ReadonlyData<TurnStartParams>
  /** 在解析完成后取值；事务须使用此时间并复核期限，过期后不得移交执行。 */
  readonly createdAt: Turn['createdAt']
  readonly configuration: TurnConfigurationSnapshot
  readonly context: TurnExecutionContext
  /** 事实写入权限与资源执行权限独立，不沿用 signal 作为必要结算的取消信号。 */
  readonly persistenceScope: Extract<PersistenceScope, { access: 'write' }>
}

/** 接纳元数据入口；执行 signal 必须来自 Controller owner，不能来自 Client 请求。 */
export interface AdmissionResolver {
  readonly hostEpoch: CallerContext['hostEpoch']
  readonly resolve: (
    request: AdmissionRequest,
    signal: AbortSignal,
  ) => Promise<RuntimeResult<ResolvedAdmission>>
}

/** 捕获已有的两种可信 Caller；结构成立不代表认证已完成。 */
function captureCaller(input: unknown): CallerContext {
  const value = record(input)
  const hostEpoch = identity(value.hostEpoch)
  if (value.type === 'connection') {
    keys(value, ['type', 'hostEpoch', 'session'])
    return {
      type: 'connection',
      hostEpoch,
      session: InitializeSessionSchema.parse(value.session),
    }
  }
  if (value.type !== 'internal') throw new Error('未知接纳 Caller')
  keys(value, ['type', 'hostEpoch', 'principal'])
  return {
    type: 'internal',
    hostEpoch,
    principal: capturePrincipal(value.principal),
  }
}

/** 仅捕获固定版本引用；没有动态默认模型、秘密或模型 SDK。 */
function captureConfiguration(input: unknown): TurnConfigurationSnapshot {
  const value = parseTurnConfigurationFields(record(input))
  const agent = record(value.agent)
  keys(agent, ['agentDefinitionId', 'revision'])
  const rawDriver = record(value.driver)
  const descriptor = DriverDescriptorSchema.parse({
    kind: rawDriver.kind,
    capabilities: rawDriver.capabilities,
  })
  const base = {
    revision: identity(value.revision),
    profileId: identity(value.profileId),
    ...(value.preset ? { preset: value.preset } : {}),
    agent: {
      agentDefinitionId: identity(agent.agentDefinitionId),
      revision: identity(agent.revision),
    },
  }
  if (descriptor.kind === 'native-loop') {
    const native = parseNativeDriverData(rawDriver)
    const model = record(native.model)
    keys(model, ['providerId', 'providerRevision', 'modelId'])
    return {
      ...base,
      driver: {
        kind: descriptor.kind,
        capabilities: descriptor.capabilities,
        ...(native.skills ? { skills: native.skills } : {}),
        ...(native.mcp ? { mcp: native.mcp } : {}),
        ...(native.experts ? { experts: native.experts } : {}),
        ...(native.browserRead ? { browserRead: native.browserRead } : {}),
        model: {
          providerId: identity(model.providerId),
          providerRevision: identity(model.providerRevision),
          modelId: identity(model.modelId),
        },
      },
    }
  }
  if (descriptor.kind === 'acp') {
    keys(rawDriver, ['kind', 'capabilities', 'acp'])
    const acp = record(rawDriver.acp)
    keys(acp, ['agentId', 'revision'])
    return {
      ...base,
      driver: {
        kind: descriptor.kind,
        capabilities: descriptor.capabilities,
        acp: {
          agentId: identity(acp.agentId),
          revision: identity(acp.revision),
        },
      },
    }
  }
  keys(rawDriver, ['kind', 'capabilities'])
  return {
    ...base,
    driver: { kind: descriptor.kind, capabilities: descriptor.capabilities },
  }
}

/** 父上下文只读定位，不接受父 signal 或旧清理句柄来复活 owner。 */
function captureParent(input: unknown): AdmissionParent | null {
  if (input === null) return null
  const value = record(input)
  const approved = value.approvedResources
  keys(value, [
    'context',
    'item',
    ...(approved === undefined ? [] : ['approvedResources']),
  ])
  if (approved !== undefined && !Array.isArray(approved))
    throw new Error('父工具授权资源必须是数组')
  const context = record(value.context)
  keys(context, [
    'hostEpoch',
    'principal',
    'execution',
    'authorization',
    'budget',
    'deadlineAt',
  ])
  return {
    context: {
      hostEpoch: identity(context.hostEpoch),
      principal: capturePrincipal(context.principal),
      execution: captureExecution(context.execution),
      authorization: captureAuthorization(context.authorization),
      budget: captureBudget(context.budget),
      deadlineAt: deadline(context.deadlineAt),
    },
    item: ThreadItemSchema.parse(value.item),
    ...(approved === undefined
      ? {}
      : { approvedResources: approved.map(captureResource) }),
  }
}

/** 计划是有限数据快照，不保存解析器返回的可变对象。 */
function capturePlan(input: unknown): AdmissionPlan {
  const value = record(input)
  keys(value, [
    'configuration',
    'authorization',
    'budget',
    'resources',
    'deadlineAt',
    'parent',
  ])
  return {
    configuration: captureConfiguration(value.configuration),
    authorization: captureAuthorization(value.authorization),
    budget: captureBudget(value.budget),
    resources: captureResources(value.resources),
    deadlineAt: deadline(value.deadlineAt),
    parent: captureParent(value.parent),
  }
}

/** 委托返回必须是明确结果；异常或坏数据继续 reject，交由外层隔离诊断。 */
function captureResult<T>(
  input: unknown,
  capture: (value: unknown) => T,
): RuntimeResult<T> {
  const value = record(input)
  if (value.ok === true) {
    keys(value, ['ok', 'value'])
    return { ok: true, value: capture(value.value) }
  }
  if (value.ok !== false) throw new Error('接纳解析必须返回明确结果')
  keys(value, ['ok', 'error'])
  const error = record(value.error)
  keys(error, ['message', 'data'])
  return freeze({
    ok: false,
    error: {
      message: identity(error.message),
      data: HarnessErrorDataSchema.parse(error.data),
    },
  })
}

/** 捕获持久化写范围，不借此填充执行授权，也不授予额外存储访问。 */
function captureWriteScope(
  input: unknown,
): ResolvedAdmission['persistenceScope'] {
  const value = record(input)
  keys(value, ['hostEpoch', 'principal', 'authorization', 'access'])
  const authorization = record(value.authorization)
  keys(authorization, ['scopeId', 'policyRevision'])
  if (value.access !== 'write') throw new Error('接纳必须取得持久化写范围')
  return {
    hostEpoch: identity(value.hostEpoch),
    principal: capturePrincipal(value.principal),
    access: 'write',
    authorization: {
      scopeId: identity(authorization.scopeId),
      policyRevision: identity(authorization.policyRevision),
    },
  }
}

/** 已知业务拒绝不附带后端细节，不等于副作用回滚或允许重做。 */
function refused(
  code: Exclude<HarnessErrorCode, 'CURSOR_EXPIRED'>,
  message: string,
): RuntimeResult<never> {
  return freeze({
    ok: false,
    error: { message, data: { code, retryable: false } },
  })
}

/** 从真实父工具关联推导 lineage；生存性、串行限制和私有权威记录仍由 owner 复核。 */
function lineageOf(
  request: AdmissionRequest,
  principal: ExecutionPrincipal,
  plan: AdmissionPlan,
): TurnExecutionLineage {
  const origin = request.thread.thread.origin
  const parent = plan.parent
  if (origin.type === 'root') {
    if (parent !== null) throw new Error('根 Thread 不能附带父执行')
    return { type: 'root' }
  }
  if (parent === null) throw new Error('委派接纳缺少真实父执行')
  const context = parent.context
  const item = parent.item
  const payload = item.payload
  if (
    context.hostEpoch !== request.caller.hostEpoch ||
    context.principal.profileId !== principal.profileId ||
    context.execution.threadId !== origin.parentThreadId ||
    context.execution.threadId === request.execution.threadId ||
    context.execution.turnId === request.execution.turnId ||
    context.execution.agentInstanceId === request.execution.agentInstanceId ||
    item.profileId !== principal.profileId ||
    item.threadId !== context.execution.threadId ||
    item.turnId !== context.execution.turnId ||
    payload.type !== 'tool_call' ||
    payload.delegation?.delegationId !== origin.delegationId ||
    payload.delegation.childThreadId !== request.execution.threadId ||
    payload.delegation.childTurnId !== request.execution.turnId ||
    context.budget.accountId !== plan.budget.accountId
  )
    throw new Error('委派父子身份、工具关联或共享预算账户不一致')
  return {
    ...origin,
    parentTurnId: context.execution.turnId,
    parentItemId: item.itemId,
    parentInvocationId: payload.invocationId,
  }
}

/** null/省略表示本层无上限，0 是有效上限，永不使用 truthy 合并。 */
function minimum(...values: (number | null | undefined)[]): number | null {
  const finite = values.filter(
    (value): value is number => value !== null && value !== undefined,
  )
  return finite.length === 0 ? null : Math.min(...finite)
}

/** 只合并静态上限；共享账户的预留、已用量与父剩余额度由同事务账本强制执行。 */
export function intersectBudgetLimits(
  limits: ExecutionBudgetLimits,
  ...caps: readonly Readonly<Partial<ExecutionBudgetLimits>>[]
): ExecutionBudgetLimits {
  return Object.fromEntries(
    limitFields.map((key) => [
      key,
      minimum(limits[key], ...caps.map((cap) => cap[key])),
    ]),
  ) as ExecutionBudgetLimits
}

function effectiveBudget(
  plan: AdmissionPlan,
  requested: Readonly<TurnBudgetLimits>,
): ExecutionBudget {
  const limits = intersectBudgetLimits(
    plan.budget.limits,
    requested,
    plan.parent?.context.budget.limits ?? {},
  )
  return { accountId: plan.budget.accountId, limits }
}

/** 可信访问委托也不能替换 Caller 主体或启动实例。 */
function assertAccessBinding(
  request: AdmissionRequest,
  scope: ResolvedAdmission['persistenceScope'],
  hostEpoch: CallerContext['hostEpoch'],
): void {
  const source =
    request.caller.type === 'connection'
      ? request.caller.session
      : request.caller.principal
  if (
    scope.hostEpoch !== hostEpoch ||
    request.caller.hostEpoch !== hostEpoch ||
    scope.principal.profileId !== source.profileId ||
    scope.principal.subjectId !== source.subjectId
  )
    throw new Error('访问解析替换了接纳 Host 或主体')
}

function captureExpert(value: unknown): ExpertTurnBinding {
  const input = record(value)
  keys(input, ['expertId', 'expertRevision', 'textDigest'])
  const { textDigest, ...selection } = input
  if (typeof textDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(textDigest))
    throw new Error('专家任务正文摘要无效')
  return { ...ExpertTurnSelectionSchema.parse(selection), textDigest }
}

/** 入口在首次 await 前固定父定位和原始请求。 */
function captureAdmissionRequest(input: AdmissionRequest) {
  const value = record(input)
  keys(value, [
    'caller',
    'thread',
    'params',
    'execution',
    ...(value.delegation === undefined ? [] : ['delegation']),
    ...(value.source === undefined ? [] : ['source']),
    ...(value.workspace === undefined ? [] : ['workspace']),
    ...(value.browserTab === undefined ? [] : ['browserTab']),
    ...(value.browserRead === undefined ? [] : ['browserRead']),
    ...(value.chatSelection === undefined ? [] : ['chatSelection']),
    ...(value.expert === undefined ? [] : ['expert']),
  ])
  if (value.source !== undefined && value.source !== 'tool-task')
    throw new Error('未知接纳来源')
  const workspace =
    value.workspace === undefined ? undefined : captureResource(value.workspace)
  if (
    workspace &&
    (value.source !== 'tool-task' || workspace.namespace !== 'workspace')
  )
    throw new Error('只有可信工具任务可固定工作区')
  const parent =
    value.delegation === undefined ? null : captureParent(value.delegation)
  const request = freeze({
    caller: captureCaller(value.caller),
    thread: ThreadSnapshotSchema.parse(value.thread),
    params: TurnStartParamsSchema.parse(value.params),
    execution: captureExecution(value.execution),
  })
  const chatSelection =
    value.chatSelection === undefined
      ? undefined
      : ChatPresetSelectionSchema.parse(value.chatSelection)
  const expert =
    value.expert === undefined ? undefined : captureExpert(value.expert)
  const browserTab =
    value.browserTab === undefined
      ? undefined
      : captureResource(value.browserTab)
  const browserRead =
    value.browserRead === undefined
      ? undefined
      : BrowserReadSelectionSchema.parse(value.browserRead)
  if (browserRead && !browserTab) throw new Error('只读工具选择缺少原 Tab')
  if (
    (browserTab || expert || chatSelection) &&
    ((chatSelection &&
      (browserTab ||
        expert ||
        request.thread.thread.agentDefinitionId !==
          chatSelection.agentDefinitionId)) ||
      (browserTab && expert) ||
      request.caller.type !== 'internal' ||
      parent ||
      value.source ||
      workspace ||
      request.thread.thread.origin.type !== 'root' ||
      request.thread.thread.driver !== 'native-loop')
  )
    throw new Error('只有可信 Native Loop 根入口可单独固定 Tab、专家或对话配置')
  return {
    request,
    parent,
    toolTask: value.source === 'tool-task',
    workspace,
    browserTab,
    browserRead,
    expert,
    chatSelection,
  }
}

function matchesDriverSource(
  { caller, thread }: Pick<AdmissionRequest, 'caller' | 'thread'>,
  parent: AdmissionParent | null,
  toolTask: boolean,
) {
  if (!toolTask) return thread.thread.driver !== 'tool-task'
  return (
    thread.thread.driver === 'tool-task' &&
    thread.thread.origin.type === 'root' &&
    caller.type === 'internal' &&
    parent === null
  )
}

/** 资源选择作为受信元数据交给计划解析器。 */
function planRequest(
  {
    request,
    parent,
    workspace,
    browserTab,
    browserRead,
    expert,
    chatSelection,
  }: ReturnType<typeof captureAdmissionRequest>,
  scope: ResolvedAdmission['persistenceScope'],
): AdmissionPlanRequest {
  return freeze({
    hostEpoch: scope.hostEpoch,
    principal: scope.principal,
    thread: request.thread,
    execution: request.execution,
    requestedBudget: request.params.budget ?? {},
    ...(workspace === undefined ? {} : { workspace }),
    ...(browserTab === undefined ? {} : { browserTab }),
    ...(browserRead ? { browserRead } : {}),
    ...(expert === undefined ? {} : { expert }),
    ...(chatSelection === undefined ? {} : { chatSelection }),
    ...(parent === null ? {} : { parent }),
  })
}

/**
 * 创建接纳前解析入口；实例 owner 须与 Core 核对 Host 及同一访问解析器接线。
 * 不做幂等/互斥/CAS、不分配 acceptedSeq，不创建持久记录或释放外部服务。
 */
export function createAdmissionResolver(
  callerAccess: CallerAccessResolver,
  now: () => Turn['createdAt'],
  resolvePlan: AdmissionPlanResolver,
): AdmissionResolver {
  const hostEpoch = identity(callerAccess.hostEpoch)
  if (
    typeof callerAccess.resolve !== 'function' ||
    typeof now !== 'function' ||
    typeof resolvePlan !== 'function'
  )
    throw new Error('必须显式注入访问解析、时钟与接纳计划解析器')
  const resolveAccess = callerAccess.resolve.bind(callerAccess)
  return Object.freeze({
    hostEpoch,
    resolve: async (
      input: AdmissionRequest,
      signal: AbortSignal,
    ): Promise<RuntimeResult<ResolvedAdmission>> => {
      if (!(signal instanceof AbortSignal))
        throw new Error('接纳必须使用 owner 的原生执行 signal')
      signal.throwIfAborted()
      const captured = captureAdmissionRequest(input)
      const { request, parent, toolTask } = captured
      const rawAccess = await resolveAccess(
        request.caller,
        { method: 'turn/start', params: request.params },
        { signal },
      )
      signal.throwIfAborted()
      const access = captureResult(rawAccess, (input) => {
        const resolved = record(input)
        keys(resolved, ['caller', 'request', 'scope'])
        return captureWriteScope(resolved.scope)
      })
      if (!access.ok) return access
      const scope = freeze(access.value)
      assertAccessBinding(request, scope, hostEpoch)
      if (request.thread.thread.profileId !== scope.principal.profileId)
        return refused(
          HARNESS_ERROR_CODES.PERMISSION_DENIED,
          '当前主体没有此操作权限',
        )
      if (
        request.params.threadId !== request.thread.thread.threadId ||
        request.execution.threadId !== request.params.threadId ||
        request.thread.throughSeq < 1
      )
        throw new Error('接纳目标与已创建 Thread 的快照不一致')
      // 活跃槽位由幂等查询与同事务互斥决定，不能在这里提前拒绝重试请求。
      if (!matchesDriverSource(request, parent, toolTask))
        return refused(
          HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
          '文本接纳入口不支持确定性工具任务',
        )
      const metadata = planRequest(captured, scope)
      const rawPlan = await resolvePlan(metadata, signal)
      signal.throwIfAborted()
      const result = captureResult(rawPlan, capturePlan)
      if (!result.ok) return result
      // 专用命令的父身份由 Core 固定，配置 owner 只选择目标配置、授权和资源。
      const plan = freeze({
        ...result.value,
        parent: parent ?? result.value.parent,
      })
      const configuration = plan.configuration
      if (
        configuration.profileId !== scope.principal.profileId ||
        configuration.agent.agentDefinitionId !==
          request.thread.thread.agentDefinitionId ||
        configuration.driver.kind !== request.thread.thread.driver
      )
        throw new Error('固定配置与 Thread 绑定不一致')
      const lineage = lineageOf(request, scope.principal, plan)
      const budget = effectiveBudget(plan, metadata.requestedBudget)
      const createdAt = timestamp(now())
      // 可替换时钟也是同步外部调用，返回后再次确认 owner 没有停止。
      signal.throwIfAborted()
      const timeout = budget.limits.timeoutMs
      if (timeout !== null && timeout > Number.MAX_SAFE_INTEGER - createdAt)
        throw new Error('接纳期限超出安全整数范围')
      const deadlineAt = minimum(
        plan.deadlineAt,
        plan.parent?.context.deadlineAt,
        timeout === null ? null : createdAt + timeout,
      )
      if (deadlineAt !== null && deadlineAt <= createdAt)
        return refused(HARNESS_ERROR_CODES.STALE_RESOURCE, '执行期限已失效')
      // 先冻结纯数据，再单独放入原生 signal，保留取消能力及 owner 的控制权。
      const contextData = freeze({
        hostEpoch,
        principal: scope.principal,
        execution: request.execution,
        lineage,
        authorization: {
          ...plan.authorization,
          readOnly:
            (toolTask &&
              !(
                expertCancellationTarget(
                  configuration.agent.agentDefinitionId,
                  plan.authorization,
                  plan.resources,
                ) &&
                isExpertCancelAdmission(
                  configuration.agent.agentDefinitionId,
                  plan.authorization.scopeId,
                  request.params,
                )
              )) ||
            plan.authorization.readOnly ||
            (plan.parent?.context.authorization.readOnly ?? false),
        },
        budget,
        deadlineAt,
        resources: plan.resources,
      })
      signal.throwIfAborted()
      return Object.freeze({
        ok: true,
        value: Object.freeze({
          thread: request.thread,
          request: request.params,
          createdAt,
          configuration,
          context: Object.freeze({ ...contextData, signal }),
          persistenceScope: scope,
        }),
      })
    },
  })
}
