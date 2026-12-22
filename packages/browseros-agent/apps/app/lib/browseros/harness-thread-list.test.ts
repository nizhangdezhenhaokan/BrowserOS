import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  ThreadDirectorySession,
  ThreadHistoryObserver,
} from '@browseros/harness-client-ui/thread-history'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import type {
  Thread,
  ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'

const scope = { hostEpoch: 'host', profileId: 'profile', subjectId: 'subject' }
const binding = {
  capabilities: { transport: { subscriptions: true } },
  hostEpoch: scope.hostEpoch,
  session: {
    profileId: scope.profileId,
    subjectId: scope.subjectId,
    connectionId: 'one',
  },
}
const row: Thread = {
  threadId: 'original',
  profileId: scope.profileId,
  title: '仅供本次展示',
  driver: 'native-loop',
  agentDefinitionId: 'orchestrator',
  archived: false,
  origin: { type: 'root' },
  createdAt: 10,
  updatedAt: 12,
}
const page = { items: [row], nextCursor: 'opaque' }
const snapshot: ThreadSnapshot = {
  thread: row,
  activeTurnId: 'active',
  throughSeq: 5,
}
const target = {
  scope,
  threadId: row.threadId,
  driver: row.driver,
  agentDefinitionId: row.agentDefinitionId,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  archived: false,
}
const current = mock(async () => ({ incognito: false }))
const connect = mock(async () => binding)
const close = mock(() => {})
const request = mock(
  async (
    _method: string,
    _params: unknown,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => page,
)
const readThread = mock(
  async (
    _params: unknown,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => snapshot,
)
const historyPage = {
  profileId: scope.profileId,
  threadId: row.threadId,
  throughSeq: 4,
  items: [],
  nextCursor: null,
}
const readHistoryPage = mock(
  async (_params: unknown, _options: { signal: AbortSignal }) => historyPage,
)
let socket: AbortController
const create = mock(
  (_receive?: (notice: HarnessServerNotification) => void) => {
    socket = new AbortController()
    return {
      connect,
      close,
      request,
      readThread,
      readHistoryPage,
      connectionSignal: socket.signal,
    }
  },
)
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
mock.module('@wxt-dev/storage', () => ({ storage: {} }))
const { harnessThreadList: reader } = await import('./harness-thread-list')
const { harnessThreadHistory: historyReader } = await import(
  './harness-thread-history'
)
const { harnessThreadDirectory: directoryReader } = await import(
  './harness-thread-list-watch'
)
const saved = new Map<string, string>()
const options = () => ({
  signal: new AbortController().signal,
  reconnecting: mock(() => {}),
})
const globals = new Map(
  ['chrome', 'sessionStorage'].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]),
)
beforeEach(() => {
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { windows: { getCurrent: current } },
  })
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      setItem: (k: string, v: string) => saved.set(k, v),
      getItem: (k: string) => saved.get(k),
      removeItem: (k: string) => saved.delete(k),
    },
  })
})
afterEach(() => {
  for (const [name, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
  saved.clear()
  expect(close).toHaveBeenCalledTimes(create.mock.calls.length)
  mock.clearAllMocks()
})

test('签名目录仅发送归档、页大小及原游标，点查仅发送原 Thread，不提交身份、检索正文或执行动作', async () => {
  expect(await reader.page({ archived: false }, options())).toEqual({
    ...page,
    scope,
  })
  connect.mockResolvedValueOnce({
    ...binding,
    session: { ...binding.session, connectionId: 'renewed' },
  })
  request.mockResolvedValueOnce({ items: [], nextCursor: null })
  await reader.page({ archived: false, scope, cursor: 'opaque' }, options())
  expect(
    request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([
    ['thread/list', { limit: 16, archived: false }],
    ['thread/list', { limit: 16, archived: false, cursor: 'opaque' }],
  ])
  expect(await reader.select(target, options())).toEqual(snapshot)
  expect(readThread.mock.calls.map(([params]) => params)).toEqual([
    { threadId: row.threadId },
  ])
  expect(create).toHaveBeenCalledTimes(3)
})

test('旧 Host 的子委派和两类管理根线程不展示也不接受，不能伪装为顶层会话', async () => {
  const hidden: Thread[] = [
    {
      ...row,
      threadId: 'child',
      origin: {
        type: 'delegation',
        delegationId: 'd',
        parentThreadId: row.threadId,
      },
    },
    { ...row, threadId: 'read', agentDefinitionId: 'native-expert-task-read' },
    {
      ...row,
      threadId: 'cancel',
      agentDefinitionId: 'native-expert-task-control',
    },
  ]
  request.mockResolvedValueOnce({ ...page, items: [...hidden, row] })
  expect((await reader.page({ archived: false }, options())).items).toEqual([
    row,
  ])
  for (const thread of hidden) {
    readThread.mockResolvedValueOnce({ ...snapshot, thread })
    await expect(
      reader.select(
        {
          ...target,
          threadId: thread.threadId,
          agentDefinitionId: thread.agentDefinitionId,
        },
        options(),
      ),
    ).rejects.toThrow('invalid')
  }
})

test('跨 Profile、归档、重复、额外字段和超长页均拒绝整页，快照核对原 Thread 与不可变绑定', async () => {
  for (const items of [
    [{ ...row, profileId: 'foreign' }],
    [{ ...row, archived: true }],
    [row, row],
    [{ ...row, items: [] }],
    Array.from({ length: 17 }, (_, i) => ({ ...row, threadId: String(i) })),
  ]) {
    request.mockResolvedValueOnce({ ...page, items })
    await expect(reader.page({ archived: false }, options())).rejects.toThrow(
      'invalid',
    )
  }
  for (const patch of [
    { threadId: 'foreign' },
    { profileId: 'other' },
    { createdAt: 11 },
    { updatedAt: 11 },
    { archived: true },
    { driver: 'acp' },
    { agentDefinitionId: 'other' },
  ]) {
    readThread.mockResolvedValueOnce({
      ...snapshot,
      thread: { ...row, ...patch },
    })
    await expect(reader.select(target, options())).rejects.toThrow('invalid')
  }
  for (const patch of [{ throughSeq: 0 }, { items: [] }]) {
    readThread.mockResolvedValueOnce({ ...snapshot, ...patch })
    await expect(reader.select(target, options())).rejects.toThrow('invalid')
  }
  await expect(
    reader.select({ ...target, throughSeq: 6 }, options()),
  ).rejects.toThrow('invalid')
  const newer = {
    ...snapshot,
    throughSeq: 10,
    activeTurnId: null,
    thread: { ...row, title: '新标题', updatedAt: 15 },
  }
  readThread.mockResolvedValueOnce(newer)
  expect(await reader.select(target, options())).toEqual(newer)
})

test('换票切换 Profile、主体或 Host 时不向新连接发送旧标识和分页游标', async () => {
  for (const other of [
    { ...binding, hostEpoch: 'next' },
    { ...binding, session: { ...binding.session, profileId: 'other' } },
    { ...binding, session: { ...binding.session, subjectId: 'other' } },
  ]) {
    connect.mockResolvedValueOnce(other).mockResolvedValueOnce(other)
    await expect(
      reader.page({ scope, archived: false, cursor: 'opaque' }, options()),
    ).rejects.toThrow('changed')
    await expect(reader.select(target, options())).rejects.toThrow('changed')
  }
  current
    .mockResolvedValueOnce({ incognito: true })
    .mockRejectedValueOnce(new Error('closed'))
  await expect(reader.page({ archived: false }, options())).rejects.toThrow(
    'denied',
  )
  await expect(reader.select(target, options())).rejects.toThrow('denied')
  await expect(
    reader.select(target, { ...options(), signal: AbortSignal.abort() }),
  ).rejects.toThrow()
  expect(create).toHaveBeenCalledTimes(6)
  expect(request).not.toHaveBeenCalled()
  expect(readThread).not.toHaveBeenCalled()
})

test('断线只用新票核对原身份与请求，首屏重连也不能接管另一主体的结果', async () => {
  const opts = options()
  request.mockImplementationOnce(async () => {
    socket.abort()
    throw new Error('lost')
  })
  connect
    .mockResolvedValueOnce(binding)
    .mockResolvedValueOnce({ ...binding, hostEpoch: 'different' })
  await expect(reader.page({ archived: false }, opts)).rejects.toThrow(
    'changed',
  )
  expect(request).toHaveBeenCalledTimes(1)
  readThread.mockImplementationOnce(async () => {
    socket.abort()
    return snapshot
  })
  expect(await reader.select(target, opts)).toEqual(snapshot)
  expect(readThread.mock.calls.map(([params]) => params)).toEqual([
    { threadId: 'original' },
    { threadId: 'original' },
  ])
  expect(opts.reconnecting).toHaveBeenCalledTimes(2)
})

test('拒绝、版本不支持、无效目标、容量不足及卸载不重连，不泄露 Host 错误详情', async () => {
  const opts = options()
  const failure = (code: string) =>
    new JsonRpcResponseError({
      code: HARNESS_RPC_ERROR_CODE,
      message: 'private',
      data: { code, retryable: false },
    })
  for (const [error, reason] of [
    [failure(HARNESS_ERROR_CODES.PERMISSION_DENIED), 'denied'],
    [failure(HARNESS_ERROR_CODES.STALE_RESOURCE), 'stale'],
    [
      new JsonRpcResponseError({
        code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
        message: 'old',
      }),
      'unsupported',
    ],
  ] as const) {
    request.mockRejectedValueOnce(error)
    await expect(reader.page({ archived: false }, opts)).rejects.toThrow(reason)
  }
  connect.mockRejectedValueOnce(new Error('capacity'))
  await expect(reader.page({ archived: false }, opts)).rejects.toThrow(
    'capacity',
  )
  const lifetime = new AbortController()
  request.mockImplementationOnce(async () => {
    lifetime.abort()
    return page
  })
  await expect(
    reader.page({ archived: false }, { ...opts, signal: lifetime.signal }),
  ).rejects.toThrow()
  expect(create).toHaveBeenCalledTimes(5)
  expect(opts.reconnecting).not.toHaveBeenCalled()
})

test('只保存本面板的原身份与定位，损坏或附加正文的定位无效，禁用存储时仍可读取', async () => {
  reader.remember(target)
  expect(reader.recall()).toEqual(target)
  const [key] = saved.keys()
  assert(key)
  expect(JSON.parse(saved.get(key) ?? '')).toEqual(target)
  const ref = { turnId: 'A', throughSeq: 3 }
  const original = {
    ...target,
    turns: { last: ref, pending: [{ ...ref, turnId: 'earlier' }] },
  }
  reader.remember(original)
  expect(reader.recall()).toEqual(original)
  for (const value of [
    '{',
    JSON.stringify({ ...target, title: '泄露' }),
    JSON.stringify({
      ...target,
      turns: { last: { ...ref, status: 'running' } },
    }),
    JSON.stringify({ ...target, turns: { pending: Array(9).fill(ref) } }),
    JSON.stringify({ threadId: 'original' }),
  ]) {
    saved.set(key, value)
    expect(reader.recall()).toBeUndefined()
  }
  reader.remember(undefined)
  expect(saved.size).toBe(0)
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() {
      throw new Error('disabled')
    },
  })
  reader.remember(target)
  expect(reader.recall()).toBeUndefined()
  expect(await reader.select(target, options())).toEqual(snapshot)
})

test('未绑定身份的续页、Client 原线程归属异常和 RPC 结构错误都不能按断线重试', async () => {
  const opts = options()
  await expect(
    reader.page({ archived: false, cursor: 'foreign' }, opts),
  ).rejects.toThrow('invalid')
  expect(create).not.toHaveBeenCalled()
  readThread.mockRejectedValueOnce(new Error('untrusted identity'))
  await expect(reader.select(target, opts)).rejects.toThrow('invalid')
  const { z } = await import('zod')
  request.mockImplementationOnce(async () => {
    socket.abort()
    throw new Error('invalid contract', { cause: new z.ZodError([]) })
  })
  await expect(reader.page({ archived: false }, opts)).rejects.toThrow(
    'invalid',
  )
  expect(opts.reconnecting).not.toHaveBeenCalled()
  expect(create).toHaveBeenCalledTimes(2)
})

const windowTarget = { scope, snapshot, throughSeq: 4 }
test('每次签名读取历史仅核对原 Thread 和固定快照的一页，不随新水位移动或写入正文', async () => {
  readThread.mockResolvedValueOnce({
    ...snapshot,
    throughSeq: 9,
    thread: { ...row, updatedAt: 42 },
  })
  const opts = options()
  expect(await historyReader.page(windowTarget, 'opaque', opts)).toEqual(
    historyPage,
  )
  expect(readThread.mock.calls[0]?.[0]).toEqual({ threadId: row.threadId })
  expect(readHistoryPage.mock.calls[0]?.[0]).toEqual({
    threadId: row.threadId,
    throughSeq: 4,
    limit: 8,
    cursor: 'opaque',
  })
  expect(readThread.mock.calls[0]?.[1].signal).toBe(
    readHistoryPage.mock.calls[0]?.[1].signal,
  )
  expect(request).not.toHaveBeenCalled()
  expect(saved.size).toBe(0)
})

test('历史请求不能使用越界水位、跨 Profile 快照、内部根、委派线程或已变化的会话', async () => {
  for (const invalid of [
    { ...windowTarget, throughSeq: 6 },
    { ...windowTarget, throughSeq: 0 },
    {
      ...windowTarget,
      snapshot: { ...snapshot, thread: { ...row, profileId: 'foreign' } },
    },
    {
      ...windowTarget,
      snapshot: {
        ...snapshot,
        thread: { ...row, agentDefinitionId: 'native-expert-task-read' },
      },
    },
    {
      ...windowTarget,
      snapshot: {
        ...snapshot,
        thread: {
          ...row,
          origin: {
            type: 'delegation' as const,
            delegationId: 'link',
            parentThreadId: 'parent',
          },
        },
      },
    },
  ])
    expect(() => historyReader.page(invalid, undefined, options())).toThrow(
      'invalid',
    )
  expect(create).not.toHaveBeenCalled()
  for (const wrong of [
    { ...snapshot, throughSeq: 4 },
    { ...snapshot, thread: { ...row, createdAt: 11 } },
    { ...snapshot, thread: { ...row, threadId: 'different' } },
    { ...snapshot, thread: { ...row, archived: true } },
  ]) {
    readThread.mockResolvedValueOnce(wrong)
    await expect(
      historyReader.page(windowTarget, 'opaque', options()),
    ).rejects.toThrow('invalid')
  }
  expect(readHistoryPage).not.toHaveBeenCalled()
})

test('历史续页断线复查原会话并按原游标重读，换票后身份变化阻止旧 ID 和游标发送', async () => {
  const opts = options()
  const drop = async () => {
    socket.abort()
    throw new Error('closed')
  }
  readHistoryPage.mockImplementationOnce(drop)
  expect(await historyReader.page(windowTarget, 'opaque', opts)).toEqual(
    historyPage,
  )
  expect(opts.reconnecting).toHaveBeenCalledTimes(1)
  expect(readThread).toHaveBeenCalledTimes(2)
  expect(readHistoryPage.mock.calls[1]?.[0]).toEqual(
    readHistoryPage.mock.calls[0]?.[0],
  )
  readHistoryPage.mockImplementationOnce(drop)
  connect
    .mockResolvedValueOnce(binding)
    .mockResolvedValueOnce({ ...binding, hostEpoch: 'new' })
  await expect(
    historyReader.page(windowTarget, 'opaque', opts),
  ).rejects.toThrow('changed')
  expect(readThread).toHaveBeenCalledTimes(3)
  expect(readHistoryPage).toHaveBeenCalledTimes(3)
  expect(create).toHaveBeenCalledTimes(4)
})

test('历史访问被拒、连接容量已满或核对期间退出不盲重试，不发其他 RPC', async () => {
  const opts = options()
  const denied = new JsonRpcResponseError({
    code: HARNESS_RPC_ERROR_CODE,
    message: 'private',
    data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
  })
  readThread.mockRejectedValueOnce(denied)
  await expect(
    historyReader.page(windowTarget, undefined, opts),
  ).rejects.toMatchObject({ reason: 'denied', resource: 'directory' })
  expect(readHistoryPage).not.toHaveBeenCalled()
  readHistoryPage.mockRejectedValueOnce(denied)
  await expect(
    historyReader.page(windowTarget, undefined, opts),
  ).rejects.toMatchObject({ reason: 'denied', resource: 'history' })
  connect.mockRejectedValueOnce(new Error('capacity'))
  await expect(
    historyReader.page(windowTarget, undefined, opts),
  ).rejects.toThrow('capacity')
  const stop = new AbortController()
  readThread.mockImplementationOnce(async () => {
    stop.abort()
    return snapshot
  })
  await expect(
    historyReader.page(windowTarget, undefined, {
      ...opts,
      signal: stop.signal,
    }),
  ).rejects.toThrow()
  expect(opts.reconnecting).not.toHaveBeenCalled()
  expect(readHistoryPage).toHaveBeenCalledTimes(1)
  expect(request).not.toHaveBeenCalled()
})

function observing() {
  const observe = historyReader.observe
  assert(observe)
  return observeConnection<Parameters<ThreadHistoryObserver['ready']>[0]>(
    (signal, events) => observe(windowTarget, signal, events),
  )
}

function observingDirectory() {
  const observe = directoryReader.observe
  assert(observe)
  return observeConnection<ThreadDirectorySession>((signal, events) =>
    observe(scope, signal, events),
  )
}

function observeConnection<T>(
  start: (
    signal: AbortSignal,
    events: Omit<ThreadHistoryObserver, 'ready'> & { ready(value: T): void },
  ) => Promise<void>,
) {
  const lifetime = new AbortController()
  const ready = Promise.withResolvers<T>()
  const events = {
    ready: mock(ready.resolve),
    changed: mock(() => {}),
    unavailable: mock(() => {}),
    reconnecting: mock(() => {}),
  }
  const result = start(lifetime.signal, events)
  const stop = async () => {
    lifetime.abort()
    await result
  }
  return {
    lifetime,
    events,
    result,
    stop,
    ready: Promise.race([ready.promise, result]),
  }
}
const notice = {
  jsonrpc: '2.0',
  method: 'history/changed',
  params: { status: 'changed' },
} as const

test('观察、原快照核对与固定水位分页共用一条签名连接，只消费该代变更提示', async () => {
  request.mockResolvedValueOnce({ status: 'watching' })
  const f = observing()
  try {
    const session = await f.ready
    assert(session?.watching)
    const notify = create.mock.calls[0]?.[0]
    assert(notify)
    notify(notice)
    expect(f.events.changed).toHaveBeenCalledTimes(1)
    expect(readThread).not.toHaveBeenCalled()
    const latest = await session.confirm(snapshot, session.signal)
    await session.page(
      { ...windowTarget, snapshot: latest },
      'opaque',
      options(),
    )
    await session.page(
      { ...windowTarget, snapshot: latest },
      undefined,
      options(),
    )
    expect(create).toHaveBeenCalledTimes(1)
    expect(request.mock.calls.map(([m, p]) => [m, p])).toEqual([
      ['history/watch', { threadId: 'original', throughSeq: 4 }],
    ])
    expect(readThread.mock.calls[0]?.[0]).toEqual({ threadId: 'original' })
    expect(readHistoryPage.mock.calls.map(([p]) => p)).toEqual([
      { threadId: 'original', throughSeq: 4, limit: 8, cursor: 'opaque' },
      { threadId: 'original', throughSeq: 4, limit: 8 },
    ])
    readThread.mockRejectedValueOnce(new Error('Harness Thread 身份不匹配'))
    await expect(session.confirm(latest, session.signal)).rejects.toMatchObject(
      { reason: 'invalid' },
    )
    readHistoryPage.mockRejectedValueOnce(new Error('Harness 历史分页游标重复'))
    await expect(
      session.page(windowTarget, 'opaque', options()),
    ).rejects.toMatchObject({ reason: 'invalid' })
    notify({ ...notice, params: { status: 'unavailable' } })
    expect(f.events.unavailable).toHaveBeenCalledTimes(1)
    f.lifetime.abort()
    expect(session.signal.aborted).toBe(true)
    notify(notice)
    expect(f.events.changed).toHaveBeenCalledTimes(1)
    expect(saved.size).toBe(0)
  } finally {
    await f.stop()
  }
})

test('换票重新观察，旧连接的迟到提示失效；主体切换时不把原会话交给新 Host', async () => {
  request
    .mockResolvedValueOnce({ status: 'watching' })
    .mockResolvedValueOnce({ status: 'watching' })
  const f = observing()
  const session = await f.ready
  assert(session)
  const notify = create.mock.calls[0]?.[0]
  assert(notify)
  const next = Promise.withResolvers<void>()
  f.events.ready.mockImplementationOnce(() => next.resolve())
  socket.abort()
  await next.promise
  notify(notice)
  expect(f.events.changed).not.toHaveBeenCalled()
  expect(session.signal.aborted).toBe(true)
  expect(f.events.reconnecting).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0]?.[1]).toEqual(request.mock.calls[1]?.[1])
  connect.mockResolvedValueOnce({
    ...binding,
    session: { ...binding.session, subjectId: 'different' },
  })
  socket.abort()
  await expect(f.result).rejects.toMatchObject({ reason: 'changed' })
  expect(connect).toHaveBeenCalledTimes(3)
  expect(request).toHaveBeenCalledTimes(2)
  expect(readHistoryPage).not.toHaveBeenCalled()
})

