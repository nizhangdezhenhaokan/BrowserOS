import {
  authorizeBrowserTurnDelegationRead,
  authorizeBrowserTurnDelegationWatch,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type {
  BrowserTurnDelegationReadParams,
  BrowserTurnDelegationReadResult,
  BrowserTurnDelegationWatchParams,
  BrowserTurnDelegationWatchResult,
} from '@browseros/harness-protocol/app/browser-turn'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { bindAuthorizedThreadRead, staleThread } from './authorized-thread-read'
import type { bindBrowser } from './browser'
import { frozenRead } from './browser-read'
import { readOriginalBrowserTurn } from './browser-turn-approval'
import {
  type DelegationView,
  observeDelegation,
} from './browser-turn-delegation-watch'
import { readBrowserEvidence } from './browser-turn-evidence'
import type { bindDelegateAgent } from './delegate-agent'

type Caller = Extract<CallerContext, { type: 'internal' }>

/** 查询与观察分别授权，共用原根、原审批、父子关系和 AX 的同一次快照核对。 */
export function bindBrowserTurnDelegation(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read' | 'watchThreadCommits'>,
  browser: ReturnType<typeof bindBrowser> | undefined,
  delegate: ReturnType<typeof bindDelegateAgent> | undefined,
) {
  if (!browser || !delegate)
    return { readBrowserTurnDelegation: null, watchBrowserTurnDelegation: null }
  const query = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeBrowserTurnDelegationRead,
  )
  const observe = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeBrowserTurnDelegationWatch,
  )
  const inspect = (
    read: typeof query,
    caller: Caller,
    params: Readonly<BrowserTurnDelegationReadParams>,
    options?: RuntimeReadOptions,
  ) =>
    read<DelegationView>(caller, params, options, async (view, thread) => {
      const original = await readOriginalBrowserTurn(
        view,
        thread,
        caller,
        params,
        !!browser.reads?.readable(caller.principal),
      )
      if (
        !original ||
        original.snapshot.turn.acceptedSeq !== params.acceptedSeq
      )
        return staleThread()
      const evidence = await readBrowserEvidence(
        view,
        original,
        browser,
        delegate,
      )
      if (!evidence.ok) return evidence
      const { turn, throughSeq } = original.snapshot
      return {
        ok: true,
        value: {
          ended: isTerminalTurnStatus(turn.status),
          childThreadId: evidence.value.childThreadId,
          projection: {
            threadId: turn.threadId,
            turnId: turn.turnId,
            acceptedSeq: turn.acceptedSeq,
            throughSeq,
            delegation: evidence.value.delegation,
            ...(frozenRead(original.admission.configuration) && {
              purpose: 'page_outline' as const,
            }),
          },
        },
      }
    })

  /** 原子工具结算后无需再追踪执行水位，只在展示期间精确持有结果授权的撤回提示。 */
  async function watchResult(
    caller: Caller,
    params: BrowserTurnDelegationReadParams,
    changed: (hint: BrowserTurnDelegationWatchResult) => void,
    options: RuntimeReadOptions,
  ) {
    const reads = browser?.reads
    if (!reads?.observable(caller.principal)) return staleThread()
    const result = await inspect(observe, caller, params, options)
    if (!result.ok) return result
    if (
      !result.value.data.ended ||
      !result.value.data.projection.purpose ||
      !reads.observable(caller.principal) ||
      options.signal?.aborted
    )
      return staleThread()
    const close = reads.subscribe(() => {
      if (!reads.observable(caller.principal)) changed({ status: 'ended' })
    })
    return {
      ok: true as const,
      value: {
        async close() {
          close()
        },
      },
    }
  }
  const watch = persistence.watchThreadCommits
  return {
    async readBrowserTurnDelegation(
      caller: Caller,
      params: Readonly<BrowserTurnDelegationReadParams>,
      options?: RuntimeReadOptions,
    ): Promise<RuntimeResult<BrowserTurnDelegationReadResult>> {
      const result = await inspect(query, caller, params, options)
      return result.ok
        ? { ok: true, value: result.value.data.projection }
        : result
    },
    watchBrowserTurnDelegation: watch
      ? (
          caller: Caller,
          params: Readonly<BrowserTurnDelegationWatchParams>,
          changed: (hint: BrowserTurnDelegationWatchResult) => void,
          fail: () => void,
          options: RuntimeReadOptions,
        ) => {
          const { threadId, turnId, acceptedSeq } = params
          const target = Object.freeze({ threadId, turnId, acceptedSeq })
          if (params.observeResult)
            return watchResult(caller, target, changed, options)
          return observeDelegation(
            watch,
            (readOptions) => inspect(observe, caller, target, readOptions),
            changed,
            fail,
            options,
          )
        }
      : null,
  }
}
