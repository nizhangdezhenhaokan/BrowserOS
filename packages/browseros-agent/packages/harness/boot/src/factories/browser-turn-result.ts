import { isDeepStrictEqual } from 'node:util'
import {
  authorizeBrowserTurnResultRead,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeReadOptions } from '@browseros/harness-core-api/runtime-facade'
import { matchesApprovalTarget } from '@browseros/harness-protocol/app/approval'
import {
  BROWSER_TURN_SUMMARY_MAX_BYTES,
  type BrowserTurnResultReadResult,
} from '@browseros/harness-protocol/app/browser-turn'
import type { TurnReadParams } from '@browseros/harness-protocol/app/turn'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { bindAuthorizedThreadRead, staleThread } from './authorized-thread-read'
import type { bindBrowser } from './browser'
import {
  originalBrowserIntent,
  readOriginalBrowserTurn,
} from './browser-turn-approval'
import type { bindDelegateAgent } from './delegate-agent'

type Browser = ReturnType<typeof bindBrowser>
type Delegate = ReturnType<typeof bindDelegateAgent>
type Original = NonNullable<Awaited<ReturnType<typeof readOriginalBrowserTurn>>>
const encoder = new TextEncoder()
const empty = { ok: true as const, value: { summary: null } }

/** 核对原批准、父子结算和实际完成的单次 AX 调用，仅返回父流边界。 */
async function completedBrowserEvidence(
  view: PersistenceReadView,
  { snapshot, admission }: Original,
  browser: Browser,
  delegate: Delegate,
) {
  const { threadId, turnId, acceptedSeq } = snapshot.turn
  const edges = await view.delegations?.children(threadId, turnId)
  const edge = edges?.[0]
  if (
    edges?.length !== 1 ||
    !edge ||
    edge.reference.targetAgentId !== 'browser' ||
    !isDeepStrictEqual(edge.parent, admission.context.execution)
  )
    return

  const { parentInvocationId, parentItemId, child, reference } = edge
  const approval = await view.toolApprovals.read(parentInvocationId)
  const parent = await view.toolInvocations.read(parentInvocationId)
  if (
    !approval?.consumption ||
    approval.decision?.decision !== 'approve_once' ||
    !matchesApprovalTarget(approval.request, approval.decision) ||
    approval.request.threadId !== threadId ||
    approval.request.turnId !== turnId ||
    approval.requestedSeq <= acceptedSeq ||
    approval.decision.decidedSeq <= approval.requestedSeq ||
    parent?.status !== 'succeeded' ||
    !isDeepStrictEqual(parent.authorization.approval, approval.consumption) ||
    !isDeepStrictEqual(approval.consumption.decision, approval.decision) ||
    !isDeepStrictEqual(parent.output.delegation, reference)
  )
    return
  const intent = originalBrowserIntent(parent, approval, admission, delegate)
  if (!intent) return

  const settled = await view.delegations?.settlement?.(edge)
  const toolItem = await view.items.read(threadId, parentItemId)
  if (
    settled?.payload.status !== 'completed' ||
    settled.seq <= approval.decision.decidedSeq ||
    settled.seq > snapshot.throughSeq ||
    toolItem?.turnId !== turnId ||
    toolItem.payload.type !== 'tool_call' ||
    toolItem.payload.status !== 'succeeded' ||
    toolItem.payload.invocationId !== parentInvocationId ||
    toolItem.lastSeq > snapshot.throughSeq
  )
    return

  const calls = await view.toolInvocations.readTask?.(
    child.threadId,
    child.turnId,
  )
  const captured = calls?.[0]
  if (calls?.length !== 1 || !captured?.claimed) return
  const { snapshot: ax } = captured
  if (
    ax.status !== 'succeeded' ||
    ax.origin.source !== 'model' ||
    ax.origin.lineage.type !== 'delegation' ||
    ax.origin.lineage.delegationId !== reference.delegationId ||
    ax.origin.lineage.parentInvocationId !== parentInvocationId ||
    !isDeepStrictEqual(ax.origin.turn, child) ||
    !browser.matches(ax.tool) ||
    ax.intent.context.hostEpoch !== admission.context.hostEpoch ||
    !isDeepStrictEqual(
      ax.intent.context.principal,
      admission.context.principal,
    ) ||
    !isDeepStrictEqual(ax.intent.resources, intent.resources)
  )
    return
  return Math.max(settled.seq, toolItem.lastSeq)
}

/** 只交付原根 Turn 已提交的公开正文，读取独立于原 Tab 的活租约。 */
export function bindBrowserTurnResultRead(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  browser: Browser | undefined,
  delegate: Delegate | undefined,
) {
  if (!browser || !delegate) return null
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeBrowserTurnResultRead,
  )
  return async (
    caller: Extract<CallerContext, { type: 'internal' }>,
    params: TurnReadParams,
    options?: RuntimeReadOptions,
  ) => {
    const result = await read<BrowserTurnResultReadResult>(
      caller,
      params,
      options,
      async (view, thread) => {
        const original = await readOriginalBrowserTurn(
          view,
          thread,
          caller,
          params,
        )
        if (!original) return staleThread()
        if (original.snapshot.turn.status !== 'completed') return empty
        const lastAssistant = view.items.lastCompletedAssistant
        if (
          !lastAssistant ||
          !view.delegations?.settlement ||
          !view.toolInvocations.readTask
        )
          return {
            ok: false,
            error: {
              message: '存储不支持读取原网页摘要',
              data: {
                code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
                retryable: false,
              },
            },
          }
        const afterSeq = await completedBrowserEvidence(
          view,
          original,
          browser,
          delegate,
        )
        if (afterSeq === undefined) return empty
        const { snapshot } = original
        const { threadId, turnId, acceptedSeq } = snapshot.turn
        const message = await lastAssistant(threadId, turnId)
        if (
          !message ||
          message.itemSeq <= afterSeq ||
          message.itemSeq > snapshot.throughSeq ||
          !message.text.trim() ||
          encoder.encode(message.text).length > BROWSER_TURN_SUMMARY_MAX_BYTES
        )
          return empty
        const item = await view.items.read(threadId, message.itemId)
        if (item?.turnId !== turnId || item.createdSeq <= afterSeq) return empty
        return {
          ok: true,
          value: {
            summary: {
              threadId,
              turnId,
              acceptedSeq,
              ...message,
              throughSeq: snapshot.throughSeq,
            },
          },
        }
      },
    )
    return result.ok ? { ok: true as const, value: result.value.data } : result
  }
}
