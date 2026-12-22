import { isDeepStrictEqual } from 'node:util'
import { BROWSER_SNAPSHOT_CAPABILITY } from '@browseros/harness-browser/api'
import type { BrowserService } from '@browseros/harness-browser/service'
import { captureToolPolicyBinding } from '@browseros/harness-core/policy/policy-service'
import type { TurnScopeBinding } from '@browseros/harness-core/scopes/scope-registry'
import { activeToolDispatch } from '@browseros/harness-core/tools/tool-executor'
import type { ToolImplementation } from '@browseros/harness-core/tools/tool-registry'
import type { TurnExecutionLineage } from '@browseros/harness-core-api/execution-context'
import type {
  ToolInvocationIntent,
  ToolRegistrationReference,
} from '@browseros/harness-core-api/ports/tool-executor'
import type { bindBrowserReads } from './browser-read'
import {
  captureHostPolicyRequest,
  type HostToolPolicyScope,
  isLive,
  type ResolveToolPolicyDependencies,
} from './resolve-tool-policy'

type ReadCurrent = ResolveToolPolicyDependencies['readCurrent']
type Request = Parameters<ReadCurrent>[0]
type ParentProof = NonNullable<ReturnType<typeof activeToolDispatch>>
type Delegation = Extract<TurnExecutionLineage, { type: 'delegation' }>