test('只有旧 Host 或未声明订阅能力进入手动模式，授权和容量错误不重连、不自动读正文', async () => {
  for (const enabled of [false, true]) {
    connect.mockResolvedValueOnce({
      ...binding,
      capabilities: { transport: { subscriptions: enabled } },
    })
    if (enabled)
      request.mockRejectedValueOnce(
        new JsonRpcResponseError({
          code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
          message: 'old',
        }),
      )
    const f = observing()
    const session = await f.ready
    assert(session)
    expect(session.watching).toBe(false)
    await f.stop()
  }
  expect(request).toHaveBeenCalledTimes(1)
  for (const code of [
    HARNESS_ERROR_CODES.PERMISSION_DENIED,
    HARNESS_ERROR_CODES.STALE_RESOURCE,
    HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
  ]) {
    request.mockRejectedValueOnce(
      new JsonRpcResponseError({
        code: HARNESS_RPC_ERROR_CODE,
        message: 'private',
        data: { code, retryable: false },
      }),
    )
    const f = observing()
    await expect(f.ready).rejects.toThrow()
    expect(f.events.reconnecting).not.toHaveBeenCalled()
    expect(f.events.ready).not.toHaveBeenCalled()
  }
  expect(request).toHaveBeenCalledTimes(4)
  expect(readThread).not.toHaveBeenCalled()
  expect(readHistoryPage).not.toHaveBeenCalled()
})

