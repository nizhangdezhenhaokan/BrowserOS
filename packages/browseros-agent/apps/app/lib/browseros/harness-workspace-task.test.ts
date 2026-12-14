import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import {
  type createHarnessClient,
  JsonRpcResponseError,
} from '@browseros/harness-client/client'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import type { TurnReadResult } from '@browseros/harness-protocol/app/turn'
import { HARNESS_LIFECYCLE_EVENT_TYPES } from '@browseros/harness-protocol/events/lifecycle'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'

const originalIdentity = {
  hostEpoch: 'original-host',
  capabilities: {
    transport: { subscriptions: true, maxSubscriptionsPerConnection: 2 },
  },
  session: {
    profileId: 'profile',
    subjectId: 'subject',
    connectionId: 'current-socket',
  },
}
let initialization: typeof originalIdentity | undefined
let connection: AbortController
const connect = mock(async () => {
  initialization = originalIdentity
  return initialization
})
const close = mock(() => {
  initialization = undefined
  connection.abort(new Error('客户端关闭'))
})
const request = mock(
  async (
    _method: string,
    _target: unknown,
    { signal }: { signal: AbortSignal },
  ) =>
    new Promise<unknown>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      })
      signal.throwIfAborted()
    }),
)
const unsubscribe = mock(async () => {})
type Subscribe = ReturnType<typeof createHarnessClient>['subscribeThread']
const subscribeThread = mock(async (..._args: Parameters<Subscribe>) => ({
  unsubscribe,
}))
let notify: ((notification: HarnessServerNotification) => void) | undefined
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: (onNotification: typeof notify) => {
    notify = onNotification
    return {
      connect,
      close,
      request,
      subscribeThread,
      get initialization() {
        return initialization
      },
      get connectionSignal() {
        return connection.signal
      },
    }
  },
}))
const session = new Map<string, unknown>()
const getItem = mock(async (key: string) => session.get(key) ?? null)
const setItem = mock(async (key: string, value: unknown) => {
  session.set(key, value)
})
const removeItem = mock(async (key: string) => {
  session.delete(key)
})
mock.module('@wxt-dev/storage', () => ({
  storage: { getItem, setItem, removeItem },
}))
const {
  chooseHarnessWorkspace,
  createHarnessWorkspaceTaskClient,
  prepareHarnessWorkspaceRead,
  revokeHarnessWorkspace,
} = await import('./harness-workspace-task')
const {
  dismissPendingHarnessWorkspaceAdmission,
  readPendingHarnessWorkspaceAdmissions,
  rememberPendingHarnessWorkspaceAdmission,
} = await import('./harness-workspace-pending-admission')
const { readRecentHarnessWorkspaceReceipt } = await import(
  './harness-workspace-receipt'
)
const {
  readPendingHarnessWorkspaceInterrupts,
  setPendingHarnessWorkspaceInterruptHidden,
} = await import('./harness-workspace-pending-interrupt')

const originalChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  'navigator',
)
const pendingKey = 'session:harness.workspace.pending-admission'
const interruptKey = 'session:harness.workspace.pending-interrupt'
const receiptKey = 'session:harness.workspace.recent-receipt'
const hintKey = 'session:harness.workspace.grant-invalidation'
const workspaceId = '9bb6f815-9b65-4116-af3d-79902d5cf74a'
const target = { threadId: 'thread', turnId: 'turn' }
const receipt = { ...target, status: 'created', acceptedSeq: 2 } as const
const saved = {
  hostEpoch: originalIdentity.hostEpoch,
  profileId: originalIdentity.session.profileId,
  subjectId: originalIdentity.session.subjectId,
  receipt,
  workspaceId,
}
const preview = { ...target, text: '原正文', bytes: 9, omittedBytes: 0 }

function prepareTask() {
  return prepareHarnessWorkspaceRead({
    threadId: target.threadId,
    workspaceId,
    path: 'private/file.txt',
  })
}

async function selectedAdmission() {
  const [entry] = await readPendingHarnessWorkspaceAdmissions()
  if (!entry) throw new Error('缺少原待核对接纳记录')
  return entry
}

function seedPending(request = prepareTask(), fields: object = {}) {
  session.set(pendingKey, {
    hostEpoch: saved.hostEpoch,
    profileId: saved.profileId,
    subjectId: saved.subjectId,
    request,
    ...fields,
  })
  return request
}

beforeEach(() => {
  connection = new AbortController()
  notify = undefined
  // 两个适配器实例使用同一套同源锁。
  const locks = new Map<string, Promise<unknown>>()
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request<T>(key: string, update: () => Promise<T>) {
          const job = (locks.get(key) ?? Promise.resolve()).then(update)
          locks.set(
            key,
            job.catch(() => undefined),
          )
          return job
        },
      },
    },
  })
})

afterEach(() => {
  if (originalChrome)
    Object.defineProperty(globalThis, 'chrome', originalChrome)
  else Reflect.deleteProperty(globalThis, 'chrome')
  if (originalNavigator)
    Object.defineProperty(globalThis, 'navigator', originalNavigator)
  else Reflect.deleteProperty(globalThis, 'navigator')
  session.clear()
  connect.mockClear()
  close.mockClear()
  request.mockClear()
  subscribeThread.mockClear()
  unsubscribe.mockClear()
  getItem.mockClear()
  setItem.mockClear()
  removeItem.mockClear()
  initialization = undefined
})

const observedTurn = {
  ...receipt,
  clientRequestId: 'original-request',
  driver: 'tool-task',
  createdAt: 1,
  startedAt: 2,
  completedAt: null,
  error: null,
  status: 'running',
} as const
const observedRunning = { throughSeq: 3, turn: observedTurn }
const observedCompleted = {
  throughSeq: 6,
  turn: { ...observedTurn, status: 'completed', completedAt: 3 },
} as const

async function connectObserver() {
  const current = createHarnessWorkspaceTaskClient()
  request.mockResolvedValueOnce({ workspaceId })
  await current.readCurrentGrant(connection.signal)
  request.mockClear()
  return current
}

function submittedObservation() {
  return { connection: connection.signal, afterSeq: receipt.acceptedSeq }
}

function observedEvent<T extends 'turn/started' | 'turn/settled'>(
  type: T,
  snapshot: TurnReadResult,
) {
  const { turn, throughSeq } = snapshot
  return {
    schemaVersion: 1,
    eventId: `event-${throughSeq}`,
    profileId: saved.profileId,
    threadId: turn.threadId,
    turnId: turn.turnId,
    seq: throughSeq,
    occurredAt: '2026-12-06T00:00:00.000Z',
    type,
    payload: { turn },
  } as const
}

test('原事件只触发精确读取，查询在途的终态提示按未覆盖水位补查一次', async () => {
  const current = await connectObserver()
  const page = new AbortController()
  const first = Promise.withResolvers<TurnReadResult>()
  const settled = Promise.withResolvers<void>()
  const apply = mock((snapshot: TurnReadResult) => {
    if (snapshot.turn.status === 'completed') settled.resolve()
  })
  const fail = mock(() => settled.reject(new Error('观察失败')))
  request
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(observedCompleted)
  try {
    expect(
      await current.observeTurn(
        saved,
        submittedObservation(),
        page.signal,
        apply,
        fail,
      ),
    ).toBe(true)
    expect(subscribeThread).toHaveBeenCalledWith(
      { threadId: target.threadId, afterSeq: receipt.acceptedSeq },
      { applyEvent: expect.any(Function) },
    )
    const consumer = subscribeThread.mock.calls[0]?.[1]
    if (!consumer) throw new Error('缺少原观察者')
    const started = observedEvent(
      HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STARTED,
      observedRunning,
    )
    const completed = observedEvent(
      HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED,
      observedCompleted,
    )
    await consumer.applyEvent({ ...started, profileId: 'foreign' })
    await consumer.applyEvent({
      ...started,
      turnId: 'other-turn',
      payload: { turn: { ...observedTurn, turnId: 'other-turn' } },
    })
    await consumer.applyEvent({
      ...started,
      payload: { turn: { ...observedTurn, acceptedSeq: 1 } },
    })
    expect(request).not.toHaveBeenCalled()
    await consumer.applyEvent(started)
    await consumer.applyEvent(started)
    await consumer.applyEvent(completed)
    expect(request).toHaveBeenCalledTimes(1)
    expect(apply).not.toHaveBeenCalled()
    first.resolve(observedRunning)
    await settled.promise
    expect(
      request.mock.calls.map(([method, params]) => ({ method, params })),
    ).toEqual([
      { method: 'turn/read', params: target },
      { method: 'turn/read', params: target },
    ])
    expect(apply.mock.calls).toEqual([[observedRunning], [observedCompleted]])
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(fail).not.toHaveBeenCalled()
  } finally {
    page.abort()
    current.close()
  }
})

test.each(['page', 'connection'] as const)(
  '原 %s 结束后接收迟到的订阅回执并精确退订',
  async (ended) => {
    const current = await connectObserver()
    const page = new AbortController()
    const bound = Promise.withResolvers<{ unsubscribe: typeof unsubscribe }>()
    subscribeThread.mockReturnValueOnce(bound.promise)
    const apply = mock(() => {})
    const fail = mock(() => {})
    const observing = current.observeTurn(
      saved,
      submittedObservation(),
      page.signal,
      apply,
      fail,
    )
    const consumer = subscribeThread.mock.calls[0]?.[1]
    if (!consumer) throw new Error('缺少在途观察者')
    const lifetime = ended === 'page' ? page : connection
    lifetime.abort()
    bound.resolve({ unsubscribe })
    expect(await observing).toBe(true)
    await consumer.applyEvent(
      observedEvent(
        HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED,
        observedCompleted,
      ),
    )
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(request).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
    expect(fail).not.toHaveBeenCalled()
    expect(connect).toHaveBeenCalledTimes(1)
  },
)

