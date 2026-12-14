import {
  authorizeBrowserTurnApprovalReceiptRead,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeReadOptions } from '@browseros/harness-core-api/runtime-facade'
import {
  type ApprovalTarget,
  matchesApprovalTarget,
} from '@browseros/harness-protocol/app/approval'
import type { BrowserTurnApprovalReceiptReadResult } from '@browseros/harness-protocol/app/browser-turn'
import { bindAuthorizedThreadRead, staleThread } from './authorized-thread-read'
import {
  originalBrowserIntent,
  readOriginalBrowserTurn,
} from './browser-turn-approval'
import type { bindDelegateAgent } from './delegate-agent'

/** 原授予只约束执行。回执核对在原主体的读视图中读取已提交决定。 */
export function bindBrowserTurnApprovalReceiptRead(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  delegate: ReturnType<typeof bindDelegateAgent> | undefined,
) {
  if (!delegate) return null
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeBrowserTurnApprovalReceiptRead,
  )
  return async (
    caller: Extract<CallerContext, { type: 'internal' }>,
    params: Readonly<ApprovalTarget>,
    options?: RuntimeReadOptions,
  ) => {
    const result = await read<BrowserTurnApprovalReceiptReadResult>(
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
        const { snapshot, admission } = original
        const approval = await view.toolApprovals.read(params.invocationId)
        if (
          !approval ||
          !matchesApprovalTarget(approval.request, params) ||
          approval.requestedSeq <= snapshot.turn.acceptedSeq ||
          approval.requestedSeq > snapshot.throughSeq
        )
          return staleThread()
        const invocation = await view.toolInvocations.read(params.invocationId)
        if (!originalBrowserIntent(invocation, approval, admission, delegate))
          return staleThread()
        const { decision } = approval
        if (
          decision &&
          (!matchesApprovalTarget(decision, params) ||
            decision.decidedSeq <= approval.requestedSeq ||
            decision.decidedSeq > snapshot.throughSeq)
        )
          return staleThread()
        return { ok: true, value: { receipt: decision } }
      },
    )
    return result.ok ? { ok: true as const, value: result.value.data } : result
  }
}