const directoryNotice = { ...notice, method: 'thread/list/changed' } as const

test('签名目录观察、两页读取和原选择核对复用一代连接，不串入正文提示或其他身份游标', async () => {
  request.mockResolvedValueOnce({ status: 'watching' })
  const f = observingDirectory()
  try {
    const session = await f.ready
    assert(session?.watching)
    const receive = create.mock.calls[0]?.[0]
    assert(receive)
    receive(notice)
    receive(directoryNotice)
    expect(f.events.changed).toHaveBeenCalledTimes(1)
    expect(await session.page({ archived: false }, options())).toEqual({
      scope,
      ...page,
    })
    request.mockResolvedValueOnce({ items: [], nextCursor: null })
    await session.page({ archived: false, scope, cursor: 'opaque' }, options())
    expect(await session.select(target, options())).toEqual(snapshot)
    await expect(
      session.page({ archived: false, cursor: 'opaque' }, options()),
    ).rejects.toMatchObject({ reason: 'invalid' })
    const other = { ...scope, profileId: 'foreign' }
    await expect(
      session.page(
        { archived: false, cursor: 'opaque', scope: other },
        options(),
      ),
    ).rejects.toMatchObject({ reason: 'changed' })
    await expect(
      session.select({ ...target, scope: other }, options()),
    ).rejects.toMatchObject({ reason: 'changed' })
    expect(
      request.mock.calls.map(([method, params]) => [method, params]),
    ).toEqual([
      ['thread/list/watch', {}],
      ['thread/list', { archived: false, limit: 16 }],
      ['thread/list', { archived: false, limit: 16, cursor: 'opaque' }],
    ])
    expect(readThread.mock.calls.map(([params]) => params)).toEqual([
      { threadId: row.threadId },
    ])
    receive({ ...directoryNotice, params: { status: 'unavailable' } })
    expect(f.events.unavailable).toHaveBeenCalledTimes(1)
    f.lifetime.abort()
    receive(directoryNotice)
    expect(session.signal.aborted).toBe(true)
    expect(f.events.changed).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(readHistoryPage).not.toHaveBeenCalled()
    expect(saved.size).toBe(0)
  } finally {
    await f.stop()
  }
})

