import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import { BrowserTurnStartParamsSchema } from '@browseros/harness-protocol/app/browser-turn'
import {
  HARNESS_ERROR_CODES,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'
import type { BrowserTabChoice } from './harness-browser-submit'

const tab = Object.freeze({
  id: 21,
  title: '私有标题',
  url: 'https://example.test/?secret',
})
const grantId = crypto.randomUUID()
type Grant = { grantId: string; expiresAt: number }
const grant = () => ({ grantId, expiresAt: Date.now() + 30000 })
const binding = { hostEpoch: 'host', profileId: 'profile', subjectId: 'user' }
const receipt = {
  threadId: 'original',
  turnId: 'root',
  acceptedSeq: 4,
  status: 'created' as const,
}
const key = 'session:harness.browser.recent-receipt'
const pendingKey = 'session:harness.browser.pending-admission'
const session = new Map<string, unknown>()
const write = mock(async (name: string, value: unknown) => {
  session.set(name, value)
})
const connect = mock(async () => ({
  hostEpoch: binding.hostEpoch,
  session: binding,
}))
const close = mock(() => {})
const rpc = mock(
  async (
    method: string,
    _params: unknown,
    _opts: { signal: AbortSignal },
  ): Promise<unknown> => {
    if (method === 'browser/turn/thread/create')
      return { thread: { threadId: receipt.threadId } }
    if (method === 'browser/turn/start') return receipt
    throw new Error('意外 RPC')
  },
)
const grantTab = mock((_id: number, done: (result?: Grant) => void) =>
  done(grant()),
)
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: () => ({ connect, close, request: rpc }),
}))
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem: async (name: string) => session.get(name),
    setItem: write,
    removeItem: async (name: string) => {
      session.delete(name)
    },
  },
}))
const { submitHarnessBrowserSummary } = await import('./harness-browser-submit')
const { readPendingBrowserAdmissions, dismissPendingBrowserAdmission } =
  await import('./harness-browser-pending-admission')
const original = new Map<string, PropertyDescriptor | undefined>()
function install(key: string, value: unknown) {
  original.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { configurable: true, value })
}
let selected: BrowserTabChoice | undefined
let page: AbortController
const submit = () => submitHarnessBrowserSummary(() => selected, page.signal)
const methods = () => rpc.mock.calls.map(([method]) => method)
const create = 'browser/turn/thread/create'
const start = 'browser/turn/start'
beforeEach(() => {
  page = new AbortController()
  selected = tab
  install('chrome', { browserOS: { grantHarnessBrowserSnapshot: grantTab } })
  install('navigator', {
    locks: {
      request(
        _key: string,
        options: LockOptions | (() => unknown),
        fn?: () => unknown,
      ) {
        return typeof options === 'function' ? options() : fn?.()
      },
    },
  })
})
afterEach(() => {
  for (const [key, value] of original) {
    if (value) Object.defineProperty(globalThis, key, value)
    else Reflect.deleteProperty(globalThis, key)
  }
  original.clear()
  session.clear()
  for (const fn of [grantTab, connect, close, rpc, write]) fn.mockClear()
})

test('在手势调用栈内只授权所选页，握手后提交固定原文，发布最小接纳回执', async () => {
  const result = submit()
  expect(grantTab).toHaveBeenCalledTimes(1)
  expect(grantTab.mock.calls[0]?.[0]).toBe(tab.id)
  expect(connect).not.toHaveBeenCalled()
  const response = await result
  if (response.status !== 'accepted') throw new Error('缺少接纳')
  expect(response.receipt).toEqual(receipt)
  expect(await response.publication).toBe('published')
  expect(methods()).toEqual([create, start])
  const request = rpc.mock.calls[1]?.[1]
  expect(request).toEqual({
    threadId: 'original',
    grantId,
    clientRequestId: expect.any(String),
    input: [{ type: 'text', text: '请根据当前页面的快照总结内容' }],
  })
  expect(session.get(key)).toEqual({ ...binding, receipt, admissionOrder: 1 })
  expect(session.has(pendingKey)).toBe(false)
  expect(close).toHaveBeenCalledTimes(1)
})

