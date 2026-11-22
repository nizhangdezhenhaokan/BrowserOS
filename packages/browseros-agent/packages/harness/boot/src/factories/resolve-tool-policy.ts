/** 从 Host 的同一权威读面构造工具策略快照，供 Core 在两个阶段独立核对。 */
import { isDeepStrictEqual } from 'node:util'
import {
  type CurrentToolPolicy,
  captureToolIntent,
  captureToolPolicyApproval,
  captureToolPolicyBinding,
  captureToolPolicyLimits,
  type PolicyServiceDependencies,
  type ToolPolicyBinding,
  type ToolPolicyLimits,
} from '@browseros/harness-core/policy/policy-service'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'

type ResolveToolPolicy = PolicyServiceDependencies['resolvePolicy']
type PolicyRequest = Parameters<ResolveToolPolicy>[0]
type Origin = ToolPolicyBinding['origin']
type TurnOrigin = Exclude<Origin, { source: 'external-mcp' }>
type Approval = CurrentToolPolicy['approval']

type ScopeOwner =
  | {
      readonly type: 'turn'
      readonly turn: TurnOrigin['turn']
      readonly lineage: TurnOrigin['lineage']
    }
  | ({ readonly type: 'external-mcp' } & Readonly<
      Pick<Extract<Origin, { source: 'external-mcp' }>, 'clientId' | 'auditId'>
    >)

/** 域资源拥有者报告本次允许的具体资源、作用域和租约有效性。 */
export interface HostToolResourceGrant {
  readonly resourceScopeId: ToolPolicyBinding['resourceScopeId']
  readonly resource: ToolPolicyLimits['resources'][number]
  readonly active: boolean
  readonly expiresAt: number | null
}

/** 权威查询返回实际拥有者。父作用域和委派绑定来自当前执行记录。 */
export interface HostToolPolicyScope {
  readonly hostEpoch: ToolPolicyBinding['hostEpoch']
  readonly principal: ToolPolicyBinding['principal']
  readonly scopeId: ToolPolicyBinding['scopeId']
  readonly resourceScopeId: ToolPolicyBinding['resourceScopeId']
  readonly owner: ScopeOwner
  readonly active: boolean
  readonly expiresAt: number | null
  readonly parentScopeId: ToolPolicyBinding['scopeId'] | null
  readonly limits: Readonly<Omit<ToolPolicyLimits, 'resources'>>
  readonly resourceGrants: readonly HostToolResourceGrant[]
  /** 已脱敏，并针对同一最终 intent 生成。 */
  readonly approval: Approval
}

/** 作用域、祖先和实际资源授予来自一次一致的读面。 */
export interface HostToolPolicySnapshot {
  readonly invocationId: ToolPolicyBinding['invocationId']
  readonly intentRevision: ToolPolicyBinding['intentRevision']
  /** 相关规则、执行归属或授予发生变化时由权威来源更新。 */
  readonly policyRevision: CurrentToolPolicy['policyRevision']
  readonly scopes: readonly HostToolPolicyScope[]
}

/** 当前 Host 提供实际查验，适配器只借用其只读查询。 */
export interface ResolveToolPolicyDependencies {
  readonly hostEpoch: ToolPolicyBinding['hostEpoch']
  readonly now: () => number
  /**
   * 以当前主体和执行实例读取已核实的权限、父工具委派关系及资源授权。
   * 无法证明当前访问权时返回 null。同一快照内的所有审批规则针对同一最终 intent。
   */
  readonly readCurrent: (
    request: PolicyRequest,
  ) => Promise<HostToolPolicySnapshot | null>
}

