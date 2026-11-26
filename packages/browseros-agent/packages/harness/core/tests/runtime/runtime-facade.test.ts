/** 门面只验证调用边界；真实授权、查询及执行规则仍由各服务验证。 */
import { expect, test } from 'bun:test'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type CoreRuntimeFacade,
  createRuntimeFacade,
} from '../../src/runtime/runtime-facade'

const caller = {
  type: 'internal' as const,
  hostEpoch: 'h',
  principal: { profileId: 'p', subjectId: 's' },
}
const refusal: RuntimeResult<never> = {
  ok: false,
  error: {
    message: '测试拒绝',
    data: { code: 'PERMISSION_DENIED', retryable: false },
  },
}
const unavailable = { ok: false, error: { data: { code: 'HOST_UNAVAILABLE' } } }
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** 未使用的服务面以明确失败结束，不伪造任何成功 DTO。 */
function setup(maxCalls = 1) {
  const calls: unknown[][] = []
  const invoke = async (...args: unknown[]) => {
    calls.push(args)
    return refusal
  }
  const services: {
    -readonly [K in keyof CoreRuntimeFacade]: CoreRuntimeFacade[K]
  } = {
    createThread: invoke,
    readThread: invoke,
    listThreads: invoke,
    startTurn: invoke,
    readTurn: invoke,
    interruptTurn: invoke,
    readHistory: invoke,
    readEvents: invoke,
    openThreadEvents: invoke,
  }
  let notifications = 0
  const input = {
    threads: services,
    turns: services,
    history: services,
    events: services,
    maxCalls,
    onUnconfirmedThread: () => {
      notifications++
    },
  }
  return {
    calls,
    services,
    input,
    notifications: () => notifications,
    create: () => createRuntimeFacade(input),
  }
}

test('九方法均透传原参数和选项，不暴露 owner，构造不调用服务', async () => {
  const h = setup(),
    runtime = h.create()
  expect(h.calls).toHaveLength(0)
  expect(Object.keys(runtime.facade).sort()).toEqual(
    Object.keys(h.services).sort(),
  )
  const params = { threadId: 't' }
  const options = { signal: new AbortController().signal }
  // 通过已有公开签名调用各方法，不合成业务参数或伪造默认能力。
  runtime.owner.open()
  await runtime.facade.createThread(caller, {})
  await runtime.facade.readThread(caller, params, options)
  await runtime.facade.listThreads(caller, {})
  await runtime.facade.startTurn(caller, {
    threadId: 't',
    clientRequestId: 'r',
    input: [{ type: 'text', text: 'x' }],
  })
  await runtime.facade.readTurn(caller, { ...params, turnId: 'u' }, options)
  await runtime.facade.interruptTurn(caller, { ...params, turnId: 'u' })
  expect(await runtime.facade.readHistory(caller, params, options)).toBe(
    refusal,
  )
  await runtime.facade.readEvents(caller, { ...params, afterSeq: 0 }, options)
  await runtime.facade.openThreadEvents(
    caller,
    { ...params, afterSeq: 0 },
    options,
  )
  expect(h.calls).toHaveLength(9)
  expect(h.calls[6]?.[0]).toBe(caller)
  expect(h.calls[6]?.[1]).toBe(params)
  expect(h.calls[6]?.[2]).toBe(options)
  expect(Object.isFrozen(runtime.facade)).toBe(true)
  runtime.owner.stop()
  await runtime.owner.wait()
})

test('初始和停止门禁拒绝所有新请求，停止后不能重新开放', async () => {
  const h = setup(),
    runtime = h.create()
  expect(
    await runtime.facade.readHistory(caller, { threadId: 't' }),
  ).toMatchObject(unavailable)
  await expect(runtime.owner.wait()).rejects.toThrow('停止')
  runtime.owner.stop()
  expect(() => runtime.owner.open()).toThrow()
  expect(await runtime.facade.createThread(caller, {})).toMatchObject(
    unavailable,
  )
  expect(h.calls).toHaveLength(0)
})