test('单名额旧 Host 继续使用原查询路径，观察入口不占用授予监听', async () => {
  const current = await connectObserver()
  initialization = {
    ...originalIdentity,
    capabilities: {
      transport: { subscriptions: true, maxSubscriptionsPerConnection: 1 },
    },
  }
  expect(
    await current.observeTurn(
      saved,
      submittedObservation(),
      new AbortController().signal,
      () => {},
      () => {},
    ),
  ).toBe(false)
  expect(subscribeThread).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})

test.each([
  [JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND, undefined, false],
  [HARNESS_RPC_ERROR_CODE, HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED, false],
  [HARNESS_RPC_ERROR_CODE, HARNESS_ERROR_CODES.PERMISSION_DENIED, true],
] as const)(
  '订阅错误 %s %s 只在明确缺少能力时退回原查询',
  async (code, dataCode, failed) => {
    const current = await connectObserver()
    const page = new AbortController()
    const onFailure = mock(() => {})
    subscribeThread.mockRejectedValueOnce(
      new JsonRpcResponseError({
        code,
        message: '订阅入口拒绝',
        ...(dataCode && { data: { code: dataCode, retryable: false } }),
      }),
    )
    expect(
      await current.observeTurn(
        saved,
        submittedObservation(),
        page.signal,
        () => {},
        onFailure,
      ),
    ).toBe(failed)
    expect(onFailure).toHaveBeenCalledTimes(failed ? 1 : 0)
    expect(request).not.toHaveBeenCalled()
    expect(connect).toHaveBeenCalledTimes(1)
  },
)

test('断线丢弃在途快照和事件，旧观察者不会打开后继连接', async () => {
  const current = await connectObserver()
  const page = new AbortController()
  const pending = Promise.withResolvers<TurnReadResult>()
  const apply = mock(() => {})
  const fail = mock(() => {})
  request.mockReturnValueOnce(pending.promise)
  await current.observeTurn(
    saved,
    submittedObservation(),
    page.signal,
    apply,
    fail,
  )
  const consumer = subscribeThread.mock.calls[0]?.[1]
  if (!consumer) throw new Error('缺少原观察者')
  await consumer.applyEvent(
    observedEvent(HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STARTED, observedRunning),
  )
  const query = request.mock.calls[0]?.[2].signal
  connection.abort()
  expect(query?.aborted).toBe(true)
  pending.resolve(observedCompleted)
  await consumer.applyEvent(
    observedEvent(
      HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED,
      observedCompleted,
    ),
  )
  await Bun.sleep(0)
  expect(request).toHaveBeenCalledTimes(1)
  expect(connect).toHaveBeenCalledTimes(1)
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(apply).not.toHaveBeenCalled()
  expect(fail).not.toHaveBeenCalled()
})

test('快照早于已提交事件时停止观察，保留签名连接供显式核对', async () => {
  const current = await connectObserver()
  const page = new AbortController()
  const failed = Promise.withResolvers<void>()
  const apply = mock(() => {})
  request.mockResolvedValueOnce(observedRunning)
  try {
    await current.observeTurn(
      saved,
      submittedObservation(),
      page.signal,
      apply,
      failed.resolve,
    )
    const consumer = subscribeThread.mock.calls[0]?.[1]
    if (!consumer) throw new Error('缺少原观察者')
    await consumer.applyEvent(
      observedEvent(
        HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED,
        observedCompleted,
      ),
    )
    await failed.promise
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledTimes(1)
    expect(apply).not.toHaveBeenCalled()
    expect(current.connectionSignal).toBe(connection.signal)
  } finally {
    page.abort()
    current.close()
  }
})

/** 精确模拟原 API 回调内的 lastError 生命周期。 */
function installRevoker(
  invoke: (id: string, callback: (revoked: boolean) => void) => void,
) {
  const runtime: { lastError?: { message: string } } = {}
  const revoke = mock(invoke)
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { runtime, browserOS: { revokeHarnessWorkspace: revoke } },
  })
  return { runtime, revoke }
}

test.each([true, false])(
  '同一调用栈只发送指定 ID，并保留原回执 %s',
  async (revoked) => {
    const callback = Promise.withResolvers<(value: boolean) => void>()
    const { revoke } = installRevoker((_id, done) => callback.resolve(done))
    const pending = revokeHarnessWorkspace(workspaceId)
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(revoke.mock.calls[0]?.[0]).toBe(workspaceId)
    expect(setItem).not.toHaveBeenCalled()
    const respond = await callback.promise
    respond(revoked)
    expect(await pending).toBe(revoked)
    if (revoked) expect(session.has(hintKey)).toBe(true)
    else expect(setItem).not.toHaveBeenCalled()
  },
)

test('lastError 保持撤权未确认，原生拒绝不被当作旧授予失效', async () => {
  const { runtime } = installRevoker((_id, done) => {
    runtime.lastError = { message: 'native boundary' }
    done(false)
    delete runtime.lastError
  })
  await expect(revokeHarnessWorkspace(workspaceId)).rejects.toThrow(
    '撤销工作区授权未确认',
  )
  expect(setItem).not.toHaveBeenCalled()
})

test.each([workspaceId, undefined])(
  '目录选择在原点击栈调用 Chromium，只有成功回执发出提示 %p',
  async (id) => {
    const choose = mock(
      (callback: (receipt?: { workspaceId: string }) => void) =>
        callback(id ? { workspaceId: id } : undefined),
    )
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        browserOS: {
          chooseHarnessWorkspace: choose,
          getHarnessConnection: () => {},
        },
      },
    })
    const pending = chooseHarnessWorkspace()
    expect(choose).toHaveBeenCalledTimes(1)
    expect(await pending).toBe(id)
    expect(session.has(hintKey)).toBe(id !== undefined)
  },
)

test('跨页提示写入失败仍交付原生撤销回执', async () => {
  installRevoker((_id, done) => done(true))
  setItem.mockRejectedValueOnce(new Error('session storage unavailable'))
  await expect(revokeHarnessWorkspace(workspaceId)).resolves.toBe(true)
  expect(setItem.mock.calls[0]?.[0]).toBe(hintKey)
})

test('非法 ID 不会触发原生撤权', async () => {
  const { revoke } = installRevoker((_id, done) => done(true))
  await expect(revokeHarnessWorkspace('foreign-path')).rejects.toThrow(
    '无法请求撤销工作区授权',
  )
  expect(revoke).not.toHaveBeenCalled()
})

test.each([workspaceId, null])(
  '仅查询当前授予并区分存在和空值 (%s)',
  async (id) => {
    request.mockImplementationOnce(async () => ({ workspaceId: id }))
    const lifetime = new AbortController()
    const current = createHarnessWorkspaceTaskClient()
    expect(await current.readCurrentGrant(lifetime.signal)).toBe(id)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0]?.slice(0, 2)).toEqual([
      'workspace/read/grant/current',
      undefined,
    ])
    expect(request).toHaveBeenCalledTimes(1)
  },
)

test('当前签名连接先启用 Host 提示再查询，换票后开启新监听', async () => {
  const deadline = AbortSignal.timeout(1_000)
  const changed = mock(() => {})
  const current = createHarnessWorkspaceTaskClient(undefined, changed)
  request
    .mockResolvedValueOnce({ status: 'watching' })
    .mockResolvedValueOnce({ workspaceId })
  expect(await current.readCurrentGrant(deadline)).toBe(workspaceId)
  expect(current.hasGrantWatch).toBe(true)
  notify?.({ jsonrpc: '2.0', method: 'workspace/read/grant/changed' })
  expect(changed).toHaveBeenCalledTimes(1)
  request.mockResolvedValueOnce({ workspaceId: null })
  expect(await current.readCurrentGrant(deadline)).toBeNull()
  connection.abort()
  expect(current.hasGrantWatch).toBe(false)
  notify?.({ jsonrpc: '2.0', method: 'workspace/read/grant/changed' })
  expect(changed).toHaveBeenCalledTimes(1)

  connection = new AbortController()
  request
    .mockResolvedValueOnce({ status: 'watching' })
    .mockResolvedValueOnce({ workspaceId })
  expect(await current.readCurrentGrant(deadline)).toBe(workspaceId)
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'workspace/read/grant/watch',
    'workspace/read/grant/current',
    'workspace/read/grant/current',
    'workspace/read/grant/watch',
    'workspace/read/grant/current',
  ])
})

test('旧 Host 回退到 WXT，普通请求错误不会使未监听的授权变成可用', async () => {
  const deadline = AbortSignal.timeout(1_000)
  const current = createHarnessWorkspaceTaskClient(undefined, () => {})
  request
    .mockRejectedValueOnce(
      new JsonRpcResponseError({
        code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
        message: 'Method not found',
      }),
    )
    .mockResolvedValueOnce({ workspaceId })
  expect(await current.readCurrentGrant(deadline)).toBe(workspaceId)
  expect(current.hasGrantWatch).toBe(false)
  request.mockResolvedValueOnce({ workspaceId: null })
  expect(await current.readCurrentGrant(deadline)).toBeNull()
  connection.abort()
  connection = new AbortController()
  const failure = new Error('启用提示失败')
  request.mockRejectedValueOnce(failure)
  await expect(current.readCurrentGrant(deadline)).rejects.toBe(failure)
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'workspace/read/grant/watch',
    'workspace/read/grant/current',
    'workspace/read/grant/current',
    'workspace/read/grant/watch',
  ])
})