function dataField<T extends object, K extends keyof T>(
  value: T,
  key: K,
): T[K] {
  const property = Object.getOwnPropertyDescriptor(value, key)
  if (!property?.enumerable || !Object.hasOwn(property, 'value'))
    throw new Error('权威策略请求必须使用自有数据字段')
  return property.value
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

export function policyTimestamp(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error('权威策略时间无效')
  return value
}

export function isLive(
  record: Pick<HostToolPolicyScope, 'active' | 'expiresAt'>,
  now: number,
) {
  return (
    record.active === true &&
    (record.expiresAt === null || policyTimestamp(record.expiresAt) > now)
  )
}

function ownerOf(origin: Origin): ScopeOwner {
  if (origin.source === 'external-mcp')
    return {
      type: 'external-mcp',
      clientId: origin.clientId,
      auditId: origin.auditId,
    }
  return { type: 'turn', turn: origin.turn, lineage: origin.lineage }
}

function matchesParent(
  child: HostToolPolicyScope,
  parent: HostToolPolicyScope,
) {
  const { owner } = child
  if (
    owner.type !== 'turn' ||
    owner.lineage.type !== 'delegation' ||
    parent.owner.type !== 'turn'
  )
    return false
  const { lineage, turn } = owner
  const target = parent.owner.turn
  return (
    validId(lineage.delegationId) &&
    validId(lineage.parentItemId) &&
    validId(lineage.parentInvocationId) &&
    validId(target.agentInstanceId) &&
    target.threadId === lineage.parentThreadId &&
    target.turnId === lineage.parentTurnId &&
    target.threadId !== turn.threadId &&
    target.turnId !== turn.turnId &&
    target.agentInstanceId !== turn.agentInstanceId
  )
}

/** 按权威记录中的父指针遍历。缺失、循环或身份失配都不能截断为合法祖先链。 */
function scopeChain(
  scopes: readonly HostToolPolicyScope[],
  binding: ToolPolicyBinding,
  now: number,
) {
  const byId = new Map<string, HostToolPolicyScope>()
  for (const scope of scopes) {
    if (!validId(scope.scopeId) || byId.has(scope.scopeId)) return null
    byId.set(scope.scopeId, scope)
  }
  const leaf = byId.get(binding.scopeId)
  if (
    !leaf ||
    !isDeepStrictEqual(leaf.principal, binding.principal) ||
    leaf.resourceScopeId !== binding.resourceScopeId ||
    !isDeepStrictEqual(leaf.owner, ownerOf(binding.origin))
  )
    return null

  const chain = [leaf]
  for (const current of chain) {
    if (
      !byId.delete(current.scopeId) ||
      current.hostEpoch !== binding.hostEpoch ||
      current.principal.profileId !== binding.principal.profileId ||
      !validId(current.principal.subjectId) ||
      !validId(current.resourceScopeId) ||
      !isLive(current, now)
    )
      return null
    const owner = current.owner
    if (
      owner.type === 'turn' &&
      owner.lineage.type !== 'root' &&
      owner.lineage.type !== 'delegation'
    )
      return null
    const hasParent =
      owner.type === 'turn' && owner.lineage.type === 'delegation'
    if (!hasParent)
      return current.parentScopeId === null && byId.size === 0 ? chain : null
    if (!validId(current.parentScopeId)) return null
    const parent = byId.get(current.parentScopeId)
    if (!parent || !matchesParent(current, parent)) return null
    chain.push(parent)
  }
  return null
}

/** 只传给 Core 同作用域、未撤权且未过期的实际资源引用。 */
function activeLimits(
  scope: HostToolPolicyScope,
  now: number,
): ToolPolicyLimits {
  if (
    !Array.isArray(scope.resourceGrants) ||
    scope.resourceGrants.some(
      (grant) => grant.resourceScopeId !== scope.resourceScopeId,
    )
  )
    throw new Error('资源授予与原作用域不一致')
  const resources = scope.resourceGrants
    .filter((grant) => isLive(grant, now))
    .map((grant) => grant.resource)
  const limits = captureToolPolicyLimits(
    JsonValueSchema.parse({ ...scope.limits, resources }),
  )
  return Object.freeze({
    ...limits,
    effects: Object.freeze(limits.effects),
    capabilities: Object.freeze(limits.capabilities),
    resources: Object.freeze(
      limits.resources.map((resource) => Object.freeze(resource)),
    ),
  })
}

/** 单次批准始终覆盖同一动作。保留祖先理由，使用最早的审批或执行期限。 */
function effectiveApproval(
  chain: readonly HostToolPolicyScope[],
  deadlineAt: number,
  now: number,
): Approval {
  const expiresAt = chain.reduce(
    (end, scope) => Math.min(end, scope.expiresAt ?? Infinity),
    deadlineAt,
  )
  const rules = chain
    .map((scope) =>
      captureToolPolicyApproval(
        JsonValueSchema.parse(scope.approval),
        expiresAt,
      ),
    )
    .filter((rule) => rule !== null)
  const [first, ...rest] = rules
  if (!first) return null
  const end = rest.reduce(
    (earliest, rule) => Math.min(earliest, rule.expiresAt),
    first.expiresAt,
  )
  if (end <= now) throw new Error('权威工具审批规则已过期')
  const combine = (
    field: 'reason' | 'argumentsSummary' | 'resourceScopeSummary',
  ) => [...new Set(rules.map((rule) => rule[field]).filter(Boolean))].join('；')
  return Object.freeze({
    reason: combine('reason'),
    argumentsSummary: combine('argumentsSummary'),
    resourceScopeSummary: combine('resourceScopeSummary'),
    expiresAt: end,
  })
}

/** 两个查询入口都只使用从最终 intent 重新捕获的绑定。 */
export function captureHostPolicyRequest(
  input: PolicyRequest,
  hostEpoch: string,
) {
  const signal = dataField(input, 'signal')
  AbortSignal.prototype.throwIfAborted.call(signal)
  const phase = dataField(input, 'phase')
  if (phase !== 'preparation' && phase !== 'dispatch') return null
  const intent = captureToolIntent(dataField(input, 'intent'))
  const binding = captureToolPolicyBinding(intent)
  if (
    binding.hostEpoch !== hostEpoch ||
    !isDeepStrictEqual(
      binding,
      JsonValueSchema.parse(dataField(input, 'binding')),
    )
  )
    return null
  return Object.freeze({ phase, binding, intent, signal })
}

/** 每次读当前快照。历史接纳版本只随 intent 保留，当前版本由 Host 权威给出。 */
export function createResolveToolPolicy(
  dependencies: ResolveToolPolicyDependencies,
): ResolveToolPolicy {
  const { hostEpoch } = dependencies
  if (!validId(hostEpoch)) throw new Error('工具策略装配缺少当前 Host')
  const now = dependencies.now.bind(dependencies)
  const readCurrent = dependencies.readCurrent.bind(dependencies)
  return async (input) => {
    try {
      const request = captureHostPolicyRequest(input, hostEpoch)
      if (!request) return null
      const { signal, binding, intent } = request
      const startedAt = policyTimestamp(now())
      if (startedAt >= intent.deadlineAt) return null
      const result = await readCurrent(request)
      AbortSignal.prototype.throwIfAborted.call(signal)
      const at = Math.max(startedAt, policyTimestamp(now()))
      if (result === null || at >= intent.deadlineAt) return null
      JsonValueSchema.parse(result)
      if (
        result.invocationId !== binding.invocationId ||
        result.intentRevision !== binding.intentRevision ||
        !validId(result.policyRevision) ||
        !Array.isArray(result.scopes)
      )
        return null
      const chain = scopeChain(result.scopes, binding, at)
      if (chain === null) return null
      const [limits, ...ancestors] = chain.map((scope) =>
        activeLimits(scope, at),
      )
      const approval = effectiveApproval(chain, intent.deadlineAt, at)
      AbortSignal.prototype.throwIfAborted.call(signal)
      return limits
        ? Object.freeze({
            binding,
            policyRevision: result.policyRevision,
            limits,
            ancestors: Object.freeze(ancestors),
            approval,
          })
        : null
    } catch {
      return null
    }
  }
}