test.each([
  'none',
  'aborted',
  'denied',
  'expired',
  'reselected',
  'navigation',
] as const)('%s 不能借用旧授予创建 Thread', async (mode) => {
  if (mode === 'none') selected = undefined
  if (mode === 'aborted') page.abort()
  if (mode === 'denied') grantTab.mockImplementationOnce((_id, cb) => cb())
  if (mode === 'expired')
    grantTab.mockImplementationOnce((_id, cb) =>
      cb({ ...grant(), expiresAt: Date.now() - 1 }),
    )
  const pending = submit()
  if (mode === 'reselected') selected = { ...tab }
  if (mode === 'navigation') selected = undefined
  expect((await pending).status).toBe('rejected')
  expect(grantTab).toHaveBeenCalledTimes(
    mode === 'none' || mode === 'aborted' ? 0 : 1,
  )
  expect(connect).not.toHaveBeenCalled()
  expect(methods()).toEqual([])
  expect(session.size).toBe(0)
})

test('收起时不等待 Chromium 返回，迟到的成功授予也不取票', async () => {
  let reply: ((result?: Grant) => void) | undefined
  grantTab.mockImplementationOnce((_id, cb) => {
    reply = cb
  })
  const pending = submit()
  page.abort()
  expect((await pending).status).toBe('rejected')
  expect(reply).toBeDefined()
  reply?.(grant())
  await Promise.resolve()
  expect(connect).not.toHaveBeenCalled()
  expect(methods()).toEqual([])
  expect(session.size).toBe(0)
})

test('原生 API 同步抛错也不能创建 Thread', async () => {
  grantTab.mockImplementationOnce(() => {
    throw new Error('native API unavailable')
  })
  expect((await submit()).status).toBe('rejected')
  expect(connect).not.toHaveBeenCalled()
  expect(methods()).toEqual([])
})

test.each(['grant', 'connect', 'create', 'start'] as const)(
  '等待 %s 时卸载，丢弃迟到回执，不补投、不发布、不取消',
  async (stage) => {
    const ready = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    async function hold() {
      ready.resolve()
      await release.promise
    }
    if (stage === 'grant')
      grantTab.mockImplementationOnce((_id, cb) => {
        void hold().then(() => cb(grant()))
      })
    if (stage === 'connect')
      connect.mockImplementationOnce(async () => {
        await hold()
        return { hostEpoch: binding.hostEpoch, session: binding }
      })
    if (stage === 'start')
      rpc.mockResolvedValueOnce({ thread: { threadId: receipt.threadId } })
    if (stage === 'start' || stage === 'create')
      rpc.mockImplementationOnce(async () => {
        await hold()
        return stage === 'create'
          ? { thread: { threadId: receipt.threadId } }
          : receipt
      })
    const pending = submit()
    await ready.promise
    page.abort()
    release.resolve()
    const result = await pending
    expect(result.status).toBe(stage === 'start' ? 'unconfirmed' : 'rejected')
    expect(methods()).toEqual(
      stage === 'start' ? [create, start] : stage === 'create' ? [create] : [],
    )
    expect(session.has(key)).toBe(false)
    expect(session.has(pendingKey)).toBe(stage === 'start')
    expect(close).toHaveBeenCalledTimes(stage === 'grant' ? 0 : 1)
  },
)

