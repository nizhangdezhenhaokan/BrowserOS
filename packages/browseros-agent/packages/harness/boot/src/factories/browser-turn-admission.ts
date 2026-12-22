import { isDeepStrictEqual } from 'node:util'
import {
  authorizeBrowserTurnAdmission,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import { findRootBrowserTurnAdmission } from '@browseros/harness-core/runtime/turn-admission'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistedTurnAdmission,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type {
  BrowserTurnAdmissionParams,
  BrowserTurnAdmissionResult,
} from '@browseros/harness-protocol/app/browser-turn'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type { TurnSnapshot } from '@browseros/harness-protocol/app/turn'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { bindAuthorizedThreadRead, staleThread } from './authorized-thread-read'
import type { bindBrowser } from './browser'
import { frozenRead } from './browser-read'

type InternalCaller = Extract<CallerContext, { type: 'internal' }>

/** 查空前也须验证签名入口允许访问的根 Thread。 */
export function isBrowserRoot(
  thread: ThreadSnapshot | null,
  caller: InternalCaller,
  threadId: string,
): thread is ThreadSnapshot {
  return (
    thread?.thread.threadId === threadId &&
    thread.thread.profileId === caller.principal.profileId &&
    !thread.thread.archived &&
    thread.thread.origin.type === 'root' &&
    thread.thread.agentDefinitionId === 'orchestrator' &&
    thread.thread.driver === 'native-loop'
  )
}

/** 接纳、审批和结果读取共用同一组归属约束。 */
export function isOriginalAdmission(
  admission: PersistedTurnAdmission | null,
  caller: InternalCaller,
  turn: TurnSnapshot['turn'],
  allowCompletedRead = false,
): admission is PersistedTurnAdmission {
  return (
    !!admission?.browserGrantFingerprint &&
    admission.request.clientRequestId === turn.clientRequestId &&
    admission.receipt.threadId === turn.threadId &&
    admission.receipt.turnId === turn.turnId &&
    admission.receipt.acceptedSeq === turn.acceptedSeq &&
    (admission.context.hostEpoch === caller.hostEpoch ||
      (allowCompletedRead &&
        isTerminalTurnStatus(turn.status) &&
        !!frozenRead(admission.configuration))) &&
    isDeepStrictEqual(admission.context.principal, caller.principal) &&
    admission.context.lineage.type === 'root' &&
    admission.configuration.agent.agentDefinitionId === 'orchestrator' &&
    admission.configuration.driver.kind === 'native-loop'
  )
}

/** 同一读视图核对原请求和接纳投影，完全不解析活 Tab 或进入接纳事务。 */
export function bindBrowserTurnAdmission(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  browser: ReturnType<typeof bindBrowser> | undefined,
) {
  if (!browser) return null
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeBrowserTurnAdmission,
  )
  return async (
    caller: InternalCaller,
    params: BrowserTurnAdmissionParams,
    options?: RuntimeReadOptions,
  ): Promise<RuntimeResult<BrowserTurnAdmissionResult>> => {
    const result = await read<BrowserTurnAdmissionResult>(
      caller,
      params,
      options,
      async (view, thread) => {
        if (!isBrowserRoot(thread, caller, params.threadId))
          return staleThread()
        const match = await findRootBrowserTurnAdmission(view, caller, params)
        if (!match.ok) return match
        if (!match.value) return { ok: true, value: { receipt: null } }
        const { receipt } = match.value
        const snapshot = await view.turns.read(receipt.threadId, receipt.turnId)
        if (
          snapshot?.turn.driver !== 'native-loop' ||
          !isOriginalAdmission(match.value, caller, snapshot.turn)
        )
          return staleThread()
        return { ok: true, value: { receipt } }
      },
    )
    return result.ok ? { ok: true, value: result.value.data } : result
  }
}
