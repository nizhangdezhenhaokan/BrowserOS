import { afterEach, beforeEach, expect, mock, test } from 'bun:test'

const session = new Map<string, unknown>()
const listeners = new Set<() => void>()
const getItem = mock(async (key: string) => session.get(key))
const setItem = mock(async (key: string, value: unknown) => {
  session.set(key, value)
  for (const listener of listeners) listener()
})
const removeItem = mock(async (key: string) => {
  session.delete(key)
  for (const listener of listeners) listener()
})
const watchStorage = mock((_key: string, listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
})
mock.module('@wxt-dev/storage', () => ({
  storage: { getItem, setItem, removeItem, watch: watchStorage },
}))

const {
  clearPendingHarnessWorkspaceInterrupt: clear,
  readPendingHarnessWorkspaceInterrupts: read,
  reservePendingHarnessWorkspaceInterrupt: reserve,
  setPendingHarnessWorkspaceInterruptHidden: setHidden,
  watchPendingHarnessWorkspaceInterrupts: watch,
} = await import('./harness-workspace-pending-interrupt')

const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  'navigator',
)
const signal = new AbortController().signal
const target = {
  hostEpoch: 'host',
  profileId: 'profile',
  subjectId: 'subject',
  receipt: {
    threadId: 'thread',
    turnId: 'turn',
    acceptedSeq: 2,
    status: 'created',
  },
} as const
const original = { attemptId: crypto.randomUUID(), target }
const next = { attemptId: crypto.randomUUID(), target }

function remember(
  pending: Parameters<typeof reserve>[0],
  checkedAttemptId?: string,
) {
  return reserve(pending, checkedAttemptId, signal)
}

beforeEach(() => {
  // 模拟不同设置页共用同一个存储槽和同源锁。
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
  if (originalNavigator)
    Object.defineProperty(globalThis, 'navigator', originalNavigator)
  else Reflect.deleteProperty(globalThis, 'navigator')
  session.clear()
  listeners.clear()
  getItem.mockClear()
  setItem.mockClear()
  removeItem.mockClear()
  watchStorage.mockClear()
})

test('同一原 Turn 只保留当前尝试，重开时丢弃损坏或混入权限的项', async () => {
  await remember(original)
  await remember(next, original.attemptId)
  expect(session.size).toBe(1)
  expect(await read()).toEqual([next])
  const key = setItem.mock.calls[0]?.[0]
  if (!key) throw new Error('缺少会话存储键')
  expect(key).toStartWith('session:')
  for (const value of [
    { ...next, ticket: 'temporary ticket' },
    { ...next, attemptId: 'bad id' },
    { ...next, target: { ...target, hostEpoch: '' } },
    {
      ...next,
      target: { ...target, receipt: { ...target.receipt, acceptedSeq: -1 } },
    },
  ]) {
    session.set(key, { entries: [value, next] })
    expect(await read()).toEqual([next])
  }
})

test('同一 Turn 的旧尝试不能删除另一页写入的新尝试', async () => {
  await remember(original)
  await remember(next, original.attemptId)
  await clear(original, signal)
  expect(await read()).toEqual([next])
  expect(removeItem).not.toHaveBeenCalled()
  await clear(next, signal)
  expect(await read()).toEqual([])
})

test('清理在锁内比较并删除，等待中的新写入随后保留', async () => {
  await remember(original)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  removeItem.mockImplementationOnce(async (key) => {
    entered.resolve()
    await release.promise
    session.delete(key)
  })
  const clearing = clear(original, signal)
  await entered.promise
  const replacing = remember(next)
  try {
    expect(await read()).toEqual([original])
  } finally {
    release.resolve()
  }
  await Promise.all([clearing, replacing])
  expect(await read()).toEqual([next])
})

test('连接失效或读取失败时保留记录供续查', async () => {
  await remember(original)
  const connection = new AbortController()
  connection.abort()
  await clear(original, connection.signal)
  getItem.mockRejectedValueOnce(new Error('会话存储不可用'))
  await clear(original, signal)
  expect(removeItem).not.toHaveBeenCalled()
  expect(await read()).toEqual([original])
})

test('先监听再读初始槽，写入和清理期间的迟到读取不能复活旧入口', async () => {
  const initial = Promise.withResolvers<unknown>()
  getItem.mockImplementationOnce(() => {
    expect(listeners.size).toBe(1)
    return initial.promise
  })
  const received = mock((_pending: Awaited<ReturnType<typeof read>>) => {})
  const { unwatch } = watch(received)
  try {
    await remember(original)
    await remember(next, original.attemptId)
    await clear(original, signal)
    await clear(next, signal)
    initial.resolve(original)
    await Bun.sleep(0)
    expect(received.mock.calls.map(([entries]) => entries)).toEqual([
      [original],
      [next],
      [],
    ])
    expect(watchStorage.mock.calls[0]?.[0]).toBe(setItem.mock.calls[0]?.[0])
  } finally {
    unwatch()
  }
})

