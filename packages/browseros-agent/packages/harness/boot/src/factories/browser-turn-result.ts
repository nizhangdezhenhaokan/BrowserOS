import {
  authorizeBrowserTurnResultRead,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeReadOptions } from '@browseros/harness-core-api/runtime-facade'
import {
  BROWSER_TURN_SUMMARY_MAX_BYTES,
  type BrowserTurnResultReadResult,
} from '@browseros/harness-protocol/app/browser-turn'
import type { TurnReadParams } from '@browseros/harness-protocol/app/turn'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { bindAuthorizedThreadRead, staleThread } from './authorized-thread-read'
import type { bindBrowser } from './browser'
import { frozenRead } from './browser-read'
import { readOriginalBrowserTurn } from './browser-turn-approval'
import { readBrowserEvidence } from './browser-turn-evidence'
import type { bindDelegateAgent } from './delegate-agent'

type Browser = ReturnType<typeof bindBrowser>
type Delegate = ReturnType<typeof bindDelegateAgent>
const encoder = new TextEncoder()
const empty = { ok: true as const, value: { summary: null } }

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
        if (
          frozenRead(original.admission.configuration) ||
          original.snapshot.turn.status !== 'completed'
        )
          return empty
        const lastAssistant = view.items.lastCompletedAssistant
        if (!lastAssistant)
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
        const evidence = await readBrowserEvidence(
          view,
          original,
          browser,
          delegate,
        )
        if (!evidence.ok)
          return evidence.error.data.code === HARNESS_ERROR_CODES.STALE_RESOURCE
            ? empty
            : evidence
        const afterSeq = evidence.value.summaryAfterSeq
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