test('本地操作替代当前授予查询后，迟到握手不会发出旧查询', async () => {
  const connected = Promise.withResolvers<typeof originalIdentity>()
  connect.mockImplementationOnce(() => connected.promise)
  const lifetime = new AbortController()
  const pending = createHarnessWorkspaceTaskClient().readCurrentGrant(
    lifetime.signal,
  )
  const reason = new Error('用户已开始选择新工作区')
  lifetime.abort(reason)
  connected.resolve(originalIdentity)
  await expect(pending).rejects.toBe(reason)
  expect(request).not.toHaveBeenCalled()
})

test('连接期间撤回本地等待，握手后不发出结果查询', async () => {
  const connected = Promise.withResolvers<typeof originalIdentity>()
  connect.mockImplementationOnce(() => connected.promise)
  const lifetime = new AbortController()
  const pending = createHarnessWorkspaceTaskClient().readResult(
    target,
    lifetime.signal,
  )
  const reason = new Error('预览等待结束')
  lifetime.abort(reason)
  connected.resolve(originalIdentity)
  await expect(pending).rejects.toBe(reason)
  expect(request).not.toHaveBeenCalled()
})

test('发送后取消只释放当前预览的 RPC 等待', async () => {
  const sent = Promise.withResolvers<void>()
  request.mockImplementationOnce((_method, _target, { signal }) => {
    sent.resolve()
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      })
    })
  })
  const lifetime = new AbortController()
  const pending = createHarnessWorkspaceTaskClient().readResult(
    target,
    lifetime.signal,
  )
  await sent.promise
  expect(request.mock.calls[0]?.slice(0, 2)).toEqual([
    'workspace/read/result',
    target,
  ])
  const reason = new Error('撤权时关闭预览')
  lifetime.abort(reason)
  await expect(pending).rejects.toBe(reason)
  expect(request).toHaveBeenCalledTimes(1)
})

test('并发使用同一连接只报告一次断线，换票后可查询授予，主动关闭释放监听', async () => {
  const disconnected = mock(() => {})
  const current = createHarnessWorkspaceTaskClient(disconnected)
  const deadline = AbortSignal.timeout(1_000)
  request
    .mockResolvedValueOnce({ workspaceId })
    .mockResolvedValueOnce({ workspaceId })
    .mockResolvedValueOnce({ workspaceId })
  await Promise.all([
    current.readCurrentGrant(deadline),
    current.readCurrentGrant(deadline),
  ])
  expect(current.receiptBinding).toEqual({
    hostEpoch: saved.hostEpoch,
    profileId: saved.profileId,
    subjectId: saved.subjectId,
  })
  connection.abort()
  expect(disconnected).toHaveBeenCalledTimes(1)
  expect(current.connectionSignal).toBeUndefined()
  connection = new AbortController()
  expect(await current.readCurrentGrant(deadline)).toBe(workspaceId)
  expect(current.connectionSignal).toBe(connection.signal)
  current.close()
  expect(disconnected).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
})

test.each(['grant', 'preview'] as const)(
  '断线后丢弃旧连接的迟到 %s 回执',
  async (kind) => {
    const current = createHarnessWorkspaceTaskClient()
    const deadline = AbortSignal.timeout(1_000)
    const sent = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<unknown>()
    request.mockImplementationOnce(() => {
      sent.resolve()
      return reply.promise
    })
    const pending =
      kind === 'grant'
        ? current.readCurrentGrant(deadline)
        : current.readResult(target, deadline, saved)
    await sent.promise
    const lost = new Error('连接已断开')
    connection.abort(lost)
    connection = new AbortController()
    request.mockResolvedValueOnce({ workspaceId })
    expect(await current.readCurrentGrant(deadline)).toBe(workspaceId)
    reply.resolve(kind === 'grant' ? { workspaceId: null } : preview)
    await expect(pending).rejects.toBe(lost)
    expect(current.connectionSignal).toBe(connection.signal)
  },
)

test('断线期间完成的待核对写入不会在后继连接发送提交', async () => {
  const current = createHarnessWorkspaceTaskClient()
  const previous = connection
  const stored = Promise.withResolvers<void>()
  const storing = Promise.withResolvers<void>()
  request
    .mockResolvedValueOnce({ workspaceId })
    .mockResolvedValueOnce({ workspaceId })
  const deadline = AbortSignal.timeout(1_000)
  await current.readCurrentGrant(deadline)
  setItem.mockImplementationOnce(async (key, value) => {
    storing.resolve()
    await stored.promise
    session.set(key, value)
  })
  const original = prepareTask()
  const pending = current.submit(original, previous.signal)
  await storing.promise
  const lost = new Error('已断线')
  previous.abort(lost)
  connection = new AbortController()
  await current.readCurrentGrant(deadline)
  stored.resolve()
  await expect(pending).rejects.toBe(lost)
  expect(await readPendingHarnessWorkspaceAdmissions()).toMatchObject([
    { request: original },
  ])
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'workspace/read/grant/current',
    'workspace/read/grant/current',
  ])
})

test.each(['profileId', 'subjectId', 'hostEpoch'] as const)(
  '换票后的 %s 变化时本页原接纳查询发送零 RPC',
  async (key) => {
    const original = seedPending()
    await expect(
      createHarnessWorkspaceTaskClient().readAdmission(
        original,
        AbortSignal.timeout(1_000),
        { ...saved, [key]: 'another-origin' },
      ),
    ).rejects.toThrow('上次读取不属于当前会话')
    expect(request).not.toHaveBeenCalled()
    expect(await readPendingHarnessWorkspaceAdmissions()).toMatchObject([
      { request: original },
    ])
  },
)

test('恢复后换票按原 Turn 预览，正文仅交给调用方', async () => {
  getItem.mockResolvedValueOnce(saved)
  request
    .mockResolvedValueOnce({
      turn: { ...receipt, status: 'completed' },
      throughSeq: 4,
    })
    .mockResolvedValueOnce(preview)
  const current = createHarnessWorkspaceTaskClient()
  const signal = AbortSignal.timeout(1_000)
  expect(await current.restoreRecentTask(signal)).toEqual({
    saved,
    status: 'completed',
    throughSeq: 4,
  })
  connect.mockImplementationOnce(async () => {
    initialization = {
      ...originalIdentity,
      session: { ...originalIdentity.session, connectionId: 'preview-socket' },
    }
    return initialization
  })
  expect(await current.readResult(receipt, signal, saved)).toEqual(preview)
  expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ['turn/read', target],
    ['workspace/read/result', target],
  ])
  expect(setItem).not.toHaveBeenCalled()
})

test.each(['profileId', 'subjectId', 'hostEpoch'] as const)(
  '预览连接的 %s 不匹配时发送零 RPC',
  async (key) => {
    await expect(
      createHarnessWorkspaceTaskClient().readResult(
        target,
        AbortSignal.timeout(1_000),
        { ...saved, [key]: 'foreign' },
      ),
    ).rejects.toThrow('上次读取不属于当前会话')
    expect(request).not.toHaveBeenCalled()
  },
)

test.each([{ threadId: 'foreign' }, { turnId: 'foreign' }])(
  '丢弃目标不符的预览 %p',
  async (fields) => {
    request.mockResolvedValueOnce({ ...preview, ...fields })
    await expect(
      createHarnessWorkspaceTaskClient().readResult(
        target,
        AbortSignal.timeout(1_000),
        saved,
      ),
    ).rejects.toThrow('预览与原任务不匹配')
  },
)

test.each(['cancelled', 'rebound'] as const)(
  '丢弃本地等待结束或 Host 代变更后的迟到预览 %s',
  async (mode) => {
    const started = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<unknown>()
    request.mockImplementationOnce(() => {
      started.resolve()
      return reply.promise
    })
    const lifetime = new AbortController()
    const pending = createHarnessWorkspaceTaskClient().readResult(
      target,
      lifetime.signal,
      saved,
    )
    await started.promise
    if (mode === 'cancelled') lifetime.abort(new Error('撤权时关闭预览'))
    else initialization = { ...originalIdentity, hostEpoch: 'new host' }
    reply.resolve(preview)
    await expect(pending).rejects.toThrow(
      mode === 'cancelled' ? '撤权时关闭预览' : '上次读取不属于当前会话',
    )
    expect(request).toHaveBeenCalledTimes(1)
  },
)

test('提交前保存完整原请求，确认后提升回执并清理原记录', async () => {
  const original = prepareTask()
  request.mockImplementationOnce(async () => {
    expect(await readPendingHarnessWorkspaceAdmissions()).toMatchObject([
      { request: original },
    ])
    return receipt
  })
  const current = createHarnessWorkspaceTaskClient()
  expect(await current.submit(original)).toEqual(receipt)
  expect(request.mock.calls[0]?.slice(0, 2)).toEqual([
    'workspace/read/start',
    original,
  ])
  expect(await readRecentHarnessWorkspaceReceipt()).toEqual(saved)
  expect(session.has(pendingKey)).toBe(false)
})

test('无法保存待核对项时仍返回当前页的确认回执', async () => {
  request.mockResolvedValueOnce(receipt)
  setItem.mockRejectedValueOnce(new Error('session write failed'))
  expect(
    await createHarnessWorkspaceTaskClient().submit(prepareTask()),
  ).toEqual(receipt)
  expect(request).toHaveBeenCalledTimes(1)
})

test('未知接纳结果不覆盖上一条确认回执', async () => {
  const lost = new Error('lost original response')
  request.mockRejectedValueOnce(lost)
  const current = createHarnessWorkspaceTaskClient()
  const original = prepareTask()
  session.set(receiptKey, saved)
  await expect(current.submit(original)).rejects.toBe(lost)
  expect(request).toHaveBeenCalledTimes(1)
  expect(await readRecentHarnessWorkspaceReceipt()).toEqual(saved)
  expect(await readPendingHarnessWorkspaceAdmissions()).toMatchObject([
    { request: original },
  ])
})