test('卸载会释放监听，并丢弃已经在途的槽读取', async () => {
  const readInFlight = Promise.withResolvers<unknown>()
  getItem.mockImplementationOnce(() => readInFlight.promise)
  const received = mock((_pending: Awaited<ReturnType<typeof read>>) => {})
  const { refresh, unwatch } = watch(received)
  const oldListener = watchStorage.mock.calls[0]?.[1]
  unwatch()
  expect(listeners.size).toBe(0)
  oldListener?.()
  await refresh()
  readInFlight.resolve(original)
  await remember(next)
  await Bun.sleep(0)
  expect(getItem).toHaveBeenCalledTimes(2)
  expect(received).not.toHaveBeenCalled()
})

test('监听读取失败保留上一次有效观测，实际清理才交付空列表', async () => {
  await remember(original)
  const received = mock((_entries: Awaited<ReturnType<typeof read>>) => {})
  const { refresh, unwatch } = watch(received)
  try {
    await refresh()
    getItem.mockRejectedValueOnce(new Error('会话存储暂不可用'))
    await refresh()
    // 失败读取不能冒充其他设置页已清理原尝试。
    expect(received.mock.calls.map(([entries]) => entries)).toEqual([
      [original],
    ])

    await clear(original, signal)
    await Bun.sleep(0)
    expect(received.mock.calls.map(([entries]) => entries)).toEqual([
      [original],
      [],
    ])
  } finally {
    unwatch()
  }
})

test('监听不可用时仍可读取初始记录和主动重读移回后的状态', async () => {
  await remember(original)
  await setHidden(original, true)
  watchStorage.mockImplementationOnce(() => {
    throw new Error('无法监听会话存储')
  })
  const received = mock((_entries: Awaited<ReturnType<typeof read>>) => {})
  const { refresh, unwatch } = watch(received)
  try {
    await Bun.sleep(0)
    expect(received.mock.calls.at(-1)?.[0]).toEqual([
      { ...original, hiddenFromList: true },
    ])
    expect(await setHidden(original, false)).toBe(true)
    await refresh()
    expect(received.mock.calls.at(-1)?.[0]).toEqual([original])
  } finally {
    unwatch()
  }
})

test('同一原 Turn 并发登记只写一次，另一页继续核对原尝试', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  setItem.mockImplementationOnce(async (key, value) => {
    entered.resolve()
    await release.promise
    session.set(key, value)
  })
  const first = remember(original)
  await entered.promise
  const second = remember(next)
  release.resolve()
  expect(await first).toBeNull()
  expect(await second).toEqual(original)
  expect(setItem).toHaveBeenCalledTimes(1)
})

test('其他 Turn 或不同接纳身份可以登记，等待锁的旧连接失效时零写入', async () => {
  await remember(original)
  const controller = new AbortController()
  const other = {
    ...next,
    target: { ...target, receipt: { ...target.receipt, acceptedSeq: 3 } },
  }
  const abandoned = reserve(other, undefined, controller.signal)
  controller.abort()
  expect(await abandoned).toBeUndefined()
  expect(await read()).toEqual([original])
  expect(await reserve(other, undefined, signal)).toBeNull()
  expect(await read()).toEqual([other, original])
  expect(setItem).toHaveBeenCalledTimes(2)
})

test('读取旧单条会话记录，另一原 Turn 登记后保留旧记录和原防重', async () => {
  const key = 'session:harness.workspace.pending-interrupt'
  session.set(key, original)
  expect(await read()).toEqual([original])
  const other = {
    ...next,
    target: {
      ...target,
      receipt: { ...target.receipt, turnId: 'sibling-turn' },
    },
  }
  expect(await remember(other)).toBeNull()
  expect(session.get(key)).toEqual({ entries: [other, original] })
  expect(
    await remember({ ...original, attemptId: crypto.randomUUID() }),
  ).toEqual(original)
  await clear(other, signal)
  expect(await read()).toEqual([original])
  expect(removeItem).not.toHaveBeenCalled()
  await clear(original, signal)
  expect(await read()).toEqual([])
})