/** 原父工具等待子结算期间保留真实派发证明，Core 另在子启动和占用时核对已提交关联。 */
export function bindBrowserPolicy(
  service: BrowserService,
  base: ReadCurrent,
  now: () => number,
  delegate: ToolRegistrationReference,
  snapshot: ToolRegistrationReference,
  reads: ReturnType<typeof bindBrowserReads>,
) {
  const parents = new Map<
    string,
    {
      readonly proof: ParentProof
      readonly target: TurnScopeBinding
    }
  >()

  function grantFor(intent: ToolInvocationIntent) {
    const [reference] = intent.resources
    if (
      intent.resources.length === 1 &&
      reference &&
      reads.resolve(intent.context.resources.references, reference) !==
        undefined &&
      intent.context.resources.references.some((candidate) =>
        isDeepStrictEqual(candidate, reference),
      )
    )
      return service.resolve(reference, intent.context.principal)
    return undefined
  }

  async function readRoot(request: Request) {
    const { binding, intent, signal } = request
    if (
      binding.origin.source !== 'model' ||
      binding.origin.lineage.type !== 'root'
    )
      return
    const target = {
      hostEpoch: binding.hostEpoch,
      principal: binding.principal,
      execution: binding.origin.turn,
      resourceScopeId: binding.resourceScopeId,
    }
    const live = service.scopes.resolve(target)
    const grant = grantFor(intent)
    if (!live || !grant) return
    const basePolicy = await base(request)
    const [root] = basePolicy?.scopes ?? []
    const at = now()
    if (
      signal.aborted ||
      service.scopes.resolve(target) !== live ||
      grantFor(intent) !== grant ||
      !basePolicy ||
      basePolicy.invocationId !== intent.invocationId ||
      basePolicy.intentRevision !== intent.revision ||
      basePolicy.scopes.length !== 1 ||
      !root ||
      !isLive(root, at) ||
      root.hostEpoch !== service.hostEpoch ||
      root.scopeId !== binding.scopeId ||
      root.resourceScopeId !== binding.resourceScopeId ||
      root.parentScopeId !== null ||
      root.limits.readOnly ||
      !root.limits.effects.includes('write') ||
      !isDeepStrictEqual(root.principal, binding.principal) ||
      !isDeepStrictEqual(root.owner, {
        type: 'turn',
        turn: binding.origin.turn,
        lineage: binding.origin.lineage,
      })
    )
      return
    let expiresAt = Math.min(grant.expiresAt, root.expiresAt ?? Infinity)
    // Host Tab 授予叠加于原策略，原策略显式撤权或更短期限仍然有效。
    for (const original of root.resourceGrants) {
      if (!isDeepStrictEqual(original.resource, grant.reference)) continue
      if (
        original.resourceScopeId !== root.resourceScopeId ||
        !isLive(original, at)
      )
        return
      expiresAt = Math.min(expiresAt, original.expiresAt ?? Infinity)
    }
    const selection = reads.resolve(
      intent.context.resources.references,
      grant.reference,
    )
    if (
      selection === undefined ||
      (selection &&
        (!root.approval || !reads.source?.owns(intent.context.principal)))
    )
      return
    return { root, basePolicy, grant, expiresAt, selection }
  }

  async function readParent(
    context: ToolInvocationIntent['context'],
    lineage: Delegation,
    signal: AbortSignal,
  ) {
    const owner = parents.get(lineage.parentInvocationId)
    const proof = owner?.proof
    const original = proof?.snapshot
    if (
      !proof ||
      !owner ||
      !original ||
      activeToolDispatch(original.intent) !== proof ||
      original.origin.source !== 'model' ||
      original.origin.lineage.type !== 'root' ||
      original.origin.itemId !== lineage.parentItemId ||
      original.origin.turn.threadId !== lineage.parentThreadId ||
      original.origin.turn.turnId !== lineage.parentTurnId ||
      original.intent.context.hostEpoch !== context.hostEpoch ||
      !isDeepStrictEqual(original.intent.context.principal, context.principal)
    )
      return
    const parentSignal = AbortSignal.any([signal, proof.signal])
    if (parentSignal.aborted || now() >= proof.expiresAt) return
    const binding = captureToolPolicyBinding(original.intent)
    const parent = await readRoot({
      binding,
      intent: original.intent,
      phase: 'dispatch',
      signal: parentSignal,
    })
    if (
      !parent ||
      parentSignal.aborted ||
      now() >= proof.expiresAt ||
      parent.basePolicy.policyRevision !==
        original.authorization.policyRevision ||
      parents.get(lineage.parentInvocationId) !== owner ||
      service.scopes.resolve(owner.target) !== owner.target
    )
      return
    const expiresAt = Math.min(proof.expiresAt, parent.expiresAt)
    if (now() >= expiresAt) return
    return { ...parent, target: owner.target, expiresAt, signal: parentSignal }
  }

  const readCurrent: ReadCurrent = async (input) => {
    const reference = input.intent.descriptor.reference
    if (isDeepStrictEqual(reference, delegate)) {
      const request = captureHostPolicyRequest(input, service.hostEpoch)
      const state = request && (await readRoot(request))
      if (!state) return null
      const { grant, root, basePolicy, expiresAt } = state
      return {
        ...basePolicy,
        scopes: [
          {
            ...root,
            ...(state.selection &&
              root.approval && {
                approval: { ...root.approval, ...state.selection.approval },
              }),
            resourceGrants: [
              ...root.resourceGrants.filter(
                ({ resource }) => !isDeepStrictEqual(resource, grant.reference),
              ),
              {
                resourceScopeId: root.resourceScopeId,
                resource: grant.reference,
                active: true,
                expiresAt,
              },
            ],
          },
        ],
      }
    }
    if (
      !isDeepStrictEqual(reference, snapshot) &&
      reference.toolName !== reads.source?.name
    )
      return base(input)
    const request = captureHostPolicyRequest(input, service.hostEpoch)
    if (!request) return null
    const { binding, intent, signal } = request
    const { origin, resourceScopeId, scopeId, principal, hostEpoch } = binding
    if (origin.source !== 'model' || origin.lineage.type !== 'delegation')
      return null
    const target = {
      hostEpoch,
      principal,
      resourceScopeId,
      execution: origin.turn,
    }
    const lease = service.lease(target)
    const parent = await readParent(intent.context, origin.lineage, signal)
    if (
      !lease ||
      !parent ||
      !isDeepStrictEqual(reference, parent.selection?.reference ?? snapshot) ||
      !isDeepStrictEqual(intent.context.resources.references, [
        lease.grant.reference,
      ]) ||
      service.lease(target) !== lease ||
      grantFor(intent) !== lease.grant ||
      parent.grant !== lease.grant
    )
      return null
    // 祖先层代表本次委派授予。原工具审批已消费，仅授权这个 Tab 的只读能力。
    const ancestorScopeId =
      parent.root.scopeId === scopeId
        ? `browser-parent:${origin.lineage.delegationId}`
        : parent.root.scopeId
    const { grant } = lease
    const { expiresAt } = parent
    function layer(
      scope: string,
    ): Pick<
      HostToolPolicyScope,
      'active' | 'expiresAt' | 'limits' | 'resourceGrants' | 'approval'
    > {
      return {
        active: true,
        expiresAt,
        limits: {
          readOnly: true,
          effects: ['read'],
          capabilities: [BROWSER_SNAPSHOT_CAPABILITY],
        },
        resourceGrants: [
          {
            resourceScopeId: scope,
            resource: grant.reference,
            active: true,
            expiresAt: grant.expiresAt,
          },
        ],
        approval: null,
      }
    }
    return {
      invocationId: binding.invocationId,
      intentRevision: binding.intentRevision,
      policyRevision: parent.basePolicy.policyRevision,
      scopes: [
        {
          ...layer(resourceScopeId),
          hostEpoch,
          principal,
          resourceScopeId,
          scopeId,
          owner: { type: 'turn', turn: origin.turn, lineage: origin.lineage },
          parentScopeId: ancestorScopeId,
        },
        {
          ...parent.root,
          ...layer(parent.root.resourceScopeId),
          scopeId: ancestorScopeId,
        },
      ],
    }
  }

  function track(
    execute: ToolImplementation['execute'],
  ): ToolImplementation['execute'] {
    return async (intent, signal) => {
      const proof = activeToolDispatch(intent)
      if (!proof || intent.origin.source !== 'model')
        return execute(intent, signal)
      const target = service.scopes.resolve({
        hostEpoch: intent.context.hostEpoch,
        principal: intent.context.principal,
        resourceScopeId: intent.context.resources.scopeId,
        execution: intent.origin.turn,
      })
      if (!target) return execute(intent, signal)
      if (parents.has(intent.invocationId))
        throw new Error('Browser 父调用已登记')
      parents.set(intent.invocationId, { proof, target })
      try {
        return await execute(intent, signal)
      } finally {
        parents.delete(intent.invocationId)
      }
    }
  }
  function parentResources(invocationId: string) {
    const proof = parents.get(invocationId)?.proof
    if (
      !proof ||
      proof.signal.aborted ||
      activeToolDispatch(proof.snapshot.intent) !== proof
    )
      return
    return proof.snapshot.intent.context.resources.references
  }
  return { track, readCurrent, readParent, grantFor, parentResources }
}
