import { isDeepStrictEqual } from 'node:util'
import type { ToolExecutionLedgerDependencies } from '@browseros/harness-core/persistence/tool-execution-ledger'
import type { ScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'

/** 核销时借用原写事务，Turn 归属和预算来自已提交的接纳记录。 */
export function createVerifyDispatchClaim(
  scopes: Pick<ScopeRegistry, 'resolve'>,
): ToolExecutionLedgerDependencies['verifyDispatchClaim'] {
  const resolve = scopes.resolve.bind(scopes)
  return async (tx, snapshot) => {
    const { intent, origin } = snapshot
    if (origin.source === 'external-mcp') return false
    const {
      hostEpoch,
      principal,
      resources,
      authorization,
      budget,
      deadlineAt,
    } = intent.context
    const { threadId, turnId } = origin.turn
    const target = {
      hostEpoch,
      principal,
      resourceScopeId: resources.scopeId,
      execution: origin.turn,
    }
    const live = resolve(target)
    if (!live) return false

    const active = await tx.turns.read(threadId, turnId)
    if (active?.turn.status !== 'running') return false
    const admission = await tx.admissions.find(
      threadId,
      active.turn.clientRequestId,
    )
    // 校验接纳阶段的授权关联。最终派发策略版本仍由现有策略服务判定。
    if (
      !admission ||
      admission.receipt.turnId !== turnId ||
      admission.receipt.acceptedSeq !== active.turn.acceptedSeq ||
      admission.context.hostEpoch !== hostEpoch ||
      admission.context.deadlineAt !== deadlineAt ||
      !isDeepStrictEqual(admission.context.execution, live.execution) ||
      !isDeepStrictEqual(admission.context.principal, live.principal) ||
      !isDeepStrictEqual(admission.context.lineage, origin.lineage) ||
      !isDeepStrictEqual(admission.context.authorization, authorization) ||
      !isDeepStrictEqual(admission.context.budget, budget)
    )
      return false

    const { lineage } = origin
    let parentStillLive: (() => boolean) | undefined
    if (lineage.type === 'delegation') {
      // 子工具占用也经过原父执行的持久槽位和实际作用域。
      const edge = await tx.delegations?.find(
        lineage.parentThreadId,
        lineage.parentInvocationId,
      )
      const parent = await tx.turns.read(
        lineage.parentThreadId,
        lineage.parentTurnId,
      )
      const original = await tx.toolInvocations.read(lineage.parentInvocationId)
      if (
        !edge ||
        !isDeepStrictEqual(edge.child, origin.turn) ||
        parent?.turn.status !== 'running' ||
        original?.origin.source !== 'model' ||
        !original.intent ||
        !isDeepStrictEqual(original.origin.turn, edge.parent)
      )
        return false
      const parentTarget = {
        hostEpoch,
        principal,
        execution: edge.parent,
        resourceScopeId: original.intent.context.resources.scopeId,
      }
      const parentOwner = resolve(parentTarget)
      if (!parentOwner) return false
      parentStillLive = () => resolve(parentTarget) === parentOwner
    }

    // 等待事务读操作期间，取消或同名重登记可以撤销原执行资格。
    return (
      (await tx.toolInvocations.withinDispatchBudget(snapshot)) &&
      resolve(target) === live &&
      (parentStillLive?.() ?? true)
    )
  }
}
