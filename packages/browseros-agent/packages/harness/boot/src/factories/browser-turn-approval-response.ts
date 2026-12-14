import type { ApprovalTargetGuard } from '@browseros/harness-core/persistence/tool-execution-ledger'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type {
  ApprovalRespondParams,
  ApprovalRespondResult,
} from '@browseros/harness-protocol/app/approval'
import type { bindBrowser } from './browser'
import {
  isPendingAtSnapshot,
  originalBrowserIntent,
  readOriginalBrowserTurn,
} from './browser-turn-approval'
import type { bindDelegateAgent } from './delegate-agent'

type InternalCaller = Extract<CallerContext, { type: 'internal' }>
type RespondApproval = (
  caller: CallerContext,
  params: ApprovalRespondParams,
  guard: ApprovalTargetGuard,
) => Promise<RuntimeResult<ApprovalRespondResult>>

/** 签名入口通过原审批事务记录固定委派的显式决定。 */
export function bindBrowserTurnApprovalResponse(
  respond: RespondApproval | null,
  browser: ReturnType<typeof bindBrowser> | undefined,
  delegate: ReturnType<typeof bindDelegateAgent> | undefined,
) {
  if (!respond || !browser || !delegate) return null
  return async (caller: InternalCaller, params: ApprovalRespondParams) => {
    const { threadId } = params
    return respond(caller, params, async (tx, approval, invocation) => {
      const thread = await tx.threads.read(threadId)
      const original = await readOriginalBrowserTurn(tx, thread, caller, params)
      if (!original) return null
      const { snapshot, admission, active } = original
      const intent = originalBrowserIntent(
        invocation,
        approval,
        admission,
        delegate,
      )
      const { toolName } = delegate.reference
      if (!intent) return null
      // 决定一旦提交，只返回原凭据。新授予与旧授权的撤回都不能改写它。
      if (approval.decision) return () => true
      if (
        !active ||
        invocation?.status !== 'prepared' ||
        !isPendingAtSnapshot(
          approval,
          snapshot,
          caller.principal.profileId,
          toolName,
        )
      )
        return null
      const grant = browser.grantFor(intent)
      return () => grant !== undefined && browser.grantFor(intent) === grant
    })
  }
}