test.each([null, observedRunning, observedCompleted])(
  '本页只读核对原回执及其快照 (%p)',
  async (snapshot) => {
    request.mockResolvedValueOnce({ receipt: snapshot ? receipt : null })
    if (snapshot) request.mockResolvedValueOnce(snapshot)
    const original = seedPending()
    const current = createHarnessWorkspaceTaskClient()
    const lifetime = new AbortController()
    expect(await current.readAdmission(original, lifetime.signal)).toEqual(
      snapshot && {
        saved,
        status: snapshot.turn.status,
        throughSeq: snapshot.throughSeq,
        ...(snapshot.turn.status === 'running' && {
          observation: {
            connection: connection.signal,
            afterSeq: snapshot.throughSeq,
          },
        }),
      },
    )
    expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['workspace/read/admission', original],
      ...(snapshot ? [['turn/read', target]] : []),
    ])
    expect(subscribeThread).not.toHaveBeenCalled()
    if (snapshot) {
      expect(await readRecentHarnessWorkspaceReceipt()).toEqual(saved)
      expect(await readPendingHarnessWorkspaceAdmissions()).toEqual([])
    } else {
      expect(setItem).not.toHaveBeenCalled()
      expect(await readPendingHarnessWorkspaceAdmissions()).toMatchObject([
        { request: original },
      ])
    }
  },
)

test('关闭核对等待时丢弃迟到回执，仅发出只读请求', async () => {
  const started = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<{ receipt: typeof receipt }>()
  request.mockImplementationOnce(() => {
    started.resolve()
    return reply.promise
  })
  const original = prepareTask()
  const current = createHarnessWorkspaceTaskClient()
  const lifetime = new AbortController()
  const pending = current.readAdmission(original, lifetime.signal)
  await started.promise
  const closed = new Error('页面已关闭')
  lifetime.abort(closed)
  reply.resolve({ receipt })
  await expect(pending).rejects.toBe(closed)
  expect(request).toHaveBeenCalledTimes(1)
  expect(setItem).not.toHaveBeenCalled()
})

test('新连接只读取同一原 Turn，状态取自服务端快照', async () => {
  getItem.mockResolvedValueOnce(saved)
  request.mockResolvedValueOnce({
    turn: { ...receipt, status: 'completed' },
    throughSeq: 4,
  })
  const current = createHarnessWorkspaceTaskClient()
  expect(await current.restoreRecentTask(new AbortController().signal)).toEqual(
    {
      saved,
      status: 'completed',
      throughSeq: 4,
    },
  )
  expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ['turn/read', target],
  ])
  expect(subscribeThread).not.toHaveBeenCalled()
  expect(setItem).not.toHaveBeenCalled()
})

test('旧格式回执恢复在途状态后仍可显式取消原 Turn', async () => {
  const { workspaceId: _workspaceId, ...legacy } = saved
  const interruption = {
    ...target,
    status: 'cancelling' as const,
    throughSeq: 3,
  }
  getItem.mockResolvedValueOnce(legacy)
  request
    .mockResolvedValueOnce({
      turn: { ...receipt, status: 'running' },
      throughSeq: 3,
    })
    .mockResolvedValueOnce(interruption)
  const current = createHarnessWorkspaceTaskClient()
  const restored = await current.restoreRecentTask(AbortSignal.timeout(1_000))
  if (!restored) throw new Error('未能接续旧回执')
  expect(restored).toEqual({
    saved: legacy,
    status: 'running',
    throughSeq: 3,
    observation: { connection: connection.signal, afterSeq: 3 },
  })
  expect(await current.interrupt(restored.saved)).toEqual(interruption)
  expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ['turn/read', target],
    ['turn/interrupt', target],
  ])
})

test.each([
  'recent',
  'pending-admission',
  'pending-interrupt',
  'same-page-admission',
] as const)(
  '从 %s 恢复的快照水位跳过已有事件，并回补原 Turn 结算',
  async (entry) => {
    const page = new AbortController()
    const original =
      entry === 'pending-admission'
        ? seedPending()
        : entry === 'same-page-admission'
          ? prepareTask()
          : undefined
    const attempt =
      entry === 'pending-interrupt'
        ? { attemptId: crypto.randomUUID(), target: saved }
        : undefined
    if (original) request.mockResolvedValueOnce({ receipt })
    if (attempt) session.set(interruptKey, attempt)
    if (entry === 'recent') getItem.mockResolvedValueOnce(saved)
    if (entry === 'same-page-admission')
      getItem.mockRejectedValueOnce(new Error('会话存储不可用'))
    request
      .mockResolvedValueOnce(observedRunning)
      .mockResolvedValueOnce(observedCompleted)
    const current = createHarnessWorkspaceTaskClient()
    let recovered: Awaited<ReturnType<typeof current.restorePendingAdmission>>
    if (attempt)
      recovered = await current.restorePendingInterrupt(
        attempt.attemptId,
        page.signal,
      )
    else if (entry === 'pending-admission')
      recovered = await current.restorePendingAdmission(
        await selectedAdmission(),
        page.signal,
      )
    else if (original)
      recovered = await current.readAdmission(original, page.signal, saved)
    else recovered = await current.restoreRecentTask(page.signal)
    if (recovered && 'pending' in recovered) throw new Error('缺少原接纳回执')
    if (!recovered?.observation) throw new Error('缺少恢复后的原连接水位')
    expect(recovered.observation).toEqual({
      connection: connection.signal,
      afterSeq: observedRunning.throughSeq,
    })
    if (attempt) {
      expect(recovered.cancelCheck).toEqual({
        attemptId: attempt.attemptId,
        checked: true,
      })
      expect(await readPendingHarnessWorkspaceInterrupts()).toEqual([attempt])
    }
    const restoreCalls = [
      ...(original ? [['workspace/read/admission', original]] : []),
      ['turn/read', target],
    ]
    expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual(
      restoreCalls,
    )
    expect(subscribeThread).not.toHaveBeenCalled()
    if (entry === 'same-page-admission') expect(setItem).not.toHaveBeenCalled()
    const updated = Promise.withResolvers<TurnReadResult>()
    try {
      await current.observeTurn(
        recovered.saved,
        recovered.observation,
        page.signal,
        updated.resolve,
        () => updated.reject(new Error('观察原 Turn 失败')),
      )
      expect(subscribeThread).toHaveBeenCalledWith(
        { threadId: target.threadId, afterSeq: observedRunning.throughSeq },
        { applyEvent: expect.any(Function) },
      )
      const consumer = subscribeThread.mock.calls[0]?.[1]
      if (!consumer) throw new Error('缺少已恢复的观察者')
      await consumer.applyEvent(
        observedEvent(
          HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STARTED,
          observedRunning,
        ),
      )
      expect(request).toHaveBeenCalledTimes(restoreCalls.length)
      await consumer.applyEvent(
        observedEvent(
          HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED,
          observedCompleted,
        ),
      )
      expect(await updated.promise).toEqual(observedCompleted)
      expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
        ...restoreCalls,
        ['turn/read', target],
      ])
      expect(unsubscribe).toHaveBeenCalledTimes(1)
      if (attempt)
        expect(await readPendingHarnessWorkspaceInterrupts()).toEqual([])
    } finally {
      page.abort()
      current.close()
    }
  },
)

test('同一 Host 换票后不会使用原连接返回的快照建立新订阅', async () => {
  const page = new AbortController()
  getItem.mockResolvedValueOnce(saved)
  request.mockResolvedValueOnce(observedRunning)
  const current = createHarnessWorkspaceTaskClient()
  const recovered = await current.restoreRecentTask(page.signal)
  if (!recovered?.observation) throw new Error('缺少恢复后的原连接水位')
  connection.abort()
  connection = new AbortController()
  connect.mockImplementationOnce(async () => {
    initialization = {
      ...originalIdentity,
      session: { ...originalIdentity.session, connectionId: 'replacement' },
    }
    return initialization
  })
  request.mockResolvedValueOnce({ workspaceId })
  await current.readCurrentGrant(page.signal)
  await expect(
    current.observeTurn(
      recovered.saved,
      recovered.observation,
      page.signal,
      () => {},
      () => {},
    ),
  ).rejects.toThrow('工作区签名连接已更换')
  expect(subscribeThread).not.toHaveBeenCalled()
})

test.each(['profileId', 'subjectId', 'hostEpoch'] as const)(
  '同代接续时拒绝失配的 %s，并且不发送任务 RPC',
  async (field) => {
    const foreign = { ...saved, [field]: 'foreign' }
    getItem.mockResolvedValueOnce(foreign)
    const current = createHarnessWorkspaceTaskClient()
    await expect(
      current.restoreRecentTask(new AbortController().signal),
    ).rejects.toThrow('上次读取不属于当前会话')
    await expect(
      current.queryOriginalTask(foreign, AbortSignal.timeout(1_000)),
    ).rejects.toThrow('上次读取不属于当前会话')
    expect(request).not.toHaveBeenCalled()
  },
)

test.each([
  { threadId: 'other' },
  { turnId: 'other' },
  { acceptedSeq: receipt.acceptedSeq + 1 },
])('拒绝不匹配的回执快照 %p', async (fields) => {
  getItem.mockResolvedValueOnce(saved)
  request.mockResolvedValueOnce({ turn: { ...receipt, ...fields } })
  const current = createHarnessWorkspaceTaskClient()
  await expect(
    current.restoreRecentTask(new AbortController().signal),
  ).rejects.toThrow('接纳回执与原任务不匹配')
  expect(request).toHaveBeenCalledTimes(1)
})