test('不同原 Turn 并发写入后按登记顺序观察，只移除已确认的一项', async () => {
  const other = {
    ...next,
    target: {
      ...target,
      receipt: { ...target.receipt, turnId: 'sibling-turn' },
    },
  }
  const seen = mock((_entries: Awaited<ReturnType<typeof read>>) => {})
  const { unwatch } = watch(seen)
  try {
    await Promise.all([remember(original), remember(other)])
    expect(await read()).toEqual([other, original])
    await clear(other, signal)
    await Bun.sleep(0)
    expect(seen.mock.calls.at(-1)?.[0]).toEqual([original])
    expect(await read()).toEqual([original])
  } finally {
    unwatch()
  }
})

test('隐藏仅更新所选旧记录，监听与防重仍看到原尝试', async () => {
  const key = 'session:harness.workspace.pending-interrupt'
  session.set(key, original)
  const other = {
    ...next,
    target: { ...target, receipt: { ...target.receipt, turnId: 'sibling' } },
  }
  await remember(other)
  const seen = mock((_entries: Awaited<ReturnType<typeof read>>) => {})
  const { unwatch } = watch(seen)
  try {
    const hidden = { ...original, hiddenFromList: true } as const
    expect(await setHidden(original, true)).toBe(true)
    expect(await setHidden(original, true)).toBe(true)
    // 重复隐藏不会再次写入，登记顺序与相邻尝试都保留。
    expect(setItem).toHaveBeenCalledTimes(2)
    expect(await read()).toEqual([other, hidden])
    await Bun.sleep(0)
    expect(seen.mock.calls.at(-1)?.[0]).toEqual([other, hidden])
    expect(await remember(next)).toEqual(hidden)
    await clear(original, signal)
    expect(await read()).toEqual([other])
  } finally {
    unwatch()
  }
})

test.each([true, false])(
  '旧入口等待共享锁时，显示状态更新不能命中新尝试或不同接纳水位 %s',
  async (hidden) => {
    const selected = hidden
      ? original
      : ({ ...original, hiddenFromList: true } as const)
    await remember(selected)
    const replacing = remember(next, original.attemptId)
    const changing = setHidden(selected, hidden)
    expect(await replacing).toBeNull()
    expect(await changing).toBe(false)
    expect(
      await setHidden(
        {
          ...next,
          target: { ...target, receipt: { ...target.receipt, acceptedSeq: 3 } },
        },
        hidden,
      ),
    ).toBe(false)
    expect(await read()).toEqual([next])
    expect(setItem).toHaveBeenCalledTimes(2)
  },
)

test('隐藏写入失败时保留还可核对的旧单条记录', async () => {
  const key = 'session:harness.workspace.pending-interrupt'
  session.set(key, original)
  setItem.mockRejectedValueOnce(new Error('会话存储不可用'))
  expect(await setHidden(original, true)).toBeUndefined()
  expect(await read()).toEqual([original])
  expect(await setHidden(original, true)).toBe(true)
  setItem.mockRejectedValueOnce(new Error('会话存储不可用'))
  expect(await setHidden(original, false)).toBeUndefined()
  expect(await read()).toEqual([{ ...original, hiddenFromList: true }])
})

test('只移回所选尝试，重复操作幂等且保留两条的原登记顺序', async () => {
  const sibling = {
    ...next,
    target: { ...target, receipt: { ...target.receipt, turnId: 'sibling' } },
  }
  await remember(original)
  await remember(sibling)
  await setHidden(original, true)
  await setHidden(sibling, true)
  expect(await setHidden(original, false)).toBe(true)
  expect(await setHidden(original, false)).toBe(true)
  expect(setItem).toHaveBeenCalledTimes(5)
  expect(await read()).toEqual([{ ...sibling, hiddenFromList: true }, original])
  // 移回后仍按原尝试防重，另一条移回时也回到较新的位置。
  expect(await remember(next)).toEqual(original)
  expect(await setHidden(sibling, false)).toBe(true)
  expect(await read()).toEqual([sibling, original])
})

test('跨页确认晚于本页重读开始时，迟到结果不能恢复旧显示状态', async () => {
  await remember(original)
  await setHidden(original, true)
  const received = mock((_entries: Awaited<ReturnType<typeof read>>) => {})
  const { refresh, unwatch } = watch(received)
  try {
    await refresh()
    const delayed = Promise.withResolvers<unknown>()
    getItem.mockImplementationOnce(() => delayed.promise)
    const reading = refresh()
    // 模拟另一页移回原尝试后，通知先于本页旧读取完成。
    expect(await setHidden(original, false)).toBe(true)
    await Bun.sleep(0)
    delayed.resolve({ entries: [{ ...original, hiddenFromList: true }] })
    await reading
    expect(received.mock.calls.map(([entries]) => entries)).toEqual([
      [{ ...original, hiddenFromList: true }],
      [original],
    ])
  } finally {
    unwatch()
  }
})
