import { JsonRpcResponseError } from '@browseros/harness-client/client'
import {
  isTerminalTurnStatus,
  type TurnInterruptResult,
  type TurnReadParams,
  type TurnReadResult,
} from '@browseros/harness-protocol/app/turn'
import {
  WORKSPACE_READ_GRANT_CHANGED,
  type WorkspaceReadStartParams,
  WorkspaceReadStartParamsSchema,
} from '@browseros/harness-protocol/app/workspace-read'
import { HARNESS_LIFECYCLE_EVENT_TYPES } from '@browseros/harness-protocol/events/lifecycle'
import { NativeWorkspaceGrantReceiptSchema } from '@browseros/harness-protocol/native/workspace-grant'
import { JSON_RPC_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { createBrowserOSHarnessClient } from './harness-connection'
import { isDefinitivelyRejectedInterrupt as isDefinitivelyRejectedWorkspaceInterrupt } from './harness-session-interrupt'
import { unsupportedHarnessCapability } from './harness-subscription'
import { publishHarnessWorkspaceGrantInvalidation } from './harness-workspace-grant-invalidation'
import {
  confirmPendingHarnessWorkspaceAdmission,
  findPendingWorkspaceAdmission,
  type PendingHarnessWorkspaceAdmission,
  rememberPendingHarnessWorkspaceAdmission,
} from './harness-workspace-pending-admission'
import {
  clearPendingHarnessWorkspaceInterrupt,
  isWorkspaceInterruptSettled,
  matchesHarnessWorkspaceInterrupt,
  type PendingHarnessWorkspaceInterrupt,
  readPendingHarnessWorkspaceInterrupts,
  reservePendingHarnessWorkspaceInterrupt,
} from './harness-workspace-pending-interrupt'
import {
  captureHarnessWorkspaceReceiptBinding,
  type HarnessWorkspaceReceiptBinding,
  matchesHarnessWorkspaceReceiptBinding,
  type RecentHarnessWorkspaceReceipt,
  readRecentHarnessWorkspaceReceipt,
} from './harness-workspace-receipt'

export { isDefinitivelyRejectedWorkspaceInterrupt }

const WORKSPACE_RPC_TIMEOUT_MS = 10_000

/** 侧栏操作必须能在会话内恢复，并且不能越过原视图的有效期或快照水位。 */
type WorkspaceInterruptGuard = {
  readonly signal: AbortSignal
  readonly settlement?: AbortSignal
  readonly accepts: (
    snapshot: Pick<TurnReadResult, 'throughSeq'> & {
      status: TurnReadResult['turn']['status']
    },
  ) => boolean
}

export class WorkspaceInterruptRegistrationError extends Error {}

export interface WorkspaceTurnObservation {
  readonly connection: AbortSignal
  readonly afterSeq: number
}

export interface RestoredWorkspaceTurn {
  readonly saved: RecentHarnessWorkspaceReceipt
  readonly status: TurnReadResult['turn']['status']
  readonly throughSeq: number
  readonly observation?: WorkspaceTurnObservation
  readonly cancelCheck?: { readonly attemptId: string; readonly checked: true }
}

/** 短 RPC 超时只释放客户端的等待，不取消已接纳的执行。 */
function workspaceRequestOptions(lifetime?: AbortSignal) {
  const timeout = AbortSignal.timeout(WORKSPACE_RPC_TIMEOUT_MS)
  return { signal: lifetime ? AbortSignal.any([lifetime, timeout]) : timeout }
}

/** Chromium 的 lastError 只在原 API 回调期间可读。 */
function hasRuntimeError() {
  return Boolean(
    (chrome as typeof chrome & { runtime?: { lastError?: unknown } }).runtime
      ?.lastError,
  )
}

export function hasHarnessWorkspacePicker() {
  const api = globalThis.chrome?.browserOS
  return (
    typeof api?.chooseHarnessWorkspace === 'function' &&
    typeof api.getHarnessConnection === 'function'
  )
}

/** 从点击处理器同步调用 Chromium；取消选择保留原授予。 */
export function chooseHarnessWorkspace() {
  return new Promise<string | undefined>((resolve, reject) => {
    if (!hasHarnessWorkspacePicker()) {
      reject(new Error('Chromium 工作区选择器不可用'))
      return
    }
    chrome.browserOS.chooseHarnessWorkspace((receipt) => {
      if (hasRuntimeError()) {
        reject(new Error('无法取得工作区授予'))
      } else if (receipt === undefined) {
        resolve(undefined)
      } else {
        const workspaceId =
          NativeWorkspaceGrantReceiptSchema.shape.workspaceId.safeParse(
            receipt.workspaceId,
          )
        if (workspaceId.success) {
          resolve(workspaceId.data)
          void publishHarnessWorkspaceGrantInvalidation()
        } else reject(new Error('工作区授予无效'))
      }
    })
  })
}

/** 在用户点击的调用栈里提交指定授予，回执未知时交给用户显式重试。 */
export function revokeHarnessWorkspace(workspaceId: string) {
  return new Promise<boolean>((resolve, reject) => {
    const api = globalThis.chrome?.browserOS
    const target =
      NativeWorkspaceGrantReceiptSchema.shape.workspaceId.safeParse(workspaceId)
    if (!target.success || typeof api?.revokeHarnessWorkspace !== 'function') {
      reject(new Error('无法请求撤销工作区授权'))
      return
    }
    api.revokeHarnessWorkspace(target.data, (revoked) => {
      if (hasRuntimeError() || typeof revoked !== 'boolean')
        reject(new Error('撤销工作区授权未确认'))
      else {
        resolve(revoked)
        if (revoked) void publishHarnessWorkspaceGrantInvalidation()
      }
    })
  })
}

/** 每次新任务只生成一次幂等键，重试沿用冻结的原请求。 */
export function prepareHarnessWorkspaceRead(
  input: Omit<WorkspaceReadStartParams, 'clientRequestId'>,
) {
  return Object.freeze(
    WorkspaceReadStartParamsSchema.parse({
      ...input,
      clientRequestId: crypto.randomUUID(),
    }),
  )
}

type WorkspaceClient = ReturnType<typeof createBrowserOSHarnessClient>

/** 会话 Shell 借用已认证连接，复用原审批外的读取和取消登记。借用者不能发起握手或关闭连接。 */
export function borrowWorkspaceTask(
  client: WorkspaceClient,
  guard: WorkspaceInterruptGuard,
) {
  const session = createWorkspaceTaskSession(
    undefined,
    undefined,
    guard,
    client,
  )
  return {
    queryOriginalTask: session.queryOriginalTask,
    checkOriginalInterrupt: session.checkOriginalInterrupt,
    interrupt: session.interrupt,
    readResult: session.readResult,
    release: session.close,
  }
}

export function createHarnessWorkspaceTaskClient(
  onDisconnect?: () => void,
  onGrantChanged?: () => void,
  interruptGuard?: WorkspaceInterruptGuard,
) {
  return createWorkspaceTaskSession(
    onDisconnect,
    onGrantChanged,
    interruptGuard,
  )
}

function createWorkspaceTaskSession(
  onDisconnect?: () => void,
  onGrantChanged?: () => void,
  interruptGuard?: WorkspaceInterruptGuard,
  borrowed?: WorkspaceClient,
) {
  const client =
    borrowed ??
    createBrowserOSHarnessClient((notification) => {
      if (
        notification.method === WORKSPACE_READ_GRANT_CHANGED &&
        watch &&
        watch.connection === observed?.signal
      )
        onGrantChanged?.()
    })
  let observed: { signal: AbortSignal; disconnect: () => void } | undefined
  let trackedInterrupt: PendingHarnessWorkspaceInterrupt | null = null
  let checkedInterrupt: PendingHarnessWorkspaceInterrupt | null = null
  let locallyConfirmedInterruptId: string | undefined
  let watch:
    | {
        connection: AbortSignal
        pending: Promise<void>
        supported: boolean
      }
    | undefined

  function stopObserving() {
    observed?.signal.removeEventListener('abort', observed.disconnect)
    observed = undefined
    watch = undefined
  }

  async function connect(lifetime?: AbortSignal, reconnect = false) {
    lifetime?.throwIfAborted()
    const initialization = borrowed
      ? borrowed.initialization
      : await (reconnect ? client.reconnect() : client.connect())
    lifetime?.throwIfAborted()
    const signal = client.connectionSignal
    if (
      !initialization ||
      !signal ||
      client.initialization?.session.connectionId !==
        initialization.session.connectionId
    )
      throw new Error('工作区签名连接已更换')
    signal.throwIfAborted()
    if (observed?.signal !== signal) {
      stopObserving()
      const disconnect = () => {
        // 只清理本次握手绑定的连接，迟到的旧关闭不影响换票后的页面。
        if (observed?.signal !== signal) return
        stopObserving()
        onDisconnect?.()
      }
      observed = { signal, disconnect }
      signal.addEventListener('abort', disconnect, { once: true })
    }
    return { initialization, signal }
  }

  async function watchGrant(connection: AbortSignal) {
    if (!onGrantChanged) return
    if (watch?.connection === connection) return watch.pending
    const pending = client
      .request(
        'workspace/read/grant/watch',
        undefined,
        workspaceRequestOptions(connection),
      )
      .then(() => {
        if (watch?.connection === connection) watch.supported = true
      })
      .catch((error: unknown) => {
        // 旧 Host 维持 WXT 提示，其他失败不当作兼容降级。
        if (
          error instanceof JsonRpcResponseError &&
          error.code === JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND
        )
          return
        if (watch?.connection === connection) watch = undefined
        throw error
      })
    watch = { connection, pending, supported: false }
    return pending
  }

  async function read(
    { threadId, turnId }: TurnReadParams,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted()
    return client.request(
      'turn/read',
      { threadId, turnId },
      workspaceRequestOptions(signal),
    )
  }

  function matchesReceiptBinding(saved: HarnessWorkspaceReceiptBinding) {
    return matchesHarnessWorkspaceReceiptBinding(saved, client.initialization)
  }

  function assertReceiptBinding(saved: HarnessWorkspaceReceiptBinding) {
    if (!matchesReceiptBinding(saved)) throw new Error('上次读取不属于当前会话')
  }

  function trackStoredInterrupt(
    entries: readonly PendingHarnessWorkspaceInterrupt[],
    saved: RecentHarnessWorkspaceReceipt,
  ) {
    const pending = entries.find((entry) =>
      matchesHarnessWorkspaceInterrupt(entry, saved),
    )
    if (!pending) return null
    trackedInterrupt = pending
    return pending
  }

  async function confirmInterrupt(
    pending: PendingHarnessWorkspaceInterrupt,
    signal: AbortSignal,
  ) {
    // 本页先记住权威结果，随后共享槽的清理通知可能早于页面重新绘制。
    if (!signal.aborted && trackedInterrupt?.attemptId === pending.attemptId)
      locallyConfirmedInterruptId = pending.attemptId
    await clearPendingHarnessWorkspaceInterrupt(pending, signal)
    if (signal.aborted) return
    if (trackedInterrupt?.attemptId === pending.attemptId)
      trackedInterrupt = null
    if (checkedInterrupt?.attemptId === pending.attemptId)
      checkedInterrupt = null
  }

  function summarizeRestoredTask(
    saved: RecentHarnessWorkspaceReceipt,
    { turn, throughSeq }: TurnReadResult,
    pending: PendingHarnessWorkspaceInterrupt | null,
    connection: AbortSignal,
  ): RestoredWorkspaceTurn {
    // 仅用取得非终态快照的原连接和读取水位接续。
    const observation = isTerminalTurnStatus(turn.status)
      ? undefined
      : { connection, afterSeq: throughSeq }
    const cancelCheck =
      pending && !isWorkspaceInterruptSettled(turn.status)
        ? { attemptId: pending.attemptId, checked: true as const }
        : undefined
    if (cancelCheck) checkedInterrupt = pending
    return {
      saved,
      status: turn.status,
      throughSeq,
      ...(observation && { observation }),
      ...(cancelCheck && { cancelCheck }),
    }
  }

  async function lookupAdmission(
    request: Readonly<WorkspaceReadStartParams>,
    signal?: AbortSignal,
  ) {
    const { receipt } = await client.request(
      'workspace/read/admission',
      request,
      workspaceRequestOptions(signal),
    )
    signal?.throwIfAborted()
    if (receipt && receipt.threadId !== request.threadId)
      throw new Error('接纳回执与原 Thread 不匹配')
    return receipt
  }

  async function findPendingAdmission(
    selection: PendingHarnessWorkspaceAdmission,
    signal: AbortSignal,
  ) {
    const pending = await findPendingWorkspaceAdmission(
      selection,
      selection.request,
      selection.admissionOrder,
    )
    signal.throwIfAborted()
    return pending
  }

  async function readGrant(signal: AbortSignal) {
    const { workspaceId } = await client.request(
      'workspace/read/grant/current',
      undefined,
      workspaceRequestOptions(signal),
    )
    signal.throwIfAborted()
    return workspaceId
  }

  async function sendAdmission(
    request: Readonly<WorkspaceReadStartParams>,
    binding: HarnessWorkspaceReceiptBinding,
    connection: AbortSignal,
    admissionOrder?: number,
  ) {
    connection.throwIfAborted()
    assertReceiptBinding(binding)
    const receipt = await client.request(
      'workspace/read/start',
      request,
      workspaceRequestOptions(connection),
    )
    connection.throwIfAborted()
    assertReceiptBinding(binding)
    if (receipt.threadId !== request.threadId)
      throw new Error('接纳回执与原 Thread 不匹配')
    if (admissionOrder !== undefined)
      await confirmPendingHarnessWorkspaceAdmission(
        binding,
        request,
        receipt,
        admissionOrder,
        connection,
      )
    // 原连接上已经核验的回执仍可留给当前页，存储期间断线只停止继续观察。
    return receipt
  }

  function acceptsSnapshot({ turn, throughSeq }: TurnReadResult) {
    return (
      !interruptGuard ||
      interruptGuard.accepts({ status: turn.status, throughSeq })
    )
  }

  async function readRestoredTask(
    saved: RecentHarnessWorkspaceReceipt,
    signal: AbortSignal,
    minimumThroughSeq?: number,
    confirm = true,
  ) {
    assertReceiptBinding(saved)
    // 快照只能结清读取开始时追踪的尝试，不能消费在途时新增的取消。
    const pending = confirm ? trackedInterrupt : null
    const { receipt } = saved
    const result = await read(receipt, signal)
    signal.throwIfAborted()
    assertReceiptBinding(saved)
    const { turn } = result
    if (
      turn.threadId !== receipt.threadId ||
      turn.turnId !== receipt.turnId ||
      turn.acceptedSeq !== receipt.acceptedSeq
    )
      throw new Error('上次读取的接纳回执与原任务不匹配')
    if (
      minimumThroughSeq !== undefined &&
      result.throughSeq < minimumThroughSeq
    )
      throw new Error('原任务快照早于已提交的状态事件')
    // 同一连接的取消回执可能抢先推进水位。旧观察不能核销尝试或中止订阅。
    if (!acceptsSnapshot(result)) {
      if (minimumThroughSeq !== undefined) return result
      throw new Error('原任务状态与已核验的快照不符')
    }
    if (
      pending &&
      matchesHarnessWorkspaceInterrupt(pending, saved) &&
      isWorkspaceInterruptSettled(turn.status)
    ) {
      await confirmInterrupt(pending, signal)
      signal.throwIfAborted()
    }
    return result
  }

  /** 当前页和重开页都用原快照接续，结清范围由查询开始时的登记固定。 */
  async function readAdmittedTask(
    request: Readonly<WorkspaceReadStartParams>,
    binding: HarnessWorkspaceReceiptBinding,
    {
      connection,
      lifetime,
    }: { connection: AbortSignal; lifetime: AbortSignal },
    admissionOrder?: number,
    removed?: AbortSignal,
  ) {
    // 另一页移除时只停止这次只读核对。自身发布也会触发移除通知，
    // 发布与结清的结果由会话锁决定，不能用该通知取消自己的写入。
    const reading = removed ? AbortSignal.any([lifetime, removed]) : lifetime
    reading.throwIfAborted()
    assertReceiptBinding(binding)
    const receipt = await lookupAdmission(request, reading)
    assertReceiptBinding(binding)
    if (!receipt) return null
    const saved = { ...binding, receipt, workspaceId: request.workspaceId }
    const stored = await readPendingHarnessWorkspaceInterrupts()
    reading.throwIfAborted()
    const pending = trackStoredInterrupt(stored, saved)
    const snapshot = await readRestoredTask(saved, reading)
    if (admissionOrder !== undefined) {
      const result = await confirmPendingHarnessWorkspaceAdmission(
        binding,
        request,
        receipt,
        admissionOrder,
        lifetime,
      )
      if (removed && result !== 'confirmed') {
        removed.throwIfAborted()
        if (result === 'changed') return null
      }
    }
    lifetime.throwIfAborted()
    return summarizeRestoredTask(saved, snapshot, pending, connection)
  }

  /** 从本页已确认的水位接续。已提交事件只唤醒原 Turn 快照查询。 */
  async function observeTurn(
    saved: RecentHarnessWorkspaceReceipt,
    { connection, afterSeq }: WorkspaceTurnObservation,
    page: AbortSignal,
    onSnapshot: (snapshot: TurnReadResult) => void,
    onFailure: () => void,
  ): Promise<boolean> {
    const initialization = client.initialization
    if (observed?.signal !== connection || !initialization)
      throw new Error('工作区签名连接已更换')
    const lifetime = new AbortController()
    const signal = AbortSignal.any([connection, page, lifetime.signal])
    signal.throwIfAborted()
    assertReceiptBinding(saved)
    const { subscriptions, maxSubscriptionsPerConnection } =
      initialization.capabilities.transport
    if (!subscriptions || maxSubscriptionsPerConnection < 2) return false

    const { threadId, turnId, acceptedSeq } = saved.receipt
    let confirmed = afterSeq
    let requested = afterSeq
    let reading = false
    let subscription: Awaited<ReturnType<typeof client.subscribeThread>>

    function fail() {
      if (signal.aborted) return
      lifetime.abort()
      onFailure()
    }

    const deadline = setTimeout(fail, WORKSPACE_RPC_TIMEOUT_MS)
    function release() {
      clearTimeout(deadline)
      // 公共 Client 先移除恢复意图，再释放原连接上的精确句柄。
      void subscription?.unsubscribe().catch(() => {})
    }
    signal.addEventListener('abort', release, { once: true })

    async function refresh() {
      reading = true
      try {
        while (!signal.aborted && confirmed < requested) {
          const snapshot = await readRestoredTask(saved, signal, requested)
          signal.throwIfAborted()
          confirmed = snapshot.throughSeq
          if (!acceptsSnapshot(snapshot)) continue
          onSnapshot(snapshot)
          if (isTerminalTurnStatus(snapshot.turn.status)) lifetime.abort()
        }
      } catch {
        fail()
      } finally {
        reading = false
      }
    }

    try {
      subscription = await client.subscribeThread(
        { threadId, afterSeq },
        {
          applyEvent(event) {
            if (
              signal.aborted ||
              event.profileId !== saved.profileId ||
              event.threadId !== threadId ||
              event.seq <= requested ||
              (event.type !== HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STARTED &&
                event.type !==
                  HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STATUS_CHANGED &&
                event.type !== HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED) ||
              event.turnId !== turnId ||
              event.payload.turn.acceptedSeq !== acceptedSeq
            )
              return
            requested = event.seq
            if (!reading) void refresh()
          },
        },
      )
    } catch (error) {
      if (signal.aborted) return true
      if (unsupportedHarnessCapability(error)) {
        lifetime.abort()
        return false
      }
      fail()
      return true
    } finally {
      clearTimeout(deadline)
    }
    // 页面退出期间仍消费原回执，以便释放服务端已经分配的句柄。
    if (signal.aborted) release()
    return true
  }

  async function bindOriginalRead(signal: AbortSignal) {
    const { signal: connection } = await connect(signal)
    const lifetime = AbortSignal.any([signal, connection])
    lifetime.throwIfAborted()
    return { connection, lifetime }
  }

  /** 设置页和侧栏共用原连接上的事件观察。缺少订阅能力时才回到串行查询。 */
  function followTurn(
    saved: RecentHarnessWorkspaceReceipt,
    observation: WorkspaceTurnObservation | undefined,
    page: AbortSignal,
    onSnapshot: (snapshot: TurnReadResult) => void,
    onFailure: () => void,
  ) {
    const connection = observed?.signal
    if (!connection || (observation && observation.connection !== connection))
      return onFailure()
    const signal = AbortSignal.any([page, connection])
    const fail = () => {
      if (!signal.aborted) onFailure()
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let confirmed = observation?.afterSeq
    async function poll() {
      try {
        signal.throwIfAborted()
        const snapshot = await readRestoredTask(saved, signal, confirmed)
        signal.throwIfAborted()
        // 沿用事件观察的水位规则，同一水位不能推进状态或提前结束查询。
        if (snapshot.throughSeq !== confirmed && acceptsSnapshot(snapshot)) {
          confirmed = snapshot.throughSeq
          onSnapshot(snapshot)
          if (isTerminalTurnStatus(snapshot.turn.status)) return
        }
        if (!signal.aborted) timer = setTimeout(poll, 750)
      } catch {
        fail()
      }
    }
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    if (!observation) return void poll()
    void observeTurn(saved, observation, page, onSnapshot, fail).then(
      (subscribed) => {
        if (!subscribed && !signal.aborted) void poll()
      },
      fail,
    )
  }

  /** 保留取得快照的真实连接，避免在另一代连接上接续该水位。 */
  async function readOriginalTaskView(
    saved: RecentHarnessWorkspaceReceipt,
    signal: AbortSignal,
  ) {
    const { connection, lifetime } = await bindOriginalRead(signal)
    // 借用目录连接做身份复核时不消费任何未确认尝试。
    const snapshot = await readRestoredTask(
      saved,
      lifetime,
      undefined,
      !borrowed,
    )
    lifetime.throwIfAborted()
    return { connection, snapshot }
  }

  /** 原任务的只读续查保留取得快照的连接，独立于当前工作区授予。 */
  async function queryOriginalTask(
    saved: RecentHarnessWorkspaceReceipt,
    signal: AbortSignal,
  ) {
    const { connection, snapshot } = await readOriginalTaskView(saved, signal)
    signal.throwIfAborted()
    connection.throwIfAborted()
    return { snapshot, connection, checked: false }
  }

  return Object.freeze({
    async reconnect() {
      return (await connect(undefined, true)).initialization
    },
    close() {
      stopObserving()
      if (!borrowed) client.close()
    },
    get connectionSignal() {
      return observed?.signal
    },
    get hasGrantWatch() {
      return watch?.supported === true
    },
    get receiptBinding() {
      const initialization = client.initialization
      return observed && initialization
        ? captureHarnessWorkspaceReceiptBinding(initialization)
        : undefined
    },
    matchesReceiptBinding,
    observeTurn,
    followTurn,
    async readCurrentGrant(signal: AbortSignal) {
      // 页面关闭或本地操作抢先时，握手完成也不再发出旧查询。
      const connection = (await connect(signal)).signal
      connection.throwIfAborted()
      // 先启用监听，再读快照。跨页提示替换查询时复用同一个启用回执。
      await watchGrant(connection)
      connection.throwIfAborted()
      signal.throwIfAborted()
      return readGrant(AbortSignal.any([connection, signal]))
    },
    async createThread(authorizedConnection?: AbortSignal) {
      const { signal } = await connect(authorizedConnection)
      authorizedConnection?.throwIfAborted()
      if (authorizedConnection && signal !== authorizedConnection)
        throw new Error('工作区签名连接已更换')
      signal.throwIfAborted()
      const { thread } = await client.request(
        'workspace/read/thread/create',
        undefined,
        workspaceRequestOptions(),
      )
      signal.throwIfAborted()
      return thread.threadId
    },
    async submit(
      request: Readonly<WorkspaceReadStartParams>,
      authorizedConnection?: AbortSignal,
      beforeSend?: (admissionOrder: number | undefined) => void,
    ) {
      const { initialization, signal } = await connect(authorizedConnection)
      authorizedConnection?.throwIfAborted()
      if (authorizedConnection && signal !== authorizedConnection)
        throw new Error('工作区签名连接已更换')
      const binding = captureHarnessWorkspaceReceiptBinding(initialization)
      const admissionOrder = await rememberPendingHarnessWorkspaceAdmission(
        binding,
        request,
      )
      // 会话存储可跨越断线。旧点击只可在原授权连接上发送。
      beforeSend?.(admissionOrder)
      return sendAdmission(request, binding, signal, admissionOrder)
    },
    /** 用户重试已恢复的原请求，沿用选中时的登记位置。 */
    async retryPendingAdmission(
      selection: PendingHarnessWorkspaceAdmission,
      authorizedConnection: AbortSignal,
      beforeSend?: () => void,
    ) {
      const { signal } = await connect(authorizedConnection)
      if (signal !== authorizedConnection)
        throw new Error('工作区签名连接已更换')
      const { request, admissionOrder, ...binding } = selection
      assertReceiptBinding(binding)
      if (await findPendingAdmission(selection, signal)) {
        const workspaceId = await readGrant(signal)
        // 授予查询期间另一页可能已结清。原记录消失时只核对原回执。
        if (await findPendingAdmission(selection, signal)) {
          assertReceiptBinding(binding)
          if (workspaceId !== request.workspaceId) return 'stale-grant' as const
          beforeSend?.()
          return sendAdmission(request, binding, signal, admissionOrder)
        }
      }
      assertReceiptBinding(binding)
      const receipt = await lookupAdmission(request, signal)
      assertReceiptBinding(binding)
      return receipt
    },
    /** 本页直接核对原请求，取得原 Turn 快照后再接续或结清登记。 */
    async readAdmission(
      request: Readonly<WorkspaceReadStartParams>,
      signal?: AbortSignal,
      originalBinding?: HarnessWorkspaceReceiptBinding,
      admissionOrder?: number | null,
    ) {
      const { initialization, signal: connection } = await connect(signal)
      connection.throwIfAborted()
      const binding =
        originalBinding ?? captureHarnessWorkspaceReceiptBinding(initialization)
      assertReceiptBinding(binding)
      const lifetime = signal
        ? AbortSignal.any([signal, connection])
        : connection
      // 回执只结清查询开始时对应的登记，保留后来重建的同键记录。
      // null 表示原页从未登记成功，不能按同键找到其他页面后来登记的请求。
      const selectedOrder =
        admissionOrder === undefined
          ? (await findPendingWorkspaceAdmission(binding, request))
              ?.admissionOrder
          : (admissionOrder ?? undefined)
      const restored = await readAdmittedTask(
        request,
        binding,
        { connection, lifetime },
        selectedOrder,
      )
      lifetime.throwIfAborted()
      return restored
    },
    /** 重开后以原绑定查询接纳与状态，查空时保留原输入供再次核对。 */
    async restorePendingAdmission(
      selection: PendingHarnessWorkspaceAdmission,
      signal: AbortSignal,
      removed?: AbortSignal,
    ) {
      const readScope = await bindOriginalRead(signal)
      // 换票后核对点击时绑定的原记录，旧入口不能改查另一条。
      const pending = await findPendingAdmission(selection, readScope.lifetime)
      if (!pending) return null
      const { request, admissionOrder, ...binding } = pending
      const restored = await readAdmittedTask(
        request,
        binding,
        readScope,
        admissionOrder,
        removed,
      )
      readScope.lifetime.throwIfAborted()
      return restored ?? { pending, binding }
    },
    /** 重开只读取已确认的原 Turn，查询期间不重发接纳。 */
    async restoreRecentTask(signal: AbortSignal) {
      signal.throwIfAborted()
      const [saved, stored] = await Promise.all([
        readRecentHarnessWorkspaceReceipt(),
        readPendingHarnessWorkspaceInterrupts(),
      ])
      signal.throwIfAborted()
      if (!saved) return null
      const pending = trackStoredInterrupt(stored, saved)
      const { connection, snapshot } = await readOriginalTaskView(saved, signal)
      signal.throwIfAborted()
      connection.throwIfAborted()
      return summarizeRestoredTask(saved, snapshot, pending, connection)
    },
    /** 换票后核对选中的取消尝试，从同一连接取得的快照接续原 Turn。 */
    async restorePendingInterrupt(attemptId: string, signal: AbortSignal) {
      const { connection, lifetime } = await bindOriginalRead(signal)
      const entries = await readPendingHarnessWorkspaceInterrupts()
      lifetime.throwIfAborted()
      const pending = entries.find((entry) => entry.attemptId === attemptId)
      if (!pending) return null
      const { target } = pending
      trackedInterrupt = pending
      const snapshot = await readRestoredTask(target, lifetime)
      lifetime.throwIfAborted()
      return summarizeRestoredTask(target, snapshot, pending, connection)
    },
    read,
    readRestoredTask,
    queryOriginalTask,
    /** 只补查本页仍在跟踪且由其他页清理的原尝试。 */
    async refreshPeerSettledInterrupt(
      saved: RecentHarnessWorkspaceReceipt,
      attemptId: string,
      signal: AbortSignal,
    ) {
      const pending = trackedInterrupt
      if (
        locallyConfirmedInterruptId === attemptId ||
        pending?.attemptId !== attemptId ||
        !matchesHarnessWorkspaceInterrupt(pending, saved)
      )
        return null
      return readRestoredTask(saved, signal)
    },
    /** 接上正在观察的尝试，使原 Turn 的有效快照也能按 ID 清理。 */
    observePendingInterrupt: trackStoredInterrupt,
    /** 同一连接上的只读快照可续接原 Turn，核对结果仅适用于原尝试。 */
    async checkOriginalInterrupt(
      saved: RecentHarnessWorkspaceReceipt,
      attemptId: string | null,
      signal: AbortSignal,
    ) {
      const { connection, lifetime } = await bindOriginalRead(signal)
      const stored = await readPendingHarnessWorkspaceInterrupts()
      lifetime.throwIfAborted()
      const pending = trackStoredInterrupt(stored, saved)
      // 侧栏只能核对所选尝试。换票期间已清理或被替换时，不改查其他记录。
      if (interruptGuard && pending?.attemptId !== attemptId)
        throw new Error('原取消尝试已更换')
      const snapshot = await readRestoredTask(saved, lifetime)
      lifetime.throwIfAborted()
      if (
        isWorkspaceInterruptSettled(snapshot.turn.status) ||
        (pending && pending.attemptId !== attemptId)
      )
        return { snapshot, connection, checked: false }
      // 核对期间另一页可能更换记录，旧快照仍可显示，不能确认新尝试。
      const latest = trackStoredInterrupt(
        await readPendingHarnessWorkspaceInterrupts(),
        saved,
      )
      lifetime.throwIfAborted()
      const checked = latest?.attemptId === pending?.attemptId
      if (checked) checkedInterrupt = latest
      return { snapshot, connection, checked }
    },
    async readResult(
      { threadId, turnId }: TurnReadParams,
      signal?: AbortSignal,
      saved?: HarnessWorkspaceReceiptBinding,
    ) {
      // 换票后仍只读取原 Turn，并复核恢复时锁定的会话身份。
      const connection = (await connect(signal)).signal
      connection.throwIfAborted()
      if (saved) assertReceiptBinding(saved)
      const preview = await client.request(
        'workspace/read/result',
        { threadId, turnId },
        workspaceRequestOptions(signal),
      )
      connection.throwIfAborted()
      signal?.throwIfAborted()
      if (saved) assertReceiptBinding(saved)
      if (preview.threadId !== threadId || preview.turnId !== turnId)
        throw new Error('预览与原任务不匹配')
      return preview
    },
    async interrupt(
      saved: RecentHarnessWorkspaceReceipt,
      authorizedConnection?: AbortSignal,
      checkedAttemptId?: string,
    ) {
      interruptGuard?.signal.throwIfAborted()
      const { signal: connection } = await connect(authorizedConnection)
      authorizedConnection?.throwIfAborted()
      const signal = interruptGuard
        ? AbortSignal.any([connection, interruptGuard.signal])
        : connection
      signal.throwIfAborted()
      if (authorizedConnection && connection !== authorizedConnection)
        throw new Error('原取消连接已更换')
      assertReceiptBinding(saved)
      const pending = { attemptId: crypto.randomUUID(), target: saved }
      const checked =
        checkedInterrupt &&
        checkedInterrupt.attemptId === checkedAttemptId &&
        matchesHarnessWorkspaceInterrupt(checkedInterrupt, saved)
          ? checkedAttemptId
          : undefined
      if (interruptGuard && checkedAttemptId !== checked)
        throw new WorkspaceInterruptRegistrationError('原取消尝试尚未核对')
      const existing = await reservePendingHarnessWorkspaceInterrupt(
        pending,
        checked,
        signal,
      )
      signal.throwIfAborted()
      assertReceiptBinding(saved)
      if (existing === 'settled' || (existing === undefined && interruptGuard))
        throw new WorkspaceInterruptRegistrationError('无法登记取消尝试')
      if (existing) {
        trackedInterrupt = existing
        return { pendingAttemptId: existing.attemptId }
      }
      trackedInterrupt = pending
      checkedInterrupt = null
      // 本次点击只在原连接发送一次，迟到或串线的回执不能作为确认。
      const { threadId, turnId, acceptedSeq } = saved.receipt
      // 订阅可能先于取消回执报告 cancelling，撤下按钮后仍由原视图结清已发出的这一次。
      const settlement = interruptGuard?.settlement
        ? AbortSignal.any([connection, interruptGuard.settlement])
        : signal
      let result: TurnInterruptResult
      try {
        result = await client.request(
          'turn/interrupt',
          { threadId, turnId },
          workspaceRequestOptions(settlement),
        )
      } catch (error) {
        if (isDefinitivelyRejectedWorkspaceInterrupt(error))
          await confirmInterrupt(pending, settlement)
        throw error
      }
      settlement.throwIfAborted()
      assertReceiptBinding(saved)
      if (
        result.threadId !== threadId ||
        result.turnId !== turnId ||
        result.throughSeq < acceptedSeq ||
        (interruptGuard && !interruptGuard.accepts(result))
      )
        throw new Error('取消回执与原任务不匹配')
      await confirmInterrupt(pending, settlement)
      settlement.throwIfAborted()
      return result
    },
  })
}