test('收到迟到查询前已离开页面，取消只放弃恢复', async () => {
  const arrived = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<unknown>()
  getItem.mockResolvedValueOnce(saved)
  request.mockImplementationOnce(() => {
    arrived.resolve()
    return reply.promise
  })
  const lifetime = new AbortController()
  const current = createHarnessWorkspaceTaskClient()
  const pending = current.restoreRecentTask(lifetime.signal)
  await arrived.promise
  const reason = new Error('页面已关闭')
  lifetime.abort(reason)
  reply.resolve({ turn: receipt })
  await expect(pending).rejects.toBe(reason)
  expect(request).toHaveBeenCalledTimes(1)
})

test('恢复后换了 Host 代，后续观察和显式取消都拒绝旧绑定', async () => {
  getItem.mockResolvedValueOnce(saved)
  request.mockResolvedValueOnce({ turn: { ...receipt, status: 'running' } })
  const current = createHarnessWorkspaceTaskClient()
  const lifetime = new AbortController()
  await current.restoreRecentTask(lifetime.signal)

  const another = { ...originalIdentity, hostEpoch: 'new-host' }
  initialization = another
  await expect(
    current.readRestoredTask(saved, lifetime.signal),
  ).rejects.toThrow('上次读取不属于当前会话')
  connect.mockResolvedValueOnce(another)
  await expect(current.interrupt(saved)).rejects.toThrow(
    '上次读取不属于当前会话',
  )
  expect(request).toHaveBeenCalledTimes(1)
})

test('新页面换票后仅查询原接纳和状态，已确认的原回执进入最近任务', async () => {
  const original = seedPending()
  connect.mockImplementationOnce(async () => {
    initialization = {
      ...originalIdentity,
      session: { ...originalIdentity.session, connectionId: 'replacement' },
    }
    return initialization
  })
  request.mockResolvedValueOnce({ receipt }).mockResolvedValueOnce({
    turn: { ...receipt, status: 'completed' },
    throughSeq: 4,
  })
  expect(
    await createHarnessWorkspaceTaskClient().restorePendingAdmission(
      await selectedAdmission(),
      AbortSignal.timeout(1_000),
    ),
  ).toEqual({ saved, status: 'completed', throughSeq: 4 })
  expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ['workspace/read/admission', original],
    ['turn/read', target],
  ])
  expect(await readRecentHarnessWorkspaceReceipt()).toEqual(saved)
  expect(session.has(pendingKey)).toBe(false)
  expect(subscribeThread).not.toHaveBeenCalled()
})

test('重开查空只发只读 RPC，并保留原记录供再次核对', async () => {
  const original = seedPending()
  const selection = await selectedAdmission()
  request.mockResolvedValueOnce({ receipt: null })
  expect(
    await createHarnessWorkspaceTaskClient().restorePendingAdmission(
      selection,
      AbortSignal.timeout(1_000),
    ),
  ).toEqual({
    pending: selection,
    binding: {
      hostEpoch: saved.hostEpoch,
      profileId: saved.profileId,
      subjectId: saved.subjectId,
    },
  })
  expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ['workspace/read/admission', original],
  ])
  expect(await readPendingHarnessWorkspaceAdmissions()).toMatchObject([
    { request: original },
  ])
  expect(setItem).not.toHaveBeenCalled()
  expect(subscribeThread).not.toHaveBeenCalled()
})

test('显式重试复用完整原请求，响应丢失后保留原登记供续查', async () => {
  const original = seedPending()
  const selection = await selectedAdmission()
  const lost = new Error('重试回执丢失')
  request
    .mockResolvedValueOnce({ workspaceId })
    .mockRejectedValueOnce(lost)
    .mockResolvedValueOnce({ workspaceId })
    .mockResolvedValueOnce(receipt)
  const reopened = createHarnessWorkspaceTaskClient()
  await expect(
    reopened.retryPendingAdmission(selection, connection.signal),
  ).rejects.toBe(lost)
  expect(await readPendingHarnessWorkspaceAdmissions()).toEqual([selection])
  expect(setItem).not.toHaveBeenCalled()
  expect(
    await reopened.retryPendingAdmission(selection, connection.signal),
  ).toEqual(receipt)
  expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ['workspace/read/grant/current', undefined],
    ['workspace/read/start', original],
    ['workspace/read/grant/current', undefined],
    ['workspace/read/start', original],
  ])
  expect(await readRecentHarnessWorkspaceReceipt()).toEqual(saved)
  expect(session.has(pendingKey)).toBe(false)
})

test.each([null, crypto.randomUUID()])(
  '重试时当前授予为 %p 则只读检查授权，保留原请求',
  async (workspaceId) => {
    seedPending()
    const selection = await selectedAdmission()
    request.mockResolvedValueOnce({ workspaceId })
    expect(
      await createHarnessWorkspaceTaskClient().retryPendingAdmission(
        selection,
        connection.signal,
      ),
    ).toBe('stale-grant')
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      'workspace/read/grant/current',
    ])
    expect(await readPendingHarnessWorkspaceAdmissions()).toEqual([selection])
    expect(setItem).not.toHaveBeenCalled()
  },
)

test.each(['profileId', 'subjectId', 'hostEpoch'] as const)(
  '原请求的 %s 与当前签名连接不符时重试发送零 RPC',
  async (field) => {
    seedPending(prepareTask(), { [field]: 'foreign' })
    const selection = await selectedAdmission()
    await expect(
      createHarnessWorkspaceTaskClient().retryPendingAdmission(
        selection,
        connection.signal,
      ),
    ).rejects.toThrow('上次读取不属于当前会话')
    expect(request).not.toHaveBeenCalled()
    expect(await readPendingHarnessWorkspaceAdmissions()).toEqual([selection])
  },
)

test('核对授予期间另一页先确认，重试只读原回执并保留较新的最近任务', async () => {
  const original = seedPending()
  const selection = await selectedAdmission()
  const recent = {
    ...saved,
    receipt: { ...receipt, threadId: 'newer-thread', turnId: 'newer-turn' },
  }
  request
    .mockImplementationOnce(async () => {
      session.set(receiptKey, recent)
      session.delete(pendingKey)
      return { workspaceId }
    })
    .mockResolvedValueOnce({ receipt })
  expect(
    await createHarnessWorkspaceTaskClient().retryPendingAdmission(
      selection,
      connection.signal,
    ),
  ).toEqual(receipt)
  expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ['workspace/read/grant/current', undefined],
    ['workspace/read/admission', original],
  ])
  expect(await readRecentHarnessWorkspaceReceipt()).toEqual(recent)
  expect(setItem).not.toHaveBeenCalled()
})

test('重试在授权查询时断线，不在后继连接发送原请求', async () => {
  seedPending()
  const selection = await selectedAdmission()
  const before = connection
  const lost = new Error('原签名连接断开')
  request.mockImplementationOnce(async () => {
    before.abort(lost)
    connection = new AbortController()
    return { workspaceId }
  })
  await expect(
    createHarnessWorkspaceTaskClient().retryPendingAdmission(
      selection,
      before.signal,
    ),
  ).rejects.toBe(lost)
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'workspace/read/grant/current',
  ])
  expect(await readPendingHarnessWorkspaceAdmissions()).toEqual([selection])
})

test('原连接上核验的重试回执在会话存储写入期间断线仍交给当前页', async () => {
  seedPending()
  const selection = await selectedAdmission()
  const before = connection
  request.mockResolvedValueOnce({ workspaceId }).mockResolvedValueOnce(receipt)
  setItem.mockImplementationOnce(async (key, value) => {
    before.abort(new Error('确认写入期间断线'))
    connection = new AbortController()
    session.set(key, value)
  })
  expect(
    await createHarnessWorkspaceTaskClient().retryPendingAdmission(
      selection,
      before.signal,
    ),
  ).toEqual(receipt)
  expect(await readRecentHarnessWorkspaceReceipt()).toEqual(saved)
  expect(session.has(pendingKey)).toBe(false)
})

test.each(['submit', 'read', 'retry'] as const)(
  '移除并重新登记后，原 %s 的迟到回执保留新记录',
  async (operation) => {
    const { hostEpoch, profileId, subjectId } = saved
    const binding = { hostEpoch, profileId, subjectId }
    const original = prepareTask()
    if (operation !== 'submit')
      await rememberPendingHarnessWorkspaceAdmission(binding, original)
    if (operation === 'retry') request.mockResolvedValueOnce({ workspaceId })
    const started = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<unknown>()
    request.mockImplementationOnce(() => {
      started.resolve()
      return reply.promise
    })
    const origin = createHarnessWorkspaceTaskClient()
    const pending =
      operation === 'submit'
        ? origin.submit(original, connection.signal)
        : operation === 'read'
          ? origin.readAdmission(original, connection.signal, binding)
          : origin.retryPendingAdmission(
              await selectedAdmission(),
              connection.signal,
            )
    await started.promise
    const removed = await selectedAdmission()
    expect(await dismissPendingHarnessWorkspaceAdmission(removed)).toBe(true)
    const admissionOrder = await rememberPendingHarnessWorkspaceAdmission(
      binding,
      original,
    )
    if (admissionOrder === undefined) throw new Error('缺少后继登记序号')
    expect(admissionOrder).toBeGreaterThan(removed.admissionOrder)
    if (operation === 'read') request.mockResolvedValueOnce(observedCompleted)
    reply.resolve(operation === 'read' ? { receipt } : receipt)

    expect(await pending).toEqual(
      operation === 'read'
        ? {
            saved,
            status: 'completed',
            throughSeq: observedCompleted.throughSeq,
          }
        : receipt,
    )
    expect(await readPendingHarnessWorkspaceAdmissions()).toEqual([
      { ...binding, request: original, admissionOrder },
    ])
    expect(await readRecentHarnessWorkspaceReceipt()).toBeNull()
  },
)

