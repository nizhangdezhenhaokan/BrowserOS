import {
  authorizeBrowserTurnApprovalRead,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeFacade } from '@browseros/harness-core-api/runtime-facade'
import type { BrowserTurnInterruptParams } from '@browseros/harness-protocol/app/browser-turn'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  bindAuthorizedThreadRead,
  confirmThread,
  staleThread,
} from './authorized-thread-read'
import { readOriginalBrowserTurn } from './browser-turn-approval'

/** 沿用签名根状态的读授权与接纳归属，再由 Core 单独授权原 Turn 的取消写入。 */
export function bindBrowserTurnInterrupt(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  interrupt: RuntimeFacade['interruptTurn'],
) {
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeBrowserTurnApprovalRead,
    'control',
  )
  return async (
    caller: Extract<CallerContext, { type: 'internal' }>,
    { threadId, turnId, acceptedSeq }: BrowserTurnInterruptParams,
  ) => {
    const target = { threadId, turnId }
    const verified = await read(
      caller,
      target,
      undefined,
      async (view, thread) => {
        const original = await readOriginalBrowserTurn(
          view,
          thread,
          caller,
          target,
        )
        if (
          !original ||
          original.snapshot.turn.acceptedSeq !== acceptedSeq ||
          (!original.active &&
            !isTerminalTurnStatus(original.snapshot.turn.status))
        )
          return staleThread()
        return confirmThread()
      },
    )
    if (!verified.ok) return verified
    // 原授予失效也能停止已接纳的执行。断连不撤回已交给 Host 的取消请求。
    return interrupt(caller, target)
  }
}
