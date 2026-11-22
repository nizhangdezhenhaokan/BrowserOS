import { captureToolPolicyApproval } from '@browseros/harness-core/policy/policy-service'
import type {
  ScopeRegistry,
  TurnScopeBinding,
} from '@browseros/harness-core/scopes/scope-registry'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type {
  ReadCurrentToolPolicyDependencies,
  ResourceOwnerToolPolicy,
} from './read-current-tool-policy'
import {
  captureHostPolicyRequest,
  policyTimestamp,
} from './resolve-tool-policy'

export const THREAD_RESOURCE_NAMESPACE = 'harness.thread'
export const THREAD_READ_CAPABILITY = 'harness.thread.read'

/** 可信 Host 给已登记的某次执行授予读取本 Thread 的权限。 */
export interface ThreadToolGrantOptions {
  readonly scopeId: string
  readonly expiresAt: number | null
  readonly approval: ResourceOwnerToolPolicy['approval']
}

export interface ThreadToolPolicyOwner {
  readonly grant: (
    target: TurnScopeBinding,
    options: ThreadToolGrantOptions,
  ) => {
    readonly policyRevision: string
    readonly revoke: () => void
  }
  readonly readOwnerPolicy: ReadCurrentToolPolicyDependencies['readOwnerPolicy']
}

type Grant = Omit<ResourceOwnerToolPolicy, 'binding'> & {
  readonly scopeId: ThreadToolGrantOptions['scopeId']
}

/** 资源 owner 按单次登记持有当前授权，释放登记后新执行无法继承原授权。 */
export function createThreadToolPolicyOwner(
  dependencies: Pick<ReadCurrentToolPolicyDependencies, 'hostEpoch' | 'now'> & {
    readonly scopes: Pick<ScopeRegistry, 'resolve'>
  },
): ThreadToolPolicyOwner {
  const { hostEpoch, scopes } = dependencies
  if (typeof hostEpoch !== 'string' || !hostEpoch)
    throw new Error('缺少 Thread 授权 Host')
  const resolve = scopes.resolve.bind(scopes)
  const now = dependencies.now.bind(dependencies)
  const grants = new WeakMap<TurnScopeBinding, Grant>()

  return Object.freeze<ThreadToolPolicyOwner>({
    grant(target, options) {
      JsonValueSchema.parse(options)
      const { scopeId, expiresAt } = options
      const at = policyTimestamp(now())
      if (typeof scopeId !== 'string' || !scopeId)
        throw new Error('缺少 Thread 授权范围')
      if (expiresAt !== null && policyTimestamp(expiresAt) <= at)
        throw new Error('Thread 授予已过期')
      const approval = captureToolPolicyApproval(
        options.approval,
        expiresAt ?? Infinity,
      )
      if (approval && approval.expiresAt <= at)
        throw new Error('Thread 审批规则已过期')
      const live = resolve(target)
      if (!live || live.hostEpoch !== hostEpoch)
        throw new Error('缺少活跃 Thread 作用域')
      if (grants.has(live)) throw new Error('Thread 作用域已有授予')

      const policyRevision = crypto.randomUUID()
      const grant: Grant = Object.freeze({
        scopeId,
        policyRevision,
        active: true,
        expiresAt,
        limits: Object.freeze({
          readOnly: true,
          effects: Object.freeze(['read'] as const),
          capabilities: Object.freeze([THREAD_READ_CAPABILITY]),
        }),
        resourceGrants: Object.freeze([
          Object.freeze({
            resourceScopeId: live.resourceScopeId,
            resource: Object.freeze({
              namespace: THREAD_RESOURCE_NAMESPACE,
              resourceId: live.execution.threadId,
            }),
            active: true,
            expiresAt,
          }),
        ]),
        approval,
      })
      grants.set(live, grant)
      return Object.freeze({
        policyRevision,
        // 复用精确登记撤销的语义，旧句柄不能移除后一次授予。
        revoke() {
          if (grants.get(live) === grant) grants.delete(live)
        },
      })
    },

    async readOwnerPolicy(live, input) {
      const request = captureHostPolicyRequest(input, hostEpoch)
      if (!request) return null
      const { binding, intent, signal } = request
      const { origin } = binding
      if (origin.source === 'external-mcp' || origin.lineage.type !== 'root')
        return null
      const at = policyTimestamp(now())
      const current = resolve({
        hostEpoch,
        principal: binding.principal,
        execution: origin.turn,
        resourceScopeId: binding.resourceScopeId,
      })
      if (current !== live) return null
      const grant = grants.get(live)
      if (
        !grant ||
        binding.scopeId !== grant.scopeId ||
        at >= intent.deadlineAt ||
        (grant.expiresAt !== null && at >= grant.expiresAt) ||
        (grant.approval !== null && at >= grant.approval.expiresAt) ||
        intent.effects.some((effect) => effect !== 'read') ||
        intent.resources.length === 0 ||
        intent.resources.some(
          (resource) =>
            resource.namespace !== THREAD_RESOURCE_NAMESPACE ||
            resource.resourceId !== current.execution.threadId,
        )
      )
        return null
      AbortSignal.prototype.throwIfAborted.call(signal)
      return {
        binding,
        policyRevision: grant.policyRevision,
        active: grant.active,
        expiresAt: grant.expiresAt,
        limits: grant.limits,
        resourceGrants: grant.resourceGrants,
        approval: grant.approval,
      }
    },
  })
}