test.each([pendingKey, key])(
  '排队等待 %s 时卸载撤回锁请求，不发送原请求',
  async (blocked) => {
    const entered = Promise.withResolvers<void>()
    const waiting = Promise.withResolvers<never>()
    Reflect.set(
      navigator.locks,
      'request',
      (name: string, options: LockOptions, run: () => unknown) => {
        if (name !== blocked) return run()
        options.signal?.addEventListener(
          'abort',
          () => waiting.reject(new Error('aborted')),
          { once: true },
        )
        entered.resolve()
        return waiting.promise
      },
    )
    const attempt = submit()
    await entered.promise
    page.abort()
    expect((await attempt).status).toBe('rejected')
    expect(methods()).toEqual([create])
    expect(close).toHaveBeenCalledTimes(1)
    expect(session.size).toBe(0)
  },
)

test.each(['navigation', 'unmount'] as const)(
  '登记期间 %s 使原授权失效，撤销本次登记且不发 start',
  async (mode) => {
    write
      .mockImplementationOnce(async (name, value) => {
        session.set(name, value)
      })
      .mockImplementationOnce(async (name, value) => {
        session.set(name, value)
        if (mode === 'navigation') selected = undefined
        else page.abort()
      })
    expect((await submit()).status).toBe('rejected')
    expect(write.mock.calls[1]?.[0]).toBe(pendingKey)
    expect(methods()).toEqual([create])
    expect(session.has(pendingKey)).toBe(false)
    expect(session.has(key)).toBe(false)
    expect(close).toHaveBeenCalledTimes(1)
  },
)

test('原请求发送前已登记，扩展会话不记录网页、票据、原授予或指令', async () => {
  let stored: unknown
  rpc
    .mockResolvedValueOnce({ thread: { threadId: receipt.threadId } })
    .mockImplementationOnce(async () => {
      stored = session.get(pendingKey)
      throw new Error('lost')
    })
  const result = await submit()
  if (result.status !== 'unconfirmed') throw new Error('原请求已丢失')
  expect(stored).toEqual({ entries: [result.pending] })
  expect(result.pending.request.clientRequestId).toBe(
    result.request.clientRequestId,
  )
  for (const secret of [grantId, tab.title, tab.url, 'input', 'ticket'])
    expect(JSON.stringify(stored)).not.toContain(secret)
  expect(result.pending.admissionOrder).toBe(1)
})

test('登记失败仍提交一次，未知结果仅在当前页可核对', async () => {
  write.mockRejectedValueOnce(new Error('storage'))
  rpc
    .mockResolvedValueOnce({ thread: { threadId: receipt.threadId } })
    .mockRejectedValueOnce(new Error('connection closed'))
  const result = await submit()
  if (result.status !== 'unconfirmed') throw new Error('原请求已丢失')
  expect(result.pending.admissionOrder).toBe(0)
  expect(session.has(pendingKey)).toBe(false)
  expect(methods()).toEqual([create, start])
})

test('创建 Thread 期间导航，即使原始 ID 不变也不提交', async () => {
  rpc.mockImplementationOnce(async () => {
    selected = { ...tab, url: 'https://example.test/replaced' }
    return { thread: { threadId: receipt.threadId } }
  })
  expect((await submit()).status).toBe('rejected')
  expect(methods()).toEqual([create])
  expect(close).toHaveBeenCalledTimes(1)
})