test('已移除的旧恢复入口只查原回执，不会重试重新登记的请求', async () => {
  const original = seedPending()
  const removed = await selectedAdmission()
  const { hostEpoch, profileId, subjectId } = removed
  expect(await dismissPendingHarnessWorkspaceAdmission(removed)).toBe(true)
  const admissionOrder = await rememberPendingHarnessWorkspaceAdmission(
    { hostEpoch, profileId, subjectId },
    original,
  )
  if (admissionOrder === undefined) throw new Error('缺少后继登记序号')
  request.mockResolvedValueOnce({ receipt: null })
  expect(
    await createHarnessWorkspaceTaskClient().retryPendingAdmission(
      removed,
      connection.signal,
    ),
  ).toBeNull()
  expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ['workspace/read/admission', original],
  ])
  expect(await readPendingHarnessWorkspaceAdmissions()).toEqual([
    { ...removed, admissionOrder },
  ])
})

test('另一个原请求确认后仍能换票核对较早的回执，旧入口结清后不改查', async () => {
  const first = prepareTask()
  const second = prepareHarnessWorkspaceRead({
    threadId: 'second-thread',
    workspaceId,
    path: 'second.txt',
  })
  const secondReceipt = {
    ...receipt,
    threadId: second.threadId,
    turnId: 'second-turn',
  }
  const lost = new Error('原接纳回执丢失')
  request.mockRejectedValueOnce(lost).mockResolvedValueOnce(secondReceipt)
  await expect(createHarnessWorkspaceTaskClient().submit(first)).rejects.toBe(
    lost,
  )
  const selection = await selectedAdmission()
  await createHarnessWorkspaceTaskClient().submit(second)
  expect(await readPendingHarnessWorkspaceAdmissions()).toEqual([selection])

  // 还有待核对的另一条记录时，旧入口也只能查询本次点击的原请求。
  const third = prepareTask()
  request.mockRejectedValueOnce(lost)
  await expect(createHarnessWorkspaceTaskClient().submit(third)).rejects.toBe(
    lost,
  )
  request.mockClear()
  request
    .mockResolvedValueOnce({ receipt })
    .mockResolvedValueOnce(observedRunning)
  const reopened = createHarnessWorkspaceTaskClient()
  const signal = AbortSignal.timeout(1_000)
  expect(await reopened.restorePendingAdmission(selection, signal)).toEqual({
    saved,
    status: 'running',
    throughSeq: observedRunning.throughSeq,
    observation: {
      connection: connection.signal,
      afterSeq: observedRunning.throughSeq,
    },
  })
  expect(await reopened.restorePendingAdmission(selection, signal)).toBeNull()
  expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ['workspace/read/admission', first],
    ['turn/read', target],
  ])
  expect(await readPendingHarnessWorkspaceAdmissions()).toMatchObject([
    { request: third },
  ])
  expect(await readRecentHarnessWorkspaceReceipt()).toEqual({
    ...saved,
    receipt: secondReceipt,
  })
})

test.each(['profileId', 'subjectId', 'hostEpoch'] as const)(
  '待核对记录的 %s 不符时发送零任务 RPC',
  async (field) => {
    seedPending(prepareTask(), { [field]: 'foreign' })
    await expect(
      createHarnessWorkspaceTaskClient().restorePendingAdmission(
        await selectedAdmission(),
        AbortSignal.timeout(1_000),
      ),
    ).rejects.toThrow('上次读取不属于当前会话')
    expect(request).not.toHaveBeenCalled()
  },
)

test('核对已接纳的原 Turn 失败后保留待核对记录', async () => {
  const original = seedPending()
  request
    .mockResolvedValueOnce({ receipt })
    .mockResolvedValueOnce({ turn: { ...receipt, acceptedSeq: 3 } })
  await expect(
    createHarnessWorkspaceTaskClient().restorePendingAdmission(
      await selectedAdmission(),
      AbortSignal.timeout(1_000),
    ),
  ).rejects.toThrow('接纳回执与原任务不匹配')
  expect(await readPendingHarnessWorkspaceAdmissions()).toMatchObject([
    { request: original },
  ])
  expect(setItem).not.toHaveBeenCalled()
})

test('新页面关闭时放弃迟到接纳回执，保留原输入', async () => {
  const original = seedPending()
  const started = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<unknown>()
  request.mockImplementationOnce(() => {
    started.resolve()
    return reply.promise
  })
  const lifetime = new AbortController()
  const pending = createHarnessWorkspaceTaskClient().restorePendingAdmission(
    await selectedAdmission(),
    lifetime.signal,
  )
  await started.promise
  lifetime.abort(new Error('页面关闭'))
  reply.resolve({ receipt })
  await expect(pending).rejects.toThrow('页面关闭')
  expect(request).toHaveBeenCalledTimes(1)
  expect(await readPendingHarnessWorkspaceAdmissions()).toMatchObject([
    { request: original },
  ])
})

test.each(['reopened', 'same-page'] as const)(
  '原连接关闭后丢弃 %s 接纳核对的迟到快照，保留原输入',
  async (entry) => {
    const original = seedPending()
    const started = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<TurnReadResult>()
    request.mockResolvedValueOnce({ receipt }).mockImplementationOnce(() => {
      started.resolve()
      return reply.promise
    })
    const page = new AbortController()
    const current = createHarnessWorkspaceTaskClient()
    const pending =
      entry === 'reopened'
        ? current.restorePendingAdmission(
            await selectedAdmission(),
            page.signal,
          )
        : current.readAdmission(original, page.signal, saved)
    await started.promise
    const disconnected = new Error('原签名连接断开')
    connection.abort(disconnected)
    connection = new AbortController()
    reply.resolve(observedRunning)
    await expect(pending).rejects.toBe(disconnected)
    expect(request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['workspace/read/admission', original],
      ['turn/read', target],
    ])
    expect(await readPendingHarnessWorkspaceAdmissions()).toMatchObject([
      { request: original },
    ])
    expect(setItem).not.toHaveBeenCalled()
    expect(subscribeThread).not.toHaveBeenCalled()
  },
)

test.each(['running', 'cancelling', 'completed'] as const)(
  '取消回执未知后按原绑定只读核对 %s',
  async (status) => {
    const lost = new Error('原连接断开')
    const current = createHarnessWorkspaceTaskClient()
    const snapshot = interruptSnapshot(status)
    request.mockImplementationOnce(async () => {
      connection.abort(lost)
      throw lost
    })
    await expect(current.interrupt(saved)).rejects.toBe(lost)
    connection = new AbortController()
    connect.mockImplementationOnce(async () => {
      initialization = {
        ...originalIdentity,
        session: {
          ...originalIdentity.session,
          connectionId: 'read-only-recovery',
        },
      }
      return initialization
    })
    request.mockResolvedValueOnce(snapshot)
    const resumed = await current.queryOriginalTask(
      saved,
      AbortSignal.timeout(1_000),
    )
    expect(resumed).toEqual({
      snapshot,
      connection: connection.signal,
      checked: false,
    })
    expect(
      request.mock.calls.map(([method, params]) => [method, params]),
    ).toEqual([
      ['turn/interrupt', target],
      ['turn/read', target],
    ])
    expect(setItem).toHaveBeenCalledTimes(1)
    expect(session.has(interruptKey)).toBe(status === 'running')
  },
)

test.each(['continue', 'check'] as const)(
  '本页 %s 续查在原连接结束后丢弃迟到快照',
  async (entry) => {
    const attempt = { attemptId: crypto.randomUUID(), target: saved }
    session.set(interruptKey, attempt)
    const arrived = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<TurnReadResult>()
    request.mockImplementationOnce(() => {
      arrived.resolve()
      return reply.promise
    })
    const current = createHarnessWorkspaceTaskClient()
    const page = new AbortController()
    const resumed =
      entry === 'check'
        ? current.checkOriginalInterrupt(saved, attempt.attemptId, page.signal)
        : current.queryOriginalTask(saved, page.signal)
    await arrived.promise
    const lost = new Error('取得原快照的连接已结束')
    connection.abort(lost)
    connection = new AbortController()
    // 同一页面已用新连接查询授予，旧快照仍绑定在已失效的信号上。
    request.mockResolvedValueOnce({ workspaceId })
    await current.readCurrentGrant(page.signal)
    reply.resolve(interruptSnapshot('cancelling'))
    await expect(resumed).rejects.toBe(lost)
    expect(await readPendingHarnessWorkspaceInterrupts()).toEqual([attempt])
    expect(subscribeThread).not.toHaveBeenCalled()
  },
)

test('取消点击的原连接失效后，新连接不能发送原取消', async () => {
  const current = createHarnessWorkspaceTaskClient()
  const original = connection.signal
  const lost = new Error('旧连接结束')
  connection.abort(lost)
  connection = new AbortController()
  await expect(current.interrupt(saved, original)).rejects.toBe(lost)
  expect(connect).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})

test('丢弃目标不符的取消回执', async () => {
  request.mockResolvedValueOnce({
    ...target,
    turnId: 'other-turn',
    status: 'cancelling',
    throughSeq: 3,
  })
  await expect(
    createHarnessWorkspaceTaskClient().interrupt(saved),
  ).rejects.toThrow('取消回执与原任务不匹配')
  expect(request).toHaveBeenCalledTimes(1)
  expect(await readPendingHarnessWorkspaceInterrupts()).toMatchObject([
    { target: saved },
  ])
})

