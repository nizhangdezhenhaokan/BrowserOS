import { isDeepStrictEqual } from 'node:util'
import { captureToolInvocationSnapshot } from '@browseros/harness-core/tools/tool-executor'
import type {
  PersistedToolApproval,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type { ToolInvocationSnapshot } from '@browseros/harness-core-api/ports/tool-executor'
import { matchesApprovalTarget } from '@browseros/harness-protocol/app/approval'
import type { TurnSnapshot } from '@browseros/harness-protocol/app/turn'

type Call = Awaited<
  ReturnType<NonNullable<PersistenceReadView['toolInvocations']['readTask']>>
>[number]

/** 复用 Core 对来源、intent、派发授权、结果结构和原输出额度的完整校验。 */
export function verifiedInvocation({
  snapshot,
  claimed,
  claimedRevision,
}: Call) {
  try {
    const checked = captureToolInvocationSnapshot(snapshot)
    if (claimed !== !!claimedRevision || (claimed && !checked.authorization))
      return
    if (
      claimed &&
      checked.status === 'authorized' &&
      claimedRevision !== checked.revision
    )
      return
    if (
      !claimed &&
      (checked.status === 'dispatched' ||
        ('dispatch' in checked && checked.dispatch !== 'not-dispatched'))
    )
      return
    return checked
  } catch {
    // 校验异常可能包含私有工具参数，不向应用协议转发。
    return undefined
  }
}

/** 工具私账和同一执行的公开投影必须对应同一个调用及状态。 */
export async function readToolCard(
  view: PersistenceReadView,
  turn: TurnSnapshot,
  invocation: ToolInvocationSnapshot,
) {
  const { threadId, turnId, acceptedSeq } = turn.turn
  const { origin, invocationId, intent, tool, status } = invocation
  if (origin.source === 'external-mcp' || !intent) return
  const card = await view.items.read(threadId, origin.itemId)
  if (
    card?.threadId !== threadId ||
    card.profileId !== intent.context.principal.profileId ||
    card.turnId !== turnId ||
    card.itemId !== origin.itemId ||
    card.createdSeq <= acceptedSeq ||
    card.lastSeq > turn.throughSeq ||
    card.payload.type !== 'tool_call' ||
    card.payload.invocationId !== invocationId ||
    card.payload.status !== status ||
    card.payload.toolName !== tool.toolName ||
    card.payload.argumentsDigest !== intent.argumentsDigest
  )
    return
  return {
    itemId: card.itemId,
    lastSeq: card.lastSeq,
    delegation: card.payload.delegation,
  }
}

export async function matchesApproval(
  view: PersistenceReadView,
  snapshot: TurnSnapshot,
  parent: ToolInvocationSnapshot,
  approval: PersistedToolApproval,
) {
  const { threadId, turnId, acceptedSeq } = snapshot.turn
  const { request, decision, closed, requestedSeq, consumption, itemId } =
    approval
  if (
    request.threadId !== threadId ||
    request.turnId !== turnId ||
    requestedSeq <= acceptedSeq ||
    requestedSeq > snapshot.throughSeq ||
    !isDeepStrictEqual(parent.authorization?.approval ?? null, consumption)
  )
    return false
  if (
    decision &&
    (closed ||
      !matchesApprovalTarget(request, decision) ||
      decision.decidedSeq <= requestedSeq ||
      decision.decidedSeq > snapshot.throughSeq)
  )
    return false
  if (
    parent.authorization &&
    (!consumption ||
      decision?.decision !== 'approve_once' ||
      consumption.intentRevision !== approval.intentRevision ||
      !isDeepStrictEqual(consumption.decision, decision))
  )
    return false
  const card = await view.items.read(threadId, itemId)
  return (
    card?.turnId === turnId &&
    card.threadId === threadId &&
    card.profileId === request.profileId &&
    card.itemId === itemId &&
    card.createdSeq > acceptedSeq &&
    card.createdSeq < requestedSeq &&
    card.lastSeq <= snapshot.throughSeq &&
    card.payload.type === 'approval' &&
    card.payload.status === (decision ? 'decided' : (closed ?? 'pending')) &&
    isDeepStrictEqual(card.payload.request, request) &&
    isDeepStrictEqual(card.payload.resolution, decision)
  )
}
