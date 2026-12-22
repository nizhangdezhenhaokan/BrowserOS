import {
  authorizeBrowserTurnOutlineRead,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeReadOptions } from '@browseros/harness-core-api/runtime-facade'
import {
  type BrowserTurnInterruptParams,
  type BrowserTurnOutline,
  BrowserTurnOutlineSchema,
} from '@browseros/harness-protocol/app/browser-turn'
import { bindAuthorizedThreadRead, staleThread } from './authorized-thread-read'
import type { bindBrowser } from './browser'
import { frozenRead } from './browser-read'
import { readOriginalBrowserTurn } from './browser-turn-approval'
import { readBrowserEvidence } from './browser-turn-evidence'
import type { bindDelegateAgent } from './delegate-agent'

/** 独立读取原工具候选，不访问当前网页、原始 AX 或最终模型答复。 */
export function bindBrowserOutlineRead(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  browser: ReturnType<typeof bindBrowser> | undefined,
  delegate: ReturnType<typeof bindDelegateAgent> | undefined,
) {
  if (!browser?.reads || !delegate) return null
  const { readable } = browser.reads
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeBrowserTurnOutlineRead,
  )
  return async (
    caller: Extract<CallerContext, { type: 'internal' }>,
    params: BrowserTurnInterruptParams,
    options?: RuntimeReadOptions,
  ) => {
    const canDeliver = () =>
      !options?.signal?.aborted && readable(caller.principal)
    if (!canDeliver()) return staleThread()
    const reply = await read<{ outline: BrowserTurnOutline | null }>(
      caller,
      params,
      options,
      async (view, thread) => {
        const original = await readOriginalBrowserTurn(
          view,
          thread,
          caller,
          params,
          true,
        )
        if (
          !original ||
          !frozenRead(original.admission.configuration) ||
          params.acceptedSeq !== original.snapshot.turn.acceptedSeq ||
          !canDeliver()
        )
          return staleThread()
        const evidence = await readBrowserEvidence(
          view,
          original,
          browser,
          delegate,
        )
        if (!evidence.ok) return evidence
        const { extraction } = evidence.value
        const outline =
          extraction && original.snapshot.turn.status === 'completed'
            ? BrowserTurnOutlineSchema.parse({
                ...params,
                purpose: 'page_outline',
                schemaVersion: 1,
                throughSeq: original.snapshot.throughSeq,
                ...extraction,
              })
            : null
        return { ok: true, value: { outline } }
      },
    )
    if (!reply.ok) return reply
    return canDeliver()
      ? { ok: true as const, value: { data: reply.value.data, canDeliver } }
      : staleThread()
  }
}