test('换票只在原身份上重建目录观察，旧代的提示和续页均失效，Host 换代前不发送原定位', async () => {
  request
    .mockResolvedValueOnce({ status: 'watching' })
    .mockResolvedValueOnce({ status: 'watching' })
  const f = observingDirectory()
  const first = await f.ready
  assert(first)
  const previous = create.mock.calls[0]?.[0]
  assert(previous)
  const ready = Promise.withResolvers<ThreadDirectorySession>()
  f.events.ready.mockImplementationOnce(ready.resolve)
  socket.abort()
  const second = await ready.promise
  previous(directoryNotice)
  expect(f.events.changed).not.toHaveBeenCalled()
  await expect(
    first.page({ archived: false, scope, cursor: 'opaque' }, options()),
  ).rejects.toThrow()
  expect(second.signal.aborted).toBe(false)
  expect(f.events.reconnecting).toHaveBeenCalledTimes(1)
  connect.mockResolvedValueOnce({ ...binding, hostEpoch: 'next' })
  socket.abort()
  await expect(f.result).rejects.toMatchObject({ reason: 'changed' })
  expect(
    request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([
    ['thread/list/watch', {}],
    ['thread/list/watch', {}],
  ])
  expect(connect).toHaveBeenCalledTimes(3)
  expect(readThread).not.toHaveBeenCalled()
  expect(readHistoryPage).not.toHaveBeenCalled()
})

test('旧 Host 可手动读目录，拒绝观察和连接满时不改用其他身份、不占新连接', async () => {
  request.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
      message: 'old',
    }),
  )
  const manual = observingDirectory()
  const session = await manual.ready
  assert(session)
  expect(session.watching).toBe(false)
  await session.page({ archived: false }, options())
  await manual.stop()
  for (const code of [
    HARNESS_ERROR_CODES.PERMISSION_DENIED,
    HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
  ]) {
    request.mockRejectedValueOnce(
      new JsonRpcResponseError({
        code: HARNESS_RPC_ERROR_CODE,
        message: 'private',
        data: { code, retryable: false },
      }),
    )
    const f = observingDirectory()
    await expect(f.ready).rejects.toThrow()
    expect(f.events.ready).not.toHaveBeenCalled()
    expect(f.events.reconnecting).not.toHaveBeenCalled()
  }
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'thread/list/watch',
    'thread/list',
    'thread/list/watch',
    'thread/list/watch',
  ])
  expect(connect).toHaveBeenCalledTimes(3)
  expect(readThread).not.toHaveBeenCalled()
  expect(readHistoryPage).not.toHaveBeenCalled()
})

