import { afterEach, beforeEach, expect, mock, test } from 'bun:test'

const store = new Map<string, unknown>()
const getItem = mock(async (key: string) => store.get(key))
const setItem = mock(async (key: string, value: unknown) => {
  store.set(key, value)
})
const removeItem = mock(async (key: string) => store.delete(key))
mock.module('@wxt-dev/storage', () => ({
  storage: {
    getItem,
    setItem,
    removeItem,
  },
}))
const {
  browserSummaryText,
  confirmBrowserAdmission: confirm,
  discardBrowserAdmission: discard,
  dismissPendingBrowserAdmission: dismiss,
  readPendingBrowserAdmissions: read,
  registerBrowserAdmission: register,
} = await import('./harness-browser-pending-admission')
const { readRecentHarnessBrowserReceipt: recent } = await import(
  './harness-browser-receipt'
)

const key = 'session:harness.browser.pending-admission'
const binding = { hostEpoch: 'host', profileId: 'profile', subjectId: 'user' }
const original = {
  threadId: 'root',
  clientRequestId: 'request1',
  input: [{ type: 'text' as const, text: browserSummaryText }],
  grantId: '298f38ad-9146-4b9e-bb42-218e68e011e0',
}
const next = {
  ...original,
  threadId: 'next-thread',
  clientRequestId: 'request2',
  grantId: crypto.randomUUID(),
}
const receipt = {
  threadId: original.threadId,
  turnId: 'turn',
  acceptedSeq: 4,
  status: 'created' as const,
}
const later = {
  ...receipt,
  threadId: next.threadId,
  turnId: 'later',
  acceptedSeq: 2,
}
const signal = new AbortController().signal
const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  'navigator',
)

beforeEach(() => {
  const queues = new Map<string, Promise<unknown>>()
  const locks = {
    request(
      name: string,
      options: LockOptions | (() => Promise<unknown>),
      fn?: () => Promise<unknown>,
    ) {
      const update = typeof options === 'function' ? options : fn
      if (!update) throw new Error('缺少持锁操作')
      const job = (queues.get(name) ?? Promise.resolve()).then(update)
      queues.set(
        name,
        job.catch(() => undefined),
      )
      return job
    },
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks },
  })
})
afterEach(() => {
  if (originalNavigator)
    Object.defineProperty(globalThis, 'navigator', originalNavigator)
  else Reflect.deleteProperty(globalThis, 'navigator')
  store.clear()
  getItem.mockClear()
  setItem.mockClear()
  removeItem.mockClear()
})

test('登记只保留原身份、序号、请求键与协议指纹，不保存原授予或输入', async () => {
  const entry = await register(binding, original, signal)
  expect(entry).toEqual({
    ...binding,
    admissionOrder: 1,
    request: {
      threadId: original.threadId,
      clientRequestId: original.clientRequestId,
      browserGrantFingerprint:
        '250815644cb4f985777b52de7ddece8bf609fccffee13b79572c52441c4aff17',
    },
  })
  expect(store.get(key)).toEqual({ entries: [entry] })
  expect(JSON.stringify([...store])).not.toContain(original.grantId)
  expect(JSON.stringify([...store])).not.toContain(browserSummaryText)
  expect(await recent()).toBeNull()
})

test('仅可登记可还原的固定指令，重复登记沿用原次序且不替换原授予', async () => {
  await expect(
    register(
      binding,
      {
        ...original,
        input: [{ type: 'text', text: '不同指令' }],
      },
      signal,
    ),
  ).rejects.toThrow('固定')
  expect(store.size).toBe(0)
  const first = await register(binding, original, signal)
  expect(await register(binding, original, signal)).toEqual(first)
  const changed = await register(
    binding,
    { ...original, grantId: next.grantId },
    signal,
  )
  expect(changed.admissionOrder).toBe(0)
  expect(await read()).toEqual([first])
})

test('并行页面各保留原请求，损坏、重复、夹带额外授权的项逐个排除', async () => {
  const [first, second] = await Promise.all([
    register(binding, original, signal),
    register(binding, next, signal),
  ])
  const ordered = [first, second].sort(
    (a, b) => b.admissionOrder - a.admissionOrder,
  )
  expect(ordered.map((x) => x.admissionOrder)).toEqual([2, 1])
  store.set(key, {
    entries: [
      { ...first, grantId: original.grantId, admissionOrder: 9 },
      {
        ...second,
        request: { ...second.request, input: original.input },
        admissionOrder: 10,
      },
      { ...first, admissionOrder: 0 },
      null,
      ...ordered,
      first,
    ],
  })
  expect(await read()).toEqual(ordered)
  await discard(first)
  expect(await read()).toEqual([second])
})

test('身份、指纹或序号不一致不能结清原登记，新任务先确认后旧任务仍只清自身', async () => {
  const first = await register(binding, original, signal)
  const second = await register(binding, next, signal)
  for (const override of [
    { profileId: 'other' },
    { subjectId: 'other' },
    { hostEpoch: 'other' },
    { admissionOrder: 2 },
    { request: { ...first.request, threadId: 'wrong-thread' } },
    { request: { ...first.request, clientRequestId: 'wrong-request' } },
    { request: { ...first.request, browserGrantFingerprint: 'f'.repeat(64) } },
  ]) {
    const changed = { ...first, ...override }
    expect(
      await confirm(changed, {
        ...receipt,
        threadId: changed.request.threadId,
      }),
    ).toBe('changed')
    expect(await dismiss(changed, signal)).toBe(false)
    await discard(changed)
  }
  expect(await confirm(first, later)).toBeUndefined()
  expect(await read()).toEqual([second, first])
  expect(await recent()).toBeNull()
  expect(await confirm(second, later)).toBe('published')
  expect(await confirm(first, receipt)).toBe('superseded')
  expect(await recent()).toEqual({ ...binding, receipt: later })
  expect(store.has(key)).toBe(false)
  expect(await confirm(first, receipt)).toBe('changed')
})

