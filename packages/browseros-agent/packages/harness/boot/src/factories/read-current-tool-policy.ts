import { isDeepStrictEqual } from 'node:util'
import {
  captureToolPolicyApproval,
  captureToolPolicyLimits,
  type ToolPolicyBinding,
} from '@browseros/harness-core/policy/policy-service'
import type {
  ScopeRegistry,
  TurnScopeBinding,
} from '@browseros/harness-core/scopes/scope-registry'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import {
  captureHostPolicyRequest,
  type HostToolPolicyScope,
  type HostToolPolicySnapshot,
  isLive,
  policyTimestamp,
  type ResolveToolPolicyDependencies,
} from './resolve-tool-policy'

type ReadCurrent = ResolveToolPolicyDependencies['readCurrent']

/** 资源 owner 在同一次读取中绑定最终动作、当前版本、授予与脱敏审批规则。 */
export type ResourceOwnerToolPolicy = Pick<
  HostToolPolicyScope,
  'active' | 'expiresAt' | 'resourceGrants' | 'approval' | 'limits'
> & {
  readonly binding: ToolPolicyBinding
  readonly policyRevision: HostToolPolicySnapshot['policyRevision']
}

export interface ReadCurrentToolPolicyDependencies
  extends Pick<ResolveToolPolicyDependencies, 'hostEpoch' | 'now'> {
  readonly scopes: Pick<ScopeRegistry, 'resolve'>
  /** 按实际登记和最终 intent 查验授权范围。无法确认时返回 null。 */
  readonly readOwnerPolicy: (
    live: TurnScopeBinding,
    request: Parameters<ReadCurrent>[0],
  ) => Promise<ResourceOwnerToolPolicy | null>
}

/** 先检查整份 owner 回执，再分离数据。无效授予即使已过期也不能混入快照。 */
function captureOwnerFacts(
  answer: ResourceOwnerToolPolicy,
  binding: ToolPolicyBinding,
  deadlineAt: number,
) {
  JsonValueSchema.parse(answer)
  const facts = structuredClone(answer)
  if (
    !isDeepStrictEqual(facts.binding, binding) ||
    typeof facts.policyRevision !== 'string' ||
    !facts.policyRevision ||
    !Array.isArray(facts.resourceGrants)
  )
    return null
  for (const grant of facts.resourceGrants) {
    if (
      grant.resourceScopeId !== binding.resourceScopeId ||
      typeof grant.active !== 'boolean'
    )
      return null
    if (grant.expiresAt !== null) policyTimestamp(grant.expiresAt)
  }
  const { readOnly, effects, capabilities } = captureToolPolicyLimits(
    JsonValueSchema.parse({
      ...facts.limits,
      resources: facts.resourceGrants.map((grant) => grant.resource),
    }),
  )
  const approval = captureToolPolicyApproval(
    JsonValueSchema.parse(facts.approval),
    deadlineAt,
  )
  return { ...facts, limits: { readOnly, effects, capabilities }, approval }
}

/** 普通 root Turn 的 Host 查询。每次调用都重读资源 owner。 */
export function createReadCurrentToolPolicy(
  dependencies: ReadCurrentToolPolicyDependencies,
): ReadCurrent {
  const { hostEpoch, scopes } = dependencies
  if (typeof hostEpoch !== 'string' || !hostEpoch)
    throw new Error('缺少策略查询 Host')
  const resolve = scopes.resolve.bind(scopes)
  const now = dependencies.now.bind(dependencies)
  const read = dependencies.readOwnerPolicy.bind(dependencies)
  return async (input) => {
    try {
      const request = captureHostPolicyRequest(input, hostEpoch)
      if (!request) return null
      const { binding, intent, signal } = request
      const { origin, principal, resourceScopeId } = binding
      if (origin.source === 'external-mcp' || origin.lineage.type !== 'root')
        return null
      const startedAt = policyTimestamp(now())
      if (startedAt >= intent.deadlineAt) return null
      const target = {
        hostEpoch,
        principal,
        resourceScopeId,
        execution: origin.turn,
      }
      const live = resolve(target)
      if (!live) return null
      const answer = await read(live, request)
      AbortSignal.prototype.throwIfAborted.call(signal)
      if (!answer) return null
      const facts = captureOwnerFacts(answer, binding, intent.deadlineAt)
      const at = Math.max(startedAt, policyTimestamp(now()))
      if (
        !facts ||
        at >= intent.deadlineAt ||
        !isLive(facts, at) ||
        (facts.approval !== null && facts.approval.expiresAt <= at) ||
        resolve(target) !== live
      )
        return null
      AbortSignal.prototype.throwIfAborted.call(signal)
      return {
        invocationId: binding.invocationId,
        intentRevision: binding.intentRevision,
        policyRevision: facts.policyRevision,
        scopes: [
          {
            hostEpoch,
            principal: live.principal,
            resourceScopeId,
            scopeId: binding.scopeId,
            owner: {
              type: 'turn',
              turn: live.execution,
              lineage: origin.lineage,
            },
            parentScopeId: null,
            active: true,
            expiresAt: facts.expiresAt,
            limits: facts.limits,
            resourceGrants: facts.resourceGrants,
            approval: facts.approval,
          },
        ],
      }
    } catch {
      return null
    }
  }
}
