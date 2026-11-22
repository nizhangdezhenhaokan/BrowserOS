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
    if (origin.source === 'external-mcp' || origin.lineage.type !== 'root')
      return false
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

    // 等待事务读操作期间，取消或同名重登记可以撤销原执行资格。
    return (
      (await tx.toolInvocations.withinDispatchBudget(snapshot)) &&
      resolve(target) === live
    )
  }
}