test('等待保存取消记录时断线，旧点击零发送，重开按原 Turn 核对', async () => {
  const first = createHarnessWorkspaceTaskClient()
  const entered = Promise.withResolvers<void>()
  const written = Promise.withResolvers<void>()
  const lost = new Error('旧页关闭')
  setItem.mockImplementationOnce(async (key, value) => {
    entered.resolve()
    await written.promise
    session.set(key, value)
  })
  const cancelling = first.interrupt(saved, connection.signal)
  await entered.promise
  connection.abort(lost)
  written.resolve()
  await expect(cancelling).rejects.toBe(lost)
  expect(request).not.toHaveBeenCalled()
  expect(await readPendingHarnessWorkspaceInterrupts()).toMatchObject([
    { target: saved },
  ])

  connection = new AbortController()
  const reopened = createHarnessWorkspaceTaskClient()
  request.mockResolvedValueOnce(interruptSnapshot('running'))
  const [pending] = await readPendingHarnessWorkspaceInterrupts()
  if (!pending) throw new Error('缺少原取消记录')
  expect(
    await reopened.restorePendingInterrupt(
      pending.attemptId,
      AbortSignal.timeout(1_000),
    ),
  ).toEqual({
    saved,
    status: 'running',
    throughSeq: 4,
    observation: { connection: connection.signal, afterSeq: 4 },
    cancelCheck: { attemptId: pending.attemptId, checked: true },
  })
  expect(
    request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([['turn/read', target]])
  expect(session.has(interruptKey)).toBe(true)
})

/** 测试重开时只使用原接纳回执和 Core 已提交快照。 */
function interruptSnapshot(status: 'running' | 'cancelling' | 'completed') {
  return {
    turn: {
      ...receipt,
      status,
      clientRequestId: 'original',
      driver: 'tool-task',
      createdAt: 1,
      startedAt: 2,
      completedAt: status === 'completed' ? 3 : null,
      error: null,
    },
    throughSeq: 4,
  } as const
}

test('丢弃取消回执后，重开按原快照结清取消中记录并继续观察到终态', async () => {
  const first = createHarnessWorkspaceTaskClient()
  request.mockRejectedValueOnce(new Error('回执丢失'))
  await expect(first.interrupt(saved)).rejects.toThrow('回执丢失')
  const next = { ...saved, receipt: { ...receipt, turnId: 'next-turn' } }
  session.set(receiptKey, next)
  first.close()
  connection = new AbortController()
  const reopened = createHarnessWorkspaceTaskClient()
  request.mockResolvedValueOnce(interruptSnapshot('cancelling'))
  const [pending] = await readPendingHarnessWorkspaceInterrupts()
  if (!pending) throw new Error('缺少原取消记录')
  const page = new AbortController()
  const recovered = await reopened.restorePendingInterrupt(
    pending.attemptId,
    page.signal,
  )
  expect(recovered).toEqual({
    saved,
    status: 'cancelling',
    throughSeq: 4,
    observation: { connection: connection.signal, afterSeq: 4 },
  })
  if (!recovered?.observation) throw new Error('缺少等待原 Turn 退出的观察')
  expect(session.has(interruptKey)).toBe(false)
  const cancelled = {
    ...observedCompleted,
    turn: { ...observedCompleted.turn, status: 'cancelled' },
  } as const
  const updated = Promise.withResolvers<TurnReadResult>()
  request.mockResolvedValueOnce(cancelled)
  try {
    await reopened.observeTurn(
      recovered.saved,
      recovered.observation,
      page.signal,
      updated.resolve,
      () => updated.reject(new Error('观察原取消失败')),
    )
    expect(subscribeThread).toHaveBeenCalledWith(
      { threadId: target.threadId, afterSeq: 4 },
      { applyEvent: expect.any(Function) },
    )
    expect(unsubscribe).not.toHaveBeenCalled()
    const consumer = subscribeThread.mock.calls[0]?.[1]
    if (!consumer) throw new Error('缺少取消中观察者')
    await consumer.applyEvent(
      observedEvent(HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED, cancelled),
    )
    expect(await updated.promise).toEqual(cancelled)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  } finally {
    page.abort()
    reopened.close()
  }
  expect(
    request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([
    ['turn/interrupt', target],
    ['turn/read', target],
    ['turn/read', target],
  ])
  expect(session.get(receiptKey)).toEqual(next)
})

test('通过最近回执进入同一 Turn 时也核对原取消，后续快照收尾', async () => {
  session.set(receiptKey, saved)
  const first = createHarnessWorkspaceTaskClient()
  request.mockRejectedValueOnce(new Error('回执丢失'))
  await expect(first.interrupt(saved)).rejects.toThrow('回执丢失')
  const [pending] = await readPendingHarnessWorkspaceInterrupts()
  if (!pending) throw new Error('缺少原取消记录')
  const sibling = {
    attemptId: crypto.randomUUID(),
    target: { ...saved, receipt: { ...receipt, turnId: 'sibling-turn' } },
  }
  session.set(interruptKey, { entries: [sibling, pending] })
  first.close()
  connection = new AbortController()
  const reopened = createHarnessWorkspaceTaskClient()
  request.mockResolvedValueOnce(interruptSnapshot('running'))
  request.mockResolvedValueOnce(interruptSnapshot('completed'))
  const signal = AbortSignal.timeout(1_000)
  expect(await reopened.restoreRecentTask(signal)).toMatchObject({
    saved,
    cancelCheck: { attemptId: pending.attemptId, checked: true },
  })
  expect(session.has(interruptKey)).toBe(true)
  await reopened.readRestoredTask(saved, signal)
  expect(await readPendingHarnessWorkspaceInterrupts()).toEqual([sibling])
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'turn/interrupt',
    'turn/read',
    'turn/read',
  ])
})

test.each([
  { hostEpoch: 'next-host' },
  { profileId: 'other-profile' },
  { subjectId: 'other-subject' },
])('重开取消记录的原身份必须匹配 %o', async (fields) => {
  const attemptId = crypto.randomUUID()
  session.set(interruptKey, {
    attemptId,
    target: { ...saved, ...fields },
  })
  await expect(
    createHarnessWorkspaceTaskClient().restorePendingInterrupt(
      attemptId,
      AbortSignal.timeout(1_000),
    ),
  ).rejects.toThrow('上次读取不属于当前会话')
  expect(request).not.toHaveBeenCalled()
  expect(session.has(interruptKey)).toBe(true)
})

test.each(['replaced', 'cleared'] as const)(
  '握手期间共享槽已变化时，旧核对按钮发送零 Turn 请求 %s',
  async (change) => {
    const attemptId = crypto.randomUUID()
    const sibling = {
      attemptId: crypto.randomUUID(),
      target: { ...saved, receipt: { ...receipt, turnId: 'other-turn' } },
    }
    // 所选记录消失时，不得查询列表中的另一条或清理它。
    session.set(interruptKey, {
      entries: [sibling, { attemptId, target: saved }],
    })
    const connecting = Promise.withResolvers<void>()
    const connected = Promise.withResolvers<void>()
    connect.mockImplementationOnce(async () => {
      connecting.resolve()
      await connected.promise
      initialization = originalIdentity
      return originalIdentity
    })
    const restored = createHarnessWorkspaceTaskClient().restorePendingInterrupt(
      attemptId,
      AbortSignal.timeout(1_000),
    )
    await connecting.promise
    const entries =
      change === 'replaced'
        ? [{ attemptId: crypto.randomUUID(), target: saved }, sibling]
        : [sibling]
    session.set(interruptKey, { entries })
    connected.resolve()
    expect(await restored).toBeNull()
    expect(request).not.toHaveBeenCalled()
    expect(removeItem).not.toHaveBeenCalled()
    expect(session.get(interruptKey)).toEqual({ entries })
  },
)

test('原查询的迟到快照只显示原 Turn，保留其他页面写入的新尝试', async () => {
  const attemptId = crypto.randomUUID()
  session.set(interruptKey, { attemptId, target: saved })
  const arrived = Promise.withResolvers<void>()
  const snapshot = Promise.withResolvers<unknown>()
  request.mockImplementationOnce(() => {
    arrived.resolve()
    return snapshot.promise
  })
  const restored = createHarnessWorkspaceTaskClient().restorePendingInterrupt(
    attemptId,
    AbortSignal.timeout(1_000),
  )
  await arrived.promise
  const next = {
    attemptId: crypto.randomUUID(),
    target: saved,
  }
  session.set(interruptKey, next)
  snapshot.resolve(interruptSnapshot('completed'))
  expect(await restored).toEqual({ saved, status: 'completed', throughSeq: 4 })
  expect(
    request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([['turn/read', target]])
  expect(session.get(interruptKey)).toEqual(next)
  expect(removeItem).not.toHaveBeenCalled()
  expect(subscribeThread).not.toHaveBeenCalled()
})

test('原取消快照在断线后迟到，保留尝试且不建立观察', async () => {
  const attempt = { attemptId: crypto.randomUUID(), target: saved }
  session.set(interruptKey, attempt)
  const arrived = Promise.withResolvers<void>()
  const snapshot = Promise.withResolvers<TurnReadResult>()
  request.mockImplementationOnce(() => {
    arrived.resolve()
    return snapshot.promise
  })
  const current = createHarnessWorkspaceTaskClient()
  const restored = current.restorePendingInterrupt(
    attempt.attemptId,
    new AbortController().signal,
  )
  await arrived.promise
  const lost = new Error('取得原快照的签名连接已结束')
  connection.abort(lost)
  snapshot.resolve(interruptSnapshot('cancelling'))
  await expect(restored).rejects.toBe(lost)
  expect(await readPendingHarnessWorkspaceInterrupts()).toEqual([attempt])
  expect(subscribeThread).not.toHaveBeenCalled()
})

test('取消记录无法写入时，原连接仍能处理本次取消', async () => {
  setItem.mockRejectedValueOnce(new Error('会话存储不可用'))
  const result = { ...target, status: 'cancelling', throughSeq: 3 } as const
  request.mockResolvedValueOnce(result)
  const current = createHarnessWorkspaceTaskClient()
  expect(await current.interrupt(saved)).toEqual(result)
  expect(request).toHaveBeenCalledTimes(1)
  expect(session.has(interruptKey)).toBe(false)
})

test('原连接明确拒绝本次取消后只清理对应的待核对记录', async () => {
  const denied = new JsonRpcResponseError({
    code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
    message: '没有取消权限',
    data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED },
  })
  request.mockImplementationOnce(async () => {
    expect(await readPendingHarnessWorkspaceInterrupts()).toMatchObject([
      { target: saved },
    ])
    throw denied
  })
  await expect(
    createHarnessWorkspaceTaskClient().interrupt(saved),
  ).rejects.toBe(denied)
  expect(session.has(interruptKey)).toBe(false)
})