const originalTurn = { threadId: row.threadId, turnId: 'active', throughSeq: 4 }
const verifiedTurn = {
  ...originalTurn,
  throughSeq: 7,
  acceptedSeq: 2,
  status: 'completed',
  createdAt: 1,
  startedAt: 2,
  completedAt: 3,
} as const
for (const [name, open] of [
  ['目录', observingDirectory],
  ['历史', observing],
] as const) {
  test(`${name}原连接精确查询执行，不换票或回退到工作区，连接释放后不交付旧响应`, async () => {
    request
      .mockResolvedValueOnce({ status: 'watching' })
      .mockResolvedValueOnce(verifiedTurn)
    const f = open()
    try {
      const session = await f.ready
      assert(session?.readTurn)
      const signal = new AbortController().signal
      expect(await session.readTurn(originalTurn, signal)).toEqual(verifiedTurn)
      expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual([
        'thread/turn/read',
        originalTurn,
      ])
      for (const patch of [
        { threadId: 'other' },
        { turnId: 'b' },
        { throughSeq: 3 },
        { acceptedSeq: 5 },
        { error: null },
        { clientRequestId: 'secret' },
      ]) {
        request.mockResolvedValueOnce({ ...verifiedTurn, ...patch })
        await expect(session.readTurn(originalTurn, signal)).rejects.toThrow(
          'invalid',
        )
      }
      expect(connect).toHaveBeenCalledTimes(1)
      expect(
        request.mock.calls
          .slice(1)
          .every(([method]) => method === 'thread/turn/read'),
      ).toBe(true)
      const late = Promise.withResolvers<unknown>()
      request.mockImplementationOnce(() => late.promise)
      const response = session.readTurn(originalTurn, signal)
      await f.stop()
      late.resolve(verifiedTurn)
      await expect(response).rejects.toThrow()
      expect(saved.size).toBe(0)
    } finally {
      await f.stop()
    }
  })
}
test('历史连接只允许原 Thread，错误目标和撤权不能触发换票或改走正文权限', async () => {
  request.mockResolvedValueOnce({ status: 'watching' })
  const f = observing()
  try {
    const session = await f.ready
    assert(session?.readTurn)
    const signal = new AbortController().signal
    assert(session.locate)
    await expect(
      session.locate(
        { threadId: 'another', throughSeq: originalTurn.throughSeq },
        signal,
      ),
    ).rejects.toThrow('invalid')
    await expect(
      session.readTurn({ ...originalTurn, threadId: 'another' }, signal),
    ).rejects.toThrow('invalid')
    expect(request).toHaveBeenCalledTimes(1)
    request.mockRejectedValueOnce(
      new JsonRpcResponseError({
        code: HARNESS_RPC_ERROR_CODE,
        message: '无权限',
        data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
      }),
    )
    await expect(session.readTurn(originalTurn, signal)).rejects.toThrow(
      'denied',
    )
    expect(connect).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledTimes(2)
    expect(readHistoryPage).not.toHaveBeenCalled()
  } finally {
    await f.stop()
  }
})