test('会话排序键丢失仍继承待核对记录的次序，同时核对只发布一次', async () => {
  const first = await register(binding, original, signal)
  store.delete('session:harness.browser.admission-order')
  const second = await register(binding, next, signal)
  expect(second.admissionOrder).toBe(2)
  expect(
    await Promise.all([confirm(second, later), confirm(second, later)]),
  ).toEqual(['published', 'changed'])
  expect(await read()).toEqual([first])
  expect(await recent()).toEqual({ ...binding, receipt: later })
})

test('读取失败、写入失败和核对取消都不清除原凭据', async () => {
  const entry = await register(binding, original, signal)
  getItem.mockRejectedValueOnce(new Error('unavailable'))
  expect(await read()).toBeUndefined()
  setItem.mockRejectedValueOnce(new Error('unavailable'))
  expect(await confirm(entry, receipt)).toBeUndefined()
  expect(await confirm(entry, receipt, AbortSignal.abort())).toBeUndefined()
  expect(await read()).toEqual([entry])
  expect(await recent()).toBeNull()
  expect(await confirm(entry, receipt)).toBe('published')
  expect(await read()).toEqual([])
})

test('发布后清理失败时，同序号只允许原回执结清，无须再次写入', async () => {
  const entry = await register(binding, original, signal)
  removeItem.mockRejectedValueOnce(new Error('unavailable'))
  expect(await confirm(entry, receipt)).toBe('published')
  expect(await recent()).toEqual({ ...binding, receipt })
  expect(await read()).toEqual([entry])
  setItem.mockClear()
  expect(await confirm(entry, { ...receipt, turnId: 'other' })).toBeUndefined()
  expect(await read()).toEqual([entry])
  expect(await confirm(entry, receipt)).toBe('published')
  expect(await read()).toEqual([])
  expect(setItem).not.toHaveBeenCalled()
})

test('缺少会话锁时仅在本页核对，不覆盖最近已确认任务', async () => {
  const first = await register(binding, original, signal)
  await confirm(first, receipt)
  Reflect.deleteProperty(globalThis, 'navigator')
  const local = await register(binding, next, signal)
  expect(local.admissionOrder).toBe(0)
  expect(await dismiss(first, signal)).toBeUndefined()
  expect(await dismiss(local, signal)).toBe(true)
  expect(await confirm(local, later)).toBeUndefined()
  expect(await read()).toEqual([])
  expect(await recent()).toEqual({ ...binding, receipt })
})

test('逐条移除保留其他主体、最近回执与登记次序，原请求重登后旧操作作废', async () => {
  const previous = await register(binding, original, signal)
  await confirm(previous, receipt)
  const own = await register(binding, next, signal)
  const peer = await register({ ...binding, subjectId: 'peer' }, next, signal)
  expect(await dismiss(own, signal)).toBe(true)
  expect(await dismiss(own, signal)).toBe(false)
  expect(await read()).toEqual([peer])
  expect(await dismiss(peer, signal)).toBe(true)
  expect(store.has(key)).toBe(false)
  const replacement = await register(binding, next, signal)
  expect(replacement.admissionOrder).toBe(peer.admissionOrder + 1)
  expect(await dismiss(own, signal)).toBe(false)
  expect(await confirm(own, later)).toBe('changed')
  expect(await read()).toEqual([replacement])
  expect(await recent()).toEqual({ ...binding, receipt })
})

test('移除与发布按持锁顺序只结清一次，先移除则不再发布', async () => {
  const first = await register(binding, original, signal)
  const second = await register(binding, next, signal)
  expect(
    await Promise.all([
      dismiss(first, signal),
      confirm(first, receipt),
      dismiss(first, signal),
    ]),
  ).toEqual([true, 'changed', false])
  expect(await recent()).toBeNull()
  expect(
    await Promise.all([confirm(second, later), dismiss(second, signal)]),
  ).toEqual(['published', false])
  expect(await recent()).toEqual({ ...binding, receipt: later })
  expect(await read()).toEqual([])
})

test('移除排队中或读取时退出、读写失败均不删除原项，失败后可重试', async () => {
  const first = await register(binding, original, signal)
  const second = await register(binding, next, signal)
  const waiting = new AbortController()
  const readStarted = Promise.withResolvers<void>()
  const release = Promise.withResolvers<unknown>()
  getItem.mockImplementationOnce(async () => {
    readStarted.resolve()
    return release.promise
  })
  const pending = dismiss(first, waiting.signal)
  await readStarted.promise
  const queued = new AbortController()
  const other = dismiss(second, queued.signal)
  queued.abort()
  waiting.abort()
  release.resolve(store.get(key))
  expect(await pending).toBeUndefined()
  expect(await other).toBeUndefined()
  getItem.mockRejectedValueOnce(new Error('read'))
  expect(await dismiss(first, signal)).toBeUndefined()
  setItem.mockRejectedValueOnce(new Error('write'))
  expect(await dismiss(first, signal)).toBeUndefined()
  expect(await read()).toEqual([second, first])
  expect(await dismiss(first, signal)).toBe(true)
  removeItem.mockRejectedValueOnce(new Error('remove'))
  expect(await dismiss(second, signal)).toBeUndefined()
  expect(await read()).toEqual([second])
  expect(await dismiss(second, signal)).toBe(true)
  expect(await read()).toEqual([])
})