test('双页并发取消时只有锁内登记成功的一页发送原帧', async () => {
  const first = createHarnessWorkspaceTaskClient()
  const second = createHarnessWorkspaceTaskClient()
  const reply = Promise.withResolvers<unknown>()
  request.mockImplementationOnce(() => reply.promise)
  const attempts = [
    first.interrupt(saved, connection.signal),
    second.interrupt(saved, connection.signal),
  ]
  const deferred = await Promise.race(attempts)
  const [pending] = await readPendingHarnessWorkspaceInterrupts()
  if (!pending) throw new Error('缺少并发点击登记的原尝试')
  expect(pending.target).toEqual(saved)
  expect(deferred).toEqual({ pendingAttemptId: pending.attemptId })
  expect(
    request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([['turn/interrupt', target]])
  const confirmed = { ...target, status: 'cancelling', throughSeq: 3 } as const
  reply.resolve(confirmed)
  expect(await Promise.all(attempts)).toContainEqual(confirmed)
  expect(session.has(interruptKey)).toBe(false)
})

test('旧核对的迟到快照和未经核对的 ID 都不能放行新尝试', async () => {
  const old = { attemptId: crypto.randomUUID(), target: saved }
  session.set(interruptKey, old)
  const current = createHarnessWorkspaceTaskClient()
  const arrived = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<unknown>()
  request.mockImplementationOnce(() => {
    arrived.resolve()
    return reply.promise
  })
  const originalCheck = current.checkOriginalInterrupt(
    saved,
    old.attemptId,
    AbortSignal.timeout(1_000),
  )
  await arrived.promise
  const next = { attemptId: crypto.randomUUID(), target: saved }
  session.set(interruptKey, next)
  reply.resolve(interruptSnapshot('running'))
  expect(await originalCheck).toMatchObject({
    snapshot: { turn: { status: 'running' } },
    connection: connection.signal,
    checked: false,
  })
  for (const attemptId of [old.attemptId, next.attemptId]) {
    expect(
      await current.interrupt(saved, connection.signal, attemptId),
    ).toEqual({ pendingAttemptId: next.attemptId })
  }
  expect(request).toHaveBeenCalledTimes(1)
  expect(session.get(interruptKey)).toEqual(next)

  request.mockResolvedValueOnce(interruptSnapshot('running'))
  expect(
    await current.checkOriginalInterrupt(
      saved,
      next.attemptId,
      AbortSignal.timeout(1_000),
    ),
  ).toMatchObject({ checked: true })
  const confirmed = { ...target, status: 'cancelling', throughSeq: 5 } as const
  request.mockImplementationOnce(async () => {
    const [current] = await readPendingHarnessWorkspaceInterrupts()
    expect(current?.target).toEqual(saved)
    expect(current?.attemptId).not.toBe(next.attemptId)
    return confirmed
  })
  expect(
    await current.interrupt(saved, connection.signal, next.attemptId),
  ).toEqual(confirmed)
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'turn/read',
    'turn/read',
    'turn/interrupt',
  ])
})

test('跟踪页只按原回执合并共享尝试，并用原 Turn 快照清理', async () => {
  const other = {
    attemptId: crypto.randomUUID(),
    target: { ...saved, receipt: { ...receipt, turnId: 'different-turn' } },
  }
  session.set(interruptKey, other)
  const current = createHarnessWorkspaceTaskClient()
  expect(current.observePendingInterrupt([other], saved)).toBeNull()
  request.mockResolvedValueOnce(interruptSnapshot('completed'))
  await current.queryOriginalTask(saved, AbortSignal.timeout(1_000))
  expect(session.get(interruptKey)).toEqual(other)

  const exact = { attemptId: crypto.randomUUID(), target: saved }
  session.set(interruptKey, { entries: [other, exact] })
  expect(current.observePendingInterrupt([other, exact], saved)).toEqual(exact)
  request.mockResolvedValueOnce(interruptSnapshot('completed'))
  await current.queryOriginalTask(saved, AbortSignal.timeout(1_000))
  expect(await readPendingHarnessWorkspaceInterrupts()).toEqual([other])
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'turn/read',
    'turn/read',
  ])
})

test('原尝试消失后的已连接页面只读原 Turn，迟到快照保留后继尝试', async () => {
  const current = createHarnessWorkspaceTaskClient()
  request.mockResolvedValueOnce(interruptSnapshot('running'))
  await current.queryOriginalTask(saved, connection.signal)
  request.mockClear()
  connect.mockClear()
  const original = { attemptId: crypto.randomUUID(), target: saved }
  current.observePendingInterrupt([original], saved)
  expect(current.observePendingInterrupt([], saved)).toBeNull()
  const reply = Promise.withResolvers<unknown>()
  request.mockImplementationOnce(() => reply.promise)
  const reading = current.refreshPeerSettledInterrupt(
    saved,
    original.attemptId,
    connection.signal,
  )

  // 查询已发出后登记下一次尝试，回来时仍只可能清理原尝试。
  const replacement = { ...original, attemptId: crypto.randomUUID() }
  session.set(interruptKey, { entries: [replacement] })
  current.observePendingInterrupt([replacement], saved)
  reply.resolve(interruptSnapshot('completed'))

  expect(await reading).toEqual(interruptSnapshot('completed'))
  expect(await readPendingHarnessWorkspaceInterrupts()).toEqual([replacement])
  expect(connect).not.toHaveBeenCalled()
  expect(
    request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([['turn/read', target]])
})

test('本页已手动核对并清理原尝试时，迟到共享记录也不能触发补查', async () => {
  const current = createHarnessWorkspaceTaskClient()
  const original = { attemptId: crypto.randomUUID(), target: saved }
  session.set(interruptKey, original)
  current.observePendingInterrupt([original], saved)
  request.mockResolvedValueOnce(interruptSnapshot('completed'))
  await current.checkOriginalInterrupt(
    saved,
    original.attemptId,
    connection.signal,
  )
  expect(await readPendingHarnessWorkspaceInterrupts()).toEqual([])

  // 视图还没刷新时，旧存储读取可以先于实际清理通知到达。
  current.observePendingInterrupt([original], saved)
  expect(current.observePendingInterrupt([], saved)).toBeNull()
  expect(
    await current.refreshPeerSettledInterrupt(
      saved,
      original.attemptId,
      connection.signal,
    ),
  ).toBeNull()
  expect(
    request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([['turn/read', target]])
})

test('两次独立取消仍可防重，隐藏和移回后只读核对原 Turn，回执逐条清理', async () => {
  const first = createHarnessWorkspaceTaskClient()
  const second = createHarnessWorkspaceTaskClient()
  const observer = createHarnessWorkspaceTaskClient()
  const siblingTarget = { threadId: 'sibling-thread', turnId: 'sibling-turn' }
  const sibling = { ...saved, receipt: { ...receipt, ...siblingTarget } }
  const firstSent = Promise.withResolvers<void>()
  const secondSent = Promise.withResolvers<void>()
  const firstReply = Promise.withResolvers<unknown>()
  const secondReply = Promise.withResolvers<unknown>()
  request.mockImplementationOnce(() => {
    firstSent.resolve()
    return firstReply.promise
  })
  request.mockImplementationOnce(() => {
    secondSent.resolve()
    return secondReply.promise
  })
  const firstCancel = first.interrupt(saved, connection.signal)
  await firstSent.promise
  const secondCancel = second.interrupt(sibling, connection.signal)
  await secondSent.promise
  const [secondPending, firstPending] =
    await readPendingHarnessWorkspaceInterrupts()
  if (!firstPending || !secondPending) throw new Error('缺少并行待核对记录')
  expect([secondPending.target, firstPending.target]).toEqual([sibling, saved])

  // 隐藏入口只改变显示，原尝试仍阻止另一页重复发送取消。
  expect(
    await setPendingHarnessWorkspaceInterruptHidden(firstPending, true),
  ).toBe(true)
  expect(await observer.interrupt(saved, connection.signal)).toEqual({
    pendingAttemptId: firstPending.attemptId,
  })
  expect(
    await setPendingHarnessWorkspaceInterruptHidden(firstPending, false),
  ).toBe(true)
  expect(await observer.interrupt(saved, connection.signal)).toEqual({
    pendingAttemptId: firstPending.attemptId,
  })
  expect(request).toHaveBeenCalledTimes(2)

  request.mockResolvedValueOnce(interruptSnapshot('running'))
  const restored = await observer.restorePendingInterrupt(
    firstPending.attemptId,
    AbortSignal.timeout(1_000),
  )
  expect(restored).toMatchObject({
    saved,
    cancelCheck: { attemptId: firstPending.attemptId, checked: true },
  })
  secondReply.resolve({ ...siblingTarget, status: 'completed', throughSeq: 4 })
  await secondCancel
  expect(await readPendingHarnessWorkspaceInterrupts()).toEqual([firstPending])
  firstReply.resolve({ ...target, status: 'completed', throughSeq: 4 })
  await firstCancel
  expect(await readPendingHarnessWorkspaceInterrupts()).toEqual([])
  expect(
    request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([
    ['turn/interrupt', target],
    ['turn/interrupt', siblingTarget],
    ['turn/read', target],
  ])
})
