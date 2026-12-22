import type { AgentExecutionParams } from '@browseros/harness-protocol/app/agent-execution'
import {
  type ApprovalDecision,
  ApprovalRespondParamsSchema,
  type ApprovalTarget,
  type PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import {
  BROWSER_TURN_DELEGATION_CHANGED,
  type BrowserTurnAdmissionParams,
  type BrowserTurnDelegationWatchResult,
  type BrowserTurnInterruptParams,
  BrowserTurnResultReadResultSchema,
  type BrowserTurnStartParams,
  BrowserTurnStartParamsSchema,
} from '@browseros/harness-protocol/app/browser-turn'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import type { TurnReadParams } from '@browseros/harness-protocol/app/turn'
import { NativeBrowserGrantReceiptSchema } from '@browseros/harness-protocol/native/browser-gateway'
import { readAgentExecution } from './harness-agent-execution'
import type { BrowserTurnTarget } from './harness-browser-receipt'
import { createBrowserOSHarnessClient } from './harness-connection'
import {
  type HarnessReceiptBinding,
  matchesHarnessReceiptBinding,
} from './harness-session-receipt'
import { withShortHarnessConnection } from './harness-short-connection'

const BrowserSnapshotGrantSchema = NativeBrowserGrantReceiptSchema.omit({
  hostEpoch: true,
})

/** 在显式选中 Tab 的用户手势中同步调用 Chromium。 */
export function grantHarnessBrowserSnapshot(
  tabId: number,
  signal?: AbortSignal,
) {
  return new Promise<ReturnType<typeof BrowserSnapshotGrantSchema.parse>>(
    (resolve, reject) => {
      const api = globalThis.chrome?.browserOS
      if (typeof api?.grantHarnessBrowserSnapshot !== 'function') {
        reject(new Error('Chromium Browser 快照授予不可用'))
        return
      }
      // 视图退出只停止本次等待。原生仍持有授予，迟到回调不能创建连接。
      signal?.throwIfAborted()
      const abort = () => reject(signal?.reason)
      signal?.addEventListener('abort', abort, { once: true })
      try {
        api.grantHarnessBrowserSnapshot(tabId, (value) => {
          signal?.removeEventListener('abort', abort)
          const runtime = (
            chrome as typeof chrome & { runtime?: { lastError?: unknown } }
          ).runtime
          const grant = BrowserSnapshotGrantSchema.safeParse(value)
          if (runtime?.lastError || !grant.success)
            reject(new Error('无法取得原 Tab 快照授予'))
          else resolve(grant.data)
        })
      } catch (error) {
        signal?.removeEventListener('abort', abort)
        reject(error)
      }
    },
  )
}

/** 请求键与原文一起冻结，由调用方保留至接纳确认。 */
export function prepareHarnessBrowserTurn(
  params: Omit<BrowserTurnStartParams, 'clientRequestId'>,
) {
  const original = BrowserTurnStartParamsSchema.parse({
    ...params,
    clientRequestId: crypto.randomUUID(),
  })
  return Object.freeze({
    ...original,
    ...(original.extraction && {
      extraction: Object.freeze(original.extraction),
    }),
    input: Object.freeze(original.input.map((item) => Object.freeze(item))),
  })
}

/** 从已显示的审批冻结原目标与用户选定的决定。 */
export function prepareHarnessBrowserApproval(
  { approvalId, threadId, turnId, invocationId }: PendingApproval,
  decision: ApprovalDecision,
) {
  return Object.freeze(
    ApprovalRespondParamsSchema.parse({
      approvalId,
      threadId,
      turnId,
      invocationId,
      decision,
    }),
  )
}

/** 只借用当前代的请求能力。不给调用方创建、重连或关闭观察连接的权限。 */
export function browserRootControl(
  client: Pick<ReturnType<typeof createBrowserOSHarnessClient>, 'request'>,
) {
  return {
    async readExecution(target: AgentExecutionParams, signal: AbortSignal) {
      const { execution } = await readAgentExecution(client, target, signal)
      if (
        execution.agentDefinitionId !== 'orchestrator' ||
        execution.driver !== 'native-loop'
      )
        throw new Error('原执行与网页摘要不匹配')
      return execution
    },
    readApproval(params: TurnReadParams, signal = AbortSignal.timeout(10_000)) {
      return client.request('browser/turn/approval/read', params, { signal })
    },
    respondApproval(
      request: ReturnType<typeof prepareHarnessBrowserApproval>,
      signal = AbortSignal.timeout(10_000),
    ) {
      return client.request('approval/respond', request, { signal })
    },
    /** 从原答复中挑选四个身份字段，查询参数不携带决定。 */
    readApprovalReceipt(
      { approvalId, threadId, turnId, invocationId }: ApprovalTarget,
      signal = AbortSignal.timeout(10_000),
    ) {
      return client.request(
        'browser/turn/approval/receipt/read',
        { approvalId, threadId, turnId, invocationId },
        { signal },
      )
    },
    /** 正文读取只携带已接纳的原根 Turn 身份。 */
    readResult(params: TurnReadParams, signal = AbortSignal.timeout(10_000)) {
      return client.request('browser/turn/result/read', params, { signal })
    },
    readDelegation(
      { threadId, turnId, acceptedSeq }: BrowserTurnInterruptParams,
      signal: AbortSignal,
    ) {
      return client.request(
        'browser/turn/delegation/read',
        { threadId, turnId, acceptedSeq },
        { signal },
      )
    },
    interrupt(
      { threadId, turnId, acceptedSeq }: BrowserTurnInterruptParams,
      signal: AbortSignal,
    ) {
      return client.request(
        'browser/turn/interrupt',
        { threadId, turnId, acceptedSeq },
        { signal },
      )
    },
  }
}

export function browserSubmitActions(
  client: Pick<ReturnType<typeof createBrowserOSHarnessClient>, 'request'>,
) {
  return {
    createThread(signal = AbortSignal.timeout(10_000)) {
      return client.request('browser/turn/thread/create', undefined, { signal })
    },
    start(
      request: ReturnType<typeof prepareHarnessBrowserTurn>,
      signal = AbortSignal.timeout(10_000),
    ) {
      return client.request(
        'browser/turn/start',
        BrowserTurnStartParamsSchema.parse(request),
        { signal },
      )
    },
  }
}

/** 连接只承载本代请求和只读提示，已进入 Host 的接纳由原 owner 结算。 */
export function createHarnessBrowserTurnClient(
  onDelegationChanged?: (hint: BrowserTurnDelegationWatchResult) => void,
) {
  const client = createBrowserOSHarnessClient((notification) => {
    if (notification.method === BROWSER_TURN_DELEGATION_CHANGED)
      onDelegationChanged?.(notification.params)
  })
  return {
    connect: client.connect,
    close: client.close,
    get connectionSignal() {
      return client.connectionSignal
    },
    ...browserSubmitActions(client),
    readAdmission(params: BrowserTurnAdmissionParams, signal: AbortSignal) {
      return client.request('browser/turn/admission', params, { signal })
    },
    ...browserRootControl(client),
    watchDelegation(
      { threadId, turnId, acceptedSeq }: BrowserTurnInterruptParams,
      signal: AbortSignal,
    ) {
      return client.request(
        'browser/turn/delegation/watch',
        { threadId, turnId, acceptedSeq },
        { signal },
      )
    },
  }
}

export type BrowserTurnClient = ReturnType<
  typeof createHarnessBrowserTurnClient
>

/** 设置页和侧栏各自独占一次签名查询。取消等待只关闭本次连接。 */
export async function withHarnessBrowserConnection<Result>(
  lifetime: AbortSignal,
  request: (
    client: BrowserTurnClient,
    signal: AbortSignal,
    connection: InitializeResult,
  ) => Promise<Result>,
) {
  return withShortHarnessConnection(
    lifetime,
    createHarnessBrowserTurnClient,
    request,
  )
}

type OriginalRequest<T> = (
  client: BrowserTurnClient,
  signal: AbortSignal,
) => Promise<T>
type Borrow = <T>(
  signal: AbortSignal,
  request: OriginalRequest<T>,
) => Promise<T>
// 只共享同一侧栏实例的原回执对象，不按活动页或最近任务查找连接。
const observing = new WeakMap<HarnessReceiptBinding, Borrow>()

/** 工作区可能占用另一条连接。Shell 共用本代握手，验签通过后才能发请求。 */
export function shareBrowserObservation(
  saved: BrowserTurnTarget,
  client: BrowserTurnClient,
) {
  const ready = client.connect().then(
    (connection) => {
      const connected = client.connectionSignal
      if (!connected || connected.aborted) return undefined
      if (!matchesHarnessReceiptBinding(saved, connection))
        throw new Error('网页摘要任务的来源已变更')
      return { connection, connected }
    },
    () => undefined,
  )
  let borrowers = 0
  let released = false
  const borrow: Borrow = async (lifetime, request) => {
    const waiting = AbortSignal.any([lifetime, AbortSignal.timeout(10_000)])
    waiting.throwIfAborted()
    if (released) throw new Error('网页摘要观察连接已失效')
    borrowers++
    try {
      const opened = await ready
      waiting.throwIfAborted()
      if (!opened || !matchesHarnessReceiptBinding(saved, opened.connection))
        throw new Error('网页摘要观察连接已失效')
      const signal = AbortSignal.any([waiting, opened.connected])
      signal.throwIfAborted()
      const result = await request(client, signal)
      signal.throwIfAborted()
      return result
    } finally {
      if (--borrowers === 0 && released) client.close()
    }
  }
  observing.set(saved, borrow)
  return {
    ready,
    // 收起详情只撤销观察者，不能掐断 Shell 已发起的操作。
    release() {
      if (released) return
      released = true
      if (observing.get(saved) === borrow) observing.delete(saved)
      if (!borrowers) client.close()
    },
  }
}

/** 所有接纳后的读写都先确认原 Host、Profile 和主体。 */
export function withOriginalBrowserConnection<Result>(
  saved: HarnessReceiptBinding,
  lifetime: AbortSignal,
  request: OriginalRequest<Result>,
) {
  const borrow = observing.get(saved)
  if (borrow) return borrow(lifetime, request)
  return withHarnessBrowserConnection(
    lifetime,
    (client, signal, connection) => {
      if (!matchesHarnessReceiptBinding(saved, connection))
        throw new Error('网页摘要任务的来源已变更')
      return request(client, signal)
    },
  )
}

/** 只按原根任务查询。审批与快照的归属一致性由协议 Schema 校验。 */
export async function readHarnessBrowserTurnStatus(
  client: Pick<BrowserTurnClient, 'readApproval'>,
  { profileId, receipt: { threadId, turnId, acceptedSeq } }: BrowserTurnTarget,
  signal: AbortSignal,
) {
  const result = await client.readApproval({ threadId, turnId }, signal)
  const { turn } = result.snapshot
  const { pendingApproval } = result
  if (
    turn.threadId !== threadId ||
    turn.turnId !== turnId ||
    turn.acceptedSeq !== acceptedSeq
  )
    throw new Error('Unexpected Browser Turn snapshot')
  // 该签名入口仅允许根 Turn 运行期间的原生 Browser 委派。
  if (
    pendingApproval &&
    (turn.status !== 'running' ||
      pendingApproval.profileId !== profileId ||
      pendingApproval.toolName !== 'delegate_agent' ||
      pendingApproval.delegationId !== undefined)
  )
    throw new Error('Unexpected Browser approval')
  return result
}

/** Host 判定是否有可交付的根正文。只接受原接纳且不早于已观察快照的结果。 */
export async function readHarnessBrowserTurnSummary(
  client: Pick<BrowserTurnClient, 'readResult'>,
  { threadId, turnId, acceptedSeq }: BrowserTurnInterruptParams,
  minThroughSeq: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const response = await client.readResult({ threadId, turnId }, signal)
  signal.throwIfAborted()
  const parsed = BrowserTurnResultReadResultSchema.safeParse(response)
  if (!parsed.success) throw new Error('Unexpected Browser Turn summary')
  const { summary } = response
  if (
    summary !== null &&
    (summary.threadId !== threadId ||
      summary.turnId !== turnId ||
      summary.acceptedSeq !== acceptedSeq ||
      summary.throughSeq < minThroughSeq)
  )
    throw new Error('Unexpected Browser Turn summary')
  return summary
}