test.each([
  'wrong-thread',
  'disconnect',
  'denied',
  'unsupported',
  'conflict',
  'stale',
  'unknown',
] as const)('提交后 %s 时保护既有回执并区分结果', async (mode) => {
  const previous = {
    ...binding,
    receipt: { ...receipt, turnId: 'older' },
    admissionOrder: 3,
  }
  session.set(key, previous)
  rpc.mockResolvedValueOnce({ thread: { threadId: receipt.threadId } })
  if (mode === 'wrong-thread')
    rpc.mockResolvedValueOnce({ ...receipt, threadId: 'other' })
  else if (mode === 'disconnect') rpc.mockRejectedValueOnce(new Error('closed'))
  else
    rpc.mockRejectedValueOnce(
      new JsonRpcResponseError({
        code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        message: 'Host',
        data: {
          code: {
            denied: HARNESS_ERROR_CODES.PERMISSION_DENIED,
            unsupported: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
            conflict: HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
            stale: HARNESS_ERROR_CODES.STALE_RESOURCE,
            unknown: HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
          }[mode],
          retryable: false,
        },
      }),
    )
  const result = await submit()
  if (['disconnect', 'wrong-thread', 'unknown'].includes(mode)) {
    if (result.status !== 'unconfirmed') throw new Error('丢失原请求')
    expect(rpc.mock.calls[1]?.[1]).toEqual(result.request)
    expect(Object.isFrozen(result.request)).toBe(true)
    expect(Object.isFrozen(result.request.input[0])).toBe(true)
    expect(session.get(pendingKey)).toEqual({ entries: [result.pending] })
  } else {
    expect(result.status).toBe('rejected')
    expect(session.has(pendingKey)).toBe(false)
  }
  expect(session.get(key)).toEqual(previous)
  expect(methods()).toEqual([create, start])
  expect(close).toHaveBeenCalledTimes(1)
})

test('先提交的任务迟到时只确认自身接纳，最近入口保留后一次回执', async () => {
  const first = { ...receipt, threadId: 'earlier', turnId: 'previous' }
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<typeof first>()
  rpc
    .mockResolvedValueOnce({ thread: { threadId: first.threadId } })
    .mockImplementationOnce(async () => {
      started.resolve()
      return response.promise
    })
  const slow = submit()
  await started.promise
  const latest = await submit()
  if (latest.status !== 'accepted') throw new Error('缺少后一次接纳')
  expect(await latest.publication).toBe('published')
  response.resolve(first)
  const earlier = await slow
  if (earlier.status !== 'accepted') throw new Error('丢失原接纳')
  expect(earlier.receipt).toEqual(first)
  expect(await earlier.publication).toBe('superseded')
  expect(session.get(key)).toEqual({ ...binding, receipt, admissionOrder: 2 })
  expect(methods()).toEqual([create, start, create, start])
  expect(close).toHaveBeenCalledTimes(2)
})

test('扩展会话无法发布时仍返回本次真实接纳，不给旧入口冒名', async () => {
  Reflect.deleteProperty(globalThis, 'navigator')
  const result = await submit()
  if (result.status !== 'accepted') throw new Error('接纳丢失')
  expect(result.receipt).toEqual(receipt)
  expect(await result.publication).toBeUndefined()
  expect(methods()).toEqual([create, start])
  expect(session.has(key)).toBe(false)
})

test('另一页先移除登记，迟到的真实接纳不恢复入口，重新选页使用独立授权和请求键', async () => {
  const first = { ...receipt, threadId: 'before', turnId: 'accepted' }
  const started = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<typeof first>()
  rpc
    .mockResolvedValueOnce({ thread: { threadId: first.threadId } })
    .mockImplementationOnce(async () => {
      started.resolve()
      return reply.promise
    })
  const pending = submit()
  await started.promise
  const [entry] = (await readPendingBrowserAdmissions()) ?? []
  if (!entry) throw new Error('原请求未登记')
  expect(await dismissPendingBrowserAdmission(entry, page.signal)).toBe(true)
  expect(methods()).toEqual([create, start])
  expect(grantTab).toHaveBeenCalledTimes(1)
  selected = undefined
  expect((await submit()).status).toBe('rejected')
  expect(grantTab).toHaveBeenCalledTimes(1)
  const newGrant = crypto.randomUUID()
  selected = { ...tab, id: 42 }
  grantTab.mockImplementationOnce((_id, done) =>
    done({ ...grant(), grantId: newGrant }),
  )
  const current = await submit()
  if (current.status !== 'accepted') throw new Error('新请求未接纳')
  expect(await current.publication).toBe('published')
  reply.resolve(first)
  const previous = await pending
  if (previous.status !== 'accepted') throw new Error('原任务事实丢失')
  expect(previous.receipt).toEqual(first)
  expect(await previous.publication).toBe('changed')
  expect(grantTab.mock.calls.map(([id]) => id)).toEqual([tab.id, 42])
  expect(methods()).toEqual([create, start, create, start])
  const next = BrowserTurnStartParamsSchema.parse(rpc.mock.calls[3]?.[1])
  expect(next.grantId).toBe(newGrant)
  expect(next.threadId).toBe(receipt.threadId)
  expect(next.clientRequestId).not.toBe(entry.request.clientRequestId)
  expect(session.get(key)).toEqual({ ...binding, receipt, admissionOrder: 2 })
  expect(session.has(pendingKey)).toBe(false)
})