for (const fail of [false, true]) {
  test(`历史调用占用公共容量，停止排空保留原 Promise，异常=${fail}`, async () => {
    const h = setup(),
      release = deferred(),
      cause = new Error('history failed')
    h.services.readHistory = async () => {
      await release.promise
      if (fail) throw cause
      return refusal
    }
    const runtime = h.create()
    runtime.owner.open()
    const pending = runtime.facade.readHistory(caller, { threadId: 't' })
    const observed = pending.catch(() => {})
    expect(await runtime.facade.listThreads(caller, {})).toMatchObject(
      unavailable,
    )
    runtime.owner.stop()
    const wait = runtime.owner.wait()
    expect(runtime.owner.wait()).toBe(wait)
    let done = false
    void wait.then(() => {
      done = true
    })
    await Promise.resolve()
    expect(done).toBe(false)
    release.resolve()
    if (fail) await expect(pending).rejects.toBe(cause)
    else expect(await pending).toBe(refusal)
    await observed
    await wait
    expect(done).toBe(true)
  })
}

test('同步抛错释放名额，原实例 this 与原方法快照保持', async () => {
  const h = setup(),
    cause = new Error('sync')
  const history = {
    readHistory: () => {
      throw cause
    },
  }
  const runtime = createRuntimeFacade({ ...h.input, history })
  runtime.owner.open()
  history.readHistory = () => {
    throw new Error('替换方法不应调用')
  }
  await expect(
    runtime.facade.readHistory(caller, { threadId: 't' }),
  ).rejects.toBe(cause)
  expect(await runtime.facade.listThreads(caller, {})).toBe(refusal)
  runtime.owner.stop()
  await runtime.owner.wait()
  const receiver = {
    readHistory: async function () {
      expect(this).toBe(receiver)
      return refusal
    },
  }
  const second = createRuntimeFacade({ ...h.input, history: receiver })
  second.owner.open()
  await second.facade.readHistory(caller, { threadId: 't' })
})

for (const missingId of [false, true]) {
  test(`未知创建先封门保留监督再通知，缺失定位=${missingId}`, async () => {
    const h = setup()
    h.services.createThread = async () => ({
      ok: false,
      error: {
        message: 'unknown',
        data: {
          code: 'RESULT_INDETERMINATE',
          retryable: false,
          ...(missingId ? {} : { threadId: 'original' }),
        },
      },
    })
    const runtime = h.create()
    runtime.owner.open()
    const pending = runtime.facade.createThread(caller, {})
    if (missingId) await expect(pending).rejects.toThrow('定位')
    else expect(await pending).toMatchObject({ ok: false })
    expect(h.notifications()).toBe(1)
    expect(runtime.owner.pendingThreadCreations()).toEqual(
      missingId ? [] : ['original'],
    )
    expect(Object.isFrozen(runtime.owner.pendingThreadCreations())).toBe(true)
    expect(
      await runtime.facade.readHistory(caller, { threadId: 't' }),
    ).toMatchObject(unavailable)
    if (missingId) await expect(runtime.owner.wait()).rejects.toThrow('定位')
    else await runtime.owner.wait()
  })
}

test('停止通知抛错也保持封门与原未知定位', async () => {
  const h = setup(),
    cause = new Error('stop failure')
  h.services.createThread = async () => ({
    ok: false,
    error: {
      message: 'unknown',
      data: { code: 'RESULT_INDETERMINATE', retryable: false, threadId: 't' },
    },
  })
  const runtime = createRuntimeFacade({
    ...h.input,
    onUnconfirmedThread: () => {
      throw cause
    },
  })
  runtime.owner.open()
  await expect(runtime.facade.createThread(caller, {})).rejects.toBe(cause)
  expect(runtime.owner.pendingThreadCreations()).toEqual(['t'])
  expect(await runtime.facade.listThreads(caller, {})).toMatchObject(
    unavailable,
  )
})

for (const maxCalls of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
  test(`容量必须为正安全整数 ${maxCalls}`, () => {
    const h = setup(maxCalls)
    expect(h.create).toThrow()
  })
}

test('方法 getter 不执行，不读取借用服务关闭权', () => {
  const h = setup()
  const history = Object.defineProperty({}, 'readHistory', {
    get() {
      throw new Error('getter 不应运行')
    },
  })
  expect(() =>
    createRuntimeFacade({
      ...h.input,
      history: history as typeof h.input.history,
    }),
  ).toThrow('访问器')
  const source = Object.defineProperty({ ...h.services }, 'dispose', {
    get() {
      throw new Error('不得关闭借用服务')
    },
  })
  expect(() =>
    createRuntimeFacade({
      ...h.input,
      threads: source,
      turns: source,
      history: source,
    }),
  ).not.toThrow()
})