const selection = {
  purpose: 'page_outline',
  version: '1',
  schemaVersion: 1,
  pluginId: 'browseros.page-outline',
  generation: crypto.randomUUID(),
  configRevision: '5'.repeat(64),
} as const

function extract() {
  const current = new AbortController()
  const prepare = mock(
    async () =>
      ({
        createThread: async () => ({ thread: { threadId: receipt.threadId } }),
        start: async (request: unknown) => {
          await rpc(start, request, { signal: page.signal })
          return receipt
        },
      }) as Awaited<
        ReturnType<
          import('./harness-browser-extraction').BrowserExtraction['prepare']
        >
      >,
  )
  const send = () =>
    submitHarnessBrowserSummary(() => selected, page.signal, {
      selection,
      binding,
      current: current.signal,
      prepare,
    })
  return { send, current, prepare }
}

test('提纲入口同步消费手势并借用已有观察连接，只保存用途及接纳身份', async () => {
  const { send, prepare } = extract()
  const submission = send()
  expect(grantTab).toHaveBeenCalledTimes(1)
  expect(prepare).not.toHaveBeenCalled()
  const response = await submission
  if (response.status !== 'accepted') throw new Error('未接纳')
  expect(await response.publication).toBe('published')
  expect(response.purpose).toBe('page_outline')
  expect(rpc.mock.calls[0]?.[1]).toMatchObject({
    extraction: selection,
    grantId,
  })
  expect(session.get(key)).toEqual({
    ...binding,
    receipt,
    admissionOrder: 1,
    purpose: selection.purpose,
  })
  expect(session.has(pendingKey)).toBe(false)
  expect(connect).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
})

test('提纲原连接或活实例更换不得借后继身份创建根任务', async () => {
  const { send, current, prepare } = extract()
  const pending = send()
  current.abort()
  expect((await pending).status).toBe('rejected')
  expect(prepare).not.toHaveBeenCalled()
  expect(rpc).not.toHaveBeenCalled()
  expect(session.size).toBe(0)
})

test('提纲未确认回执保留原用途和实例版本，不保存指令、页面或授权', async () => {
  const { send } = extract()
  rpc.mockRejectedValueOnce(new Error('disconnected'))
  const pending = await send()
  if (pending.status !== 'unconfirmed') throw new Error('应保留待核对记录')
  expect(Object.isFrozen(pending.request.extraction)).toBe(true)
  const entries = await readPendingBrowserAdmissions()
  expect(entries).toHaveLength(1)
  expect(entries?.[0]?.request.extraction).toEqual(selection)
  expect(JSON.stringify(entries)).not.toMatch(
    /input|grantId|example\.test|私有标题|原始网页|请提取/,
  )
  expect(JSON.stringify(entries)).not.toContain(grantId)
  expect(
    await dismissPendingBrowserAdmission(
      {
        ...pending.pending,
        request: {
          ...pending.pending.request,
          extraction: { ...selection, generation: crypto.randomUUID() },
        },
      },
      page.signal,
    ),
  ).not.toBe('removed')
  expect(await readPendingBrowserAdmissions()).toEqual(entries)
  expect(methods()).toEqual([start])
})
