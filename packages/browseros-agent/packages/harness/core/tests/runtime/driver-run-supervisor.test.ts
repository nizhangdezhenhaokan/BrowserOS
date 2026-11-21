import { describe, expect, mock, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import type {
  DriverEvent,
  DriverResult,
  DriverRun,
} from '@browseros/harness-core-api/execution-driver'
import {
  type DriverProgressEvent,
  superviseDriverRun,
} from '../../src/runtime/driver-run-supervisor'

/** 每例独立完成握手；不依赖墙钟 sleep 或把取消误作退出。 */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}
function result(): DriverResult {
  return {
    status: 'completed',
    error: null,
    indeterminateInvocationIds: ['invocation-1'],
  }
}
function settled(value = result()): DriverEvent {
  return { type: 'settled', result: value }
}

/** 输入以 unknown 构造故障，只有对 Driver 边界的测试才显式越过静态类型。 */
function stream(input: readonly unknown[]): AsyncIterable<DriverEvent> {
  return (async function* () {
    for (const event of input) yield event as DriverEvent
  })()
}
function run(
  input: readonly unknown[],
  finished = Promise.resolve(),
): DriverRun {
  return { events: stream(input), finished }
}
function handler() {
  return mock(async (_event: DriverProgressEvent) => {})
}
/** 只跟踪一个已存在的 Promise，不构造脱离 owner 的后台工作。 */
function observed<T>(promise: Promise<T>) {
  const state = { done: false }
  void promise.then(() => {
    state.done = true
  })
  return state
}

describe('两个通道从开始并行监督', () => {
  test('生产者须等消费完成才能退出，监督器不先等 finished 造成背压死锁', async () => {
    const consumed = deferred<void>()
    const events = (async function* (): AsyncIterable<DriverEvent> {
      yield { type: 'status', status: 'running' }
      yield settled()
      consumed.resolve()
    })()
    const progress = handler()
    const supervision = superviseDriverRun(
      { events, finished: consumed.promise },
      progress,
    )
    const report = await supervision.finished
    expect(report).toEqual({
      stream: {
        status: 'eof',
        result: result(),
        violation: null,
        progress: { status: 'accepted' },
      },
      exit: { status: 'fulfilled' },
    })
    expect(progress).toHaveBeenCalledTimes(1)
    expect(await supervision.fault).toBeNull()
  })
  test('先 EOF 后退出：读流报告可见，整体报告和正常 fault=null 仍等待退出', async () => {
    const cleanup = deferred<void>()
    const supervision = superviseDriverRun(
      run([settled()], cleanup.promise),
      handler(),
    )
    const completed = observed(supervision.finished)
    const notified = observed(supervision.fault)
    expect((await supervision.stream).status).toBe('eof')
    expect(completed.done).toBe(false)
    expect(notified.done).toBe(false)
    cleanup.resolve()
    expect((await supervision.finished).exit.status).toBe('fulfilled')
    expect(await supervision.fault).toBeNull()
  })
  test('先退出后读完缓冲：退出可见，仍等待原流结束，不丢缓冲进展', async () => {
    const gate = deferred<void>()
    const events = (async function* (): AsyncIterable<DriverEvent> {
      await gate.promise
      yield { type: 'status', status: 'running' }
      yield settled()
    })()
    const progress = handler()
    const supervision = superviseDriverRun(
      { events, finished: Promise.resolve() },
      progress,
    )
    const completed = observed(supervision.finished)
    expect(await supervision.exit).toEqual({ status: 'fulfilled' })
    expect(completed.done).toBe(false)
    expect(progress).not.toHaveBeenCalled()
    gate.resolve()
    expect((await supervision.finished).stream.result).toEqual(result())
    expect(progress).toHaveBeenCalledTimes(1)
  })
  test('退出先 reject 立即通知 owner，同时持续排空尚未结束的流', async () => {
    const gate = deferred<void>()
    const cause = new Error('退出未确认')
    const events = (async function* (): AsyncIterable<DriverEvent> {
      await gate.promise
      yield settled()
    })()
    const supervision = superviseDriverRun(
      { events, finished: Promise.reject(cause) },
      handler(),
    )
    const completed = observed(supervision.finished)
    expect(await supervision.fault).toEqual({ source: 'exit', cause })
    expect(completed.done).toBe(false)
    gate.resolve()
    const report = await supervision.finished
    expect(report.exit).toEqual({ status: 'rejected', cause })
    expect(report.stream.result).toEqual(result())
  })
  test('读流先失败立即通知，退出仍待原 finished，不因流异常提前返回总报告', async () => {
    const cleanup = deferred<void>()
    const cause = new Error('读取失败')
    const events: AsyncIterable<DriverEvent> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          throw cause
        },
      }),
    }
    const supervision = superviseDriverRun(
      { events, finished: cleanup.promise },
      handler(),
    )
    const completed = observed(supervision.finished)
    expect(await supervision.fault).toEqual({ source: 'stream', cause })
    expect((await supervision.stream).status).toBe('failed')
    expect(completed.done).toBe(false)
    cleanup.resolve()
    expect((await supervision.finished).exit.status).toBe('fulfilled')
  })
  test('两个通道分别失败，各自 cause 都保留，不 fail-fast 抛下另一条', async () => {
    const cleanup = deferred<void>()
    const streamCause = new Error('流异常')
    const exitCause = new Error('清理异常')
    const events = (async function* (): AsyncIterable<DriverEvent> {
      yield settled()
      throw streamCause
    })()
    const supervision = superviseDriverRun(
      { events, finished: cleanup.promise },
      handler(),
    )
    expect(await supervision.fault).toEqual({
      source: 'stream',
      cause: streamCause,
    })
    cleanup.reject(exitCause)
    const report = await supervision.finished
    expect(report.stream).toMatchObject({
      status: 'failed',
      cause: streamCause,
      result: result(),
    })
    expect(report.exit).toEqual({ status: 'rejected', cause: exitCause })
    expect(await supervision.fault).toEqual({
      source: 'stream',
      cause: streamCause,
    })
  })
  test('EOF、合法结果和清理未确认可以同时存在，不能伪造正常退出', async () => {
    const cause = new Error('租约收尾未知')
    const supervision = superviseDriverRun(
      run([settled()], Promise.reject(cause)),
      handler(),
    )
    const report = await supervision.finished
    expect(report.stream).toMatchObject({
      status: 'eof',
      violation: null,
      result: result(),
    })
    expect(report.exit).toEqual({ status: 'rejected', cause })
  })
})

describe('有序进展和独立业务结果', () => {
  test('复用状态、助手 payload 和 Unicode 原文，settled 不交给普通进展处理器', async () => {
    const input: DriverEvent[] = [
      { type: 'status', status: 'running' },
      { type: 'status', status: 'waiting_approval' },
      { type: 'status', status: 'waiting_remote' },
      { type: 'assistant/started', itemId: 'item-1' },
      { type: 'assistant/text-delta', itemId: 'item-1', delta: ' 😀 ' },
      {
        type: 'assistant/settled',
        itemId: 'item-1',
        message: {
          type: 'assistant_message',
          text: ' 😀 ',
          status: 'completed',
        },
      },
      settled(),
    ]
    const progress = handler()
    const report = await superviseDriverRun(run(input), progress).finished
    expect(progress.mock.calls.map(([event]) => event)).toEqual(
      input.filter((event) => event.type !== 'settled'),
    )
    expect(report.stream.violation).toBeNull()
    expect(report.stream.result).toEqual(result())
  })
  test('回调未完成不预取下一条进展，背压只有一条当前事件', async () => {
    const entered = deferred<void>()
    const gate = deferred<void>()
    const order: string[] = []
    const events = (async function* (): AsyncIterable<DriverEvent> {
      order.push('first')
      yield { type: 'status', status: 'running' }
      order.push('second')
      yield { type: 'status', status: 'waiting_remote' }
      yield settled()
    })()
    const progress = mock(async () => {
      if (order.length === 1) {
        entered.resolve()
        await gate.promise
      }
    })
    const supervision = superviseDriverRun(
      { events, finished: Promise.resolve() },
      progress,
    )
    await entered.promise
    expect(order).toEqual(['first'])
    expect(await supervision.exit).toEqual({ status: 'fulfilled' })
    gate.resolve()
    await supervision.finished
    expect(order).toEqual(['first', 'second'])
    expect(progress).toHaveBeenCalledTimes(2)
  })
  test.each([
    { status: 'completed', error: null, indeterminateInvocationIds: [] },
    {
      status: 'cancelled',
      error: null,
      indeterminateInvocationIds: ['invocation-1'],
    },
    {
      status: 'failed',
      error: { code: 'MODEL_FAILED', message: '模型失败' },
      indeterminateInvocationIds: [],
    },
    { status: 'interrupted', error: null, indeterminateInvocationIds: [] },
    {
      status: 'interrupted',
      error: { code: 'HOST_STOPPED', message: '宿主停止' },
      indeterminateInvocationIds: ['invocation-1'],
    },
  ] satisfies DriverResult[])(
    '业务结果 %j 不改变退出屏障含义',
    async (value) => {
      const report = await superviseDriverRun(run([settled(value)]), handler())
        .finished
      expect(report.stream.result).toEqual(value)
      expect(report.stream.violation).toBeNull()
      expect(report.exit.status).toBe('fulfilled')
    },
  )
  test('外部执行取消不作为读流取消条件，已观察成功及未知调用引用照实保留', async () => {
    const controller = new AbortController()
    const events = (async function* (): AsyncIterable<DriverEvent> {
      controller.abort()
      yield settled()
    })()
    const report = await superviseDriverRun(
      { events, finished: Promise.resolve() },
      handler(),
    ).finished
    expect(controller.signal.aborted).toBe(true)
    expect(report.stream.result).toEqual(result())
    expect(report.exit.status).toBe('fulfilled')
  })
  test('JSON 副本独立冻结，不冻结输入、Driver 句柄、Promise 或不透明错误', async () => {
    const input = {
      type: 'assistant/settled' as const,
      itemId: 'item-1',
      message: {
        type: 'assistant_message' as const,
        status: 'interrupted' as const,
        text: '',
      },
    }
    const originalResult = {
      ...result(),
      indeterminateInvocationIds: ['invocation-1'],
    }
    const cleanup = deferred<void>()
    const reached = deferred<void>()
    const progress = mock(async (event: DriverProgressEvent) => {
      expect(Object.isFrozen(event)).toBe(true)
    })
    const events = (async function* (): AsyncIterable<DriverEvent> {
      yield input
      yield settled(originalResult)
      reached.resolve()
    })()
    const driverRun = { events, finished: cleanup.promise }
    const supervision = superviseDriverRun(driverRun, progress)
    await reached.promise
    originalResult.indeterminateInvocationIds.push('changed')
    input.message.text = 'changed'
    cleanup.resolve()
    const report = await supervision.finished
    expect(report.stream.result?.indeterminateInvocationIds).toEqual([
      'invocation-1',
    ])
    expect(
      Object.isFrozen(report.stream.result?.indeterminateInvocationIds),
    ).toBe(true)
    expect(Object.isFrozen(driverRun)).toBe(false)
    expect(Object.isFrozen(cleanup.promise)).toBe(false)
    expect(Object.isFrozen(input)).toBe(false)
    expect(progress.mock.calls[0]?.[0]).toMatchObject({ message: { text: '' } })
  })
})

describe('协议异常不冒充明确结果', () => {
  test('正常 EOF 没有 settled 时报告 missing-result，finished fulfill 不能补结果', async () => {
    const supervision = superviseDriverRun(run([]), handler())
    expect(await supervision.fault).toEqual({
      source: 'protocol',
      violation: { code: 'missing-result' },
    })
    expect((await supervision.finished).stream).toMatchObject({
      status: 'eof',
      result: null,
      violation: { code: 'missing-result' },
    })
  })
  test('IteratorReturnResult.value 不替代 settled', async () => {
    const events: AsyncIterable<DriverEvent> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ done: true, value: result() }),
      }),
    }
    const report = await superviseDriverRun(
      { events, finished: Promise.resolve() },
      handler(),
    ).finished
    expect(report.stream.result).toBeNull()
    expect(report.stream.violation?.code).toBe('missing-result')
  })
  test('重复 settled 不覆盖首个合法结果，也不因非法多结果停止读流', async () => {
    let drained = false
    const events = (async function* (): AsyncIterable<DriverEvent> {
      yield settled()
      yield settled({
        status: 'failed',
        error: { code: 'OTHER', message: '另一结果' },
        indeterminateInvocationIds: [],
      })
      drained = true
    })()
    const supervision = superviseDriverRun(
      { events, finished: Promise.resolve() },
      handler(),
    )
    expect(await supervision.fault).toEqual({
      source: 'protocol',
      violation: { code: 'duplicate-result' },
    })
    const report = await supervision.finished
    expect(drained).toBe(true)
    expect(report.stream.result).toEqual(result())
    expect(report.stream.violation?.code).toBe('duplicate-result')
  })
  test('结果后继续输出进展为协议异常，不再调用 Controller', async () => {
    const progress = handler()
    const supervision = superviseDriverRun(
      run([settled(), { type: 'status', status: 'running' }]),
      progress,
    )
    expect(await supervision.fault).toEqual({
      source: 'protocol',
      violation: { code: 'event-after-result' },
    })
    expect((await supervision.finished).stream.status).toBe('eof')
    expect(progress).not.toHaveBeenCalled()
  })
  test('异常通知不等 EOF，owner 可及时停止原执行，而监督器继续收尾', async () => {
    const stop = deferred<void>()
    const cleanup = deferred<void>()
    let drained = false
    const events = (async function* (): AsyncIterable<DriverEvent> {
      yield settled()
      yield settled()
      await stop.promise
      drained = true
      cleanup.resolve()
    })()
    const supervision = superviseDriverRun(
      { events, finished: cleanup.promise },
      handler(),
    )
    expect((await supervision.fault)?.source).toBe('protocol')
    expect(drained).toBe(false)
    stop.resolve()
    expect((await supervision.finished).stream.status).toBe('eof')
    expect(drained).toBe(true)
  })
  test('首项协议错误固定，仍捕获后续首个合法结果，不积累全部坏事件', async () => {
    const progress = handler()
    const supervision = superviseDriverRun(
      run([
        { type: 'unknown' },
        { type: 'status', status: 'running' },
        settled(),
        settled(),
      ]),
      progress,
    )
    const report = await supervision.finished
    expect(report.stream.violation?.code).toBe('invalid-event')
    expect(report.stream.result).toEqual(result())
    expect(progress).not.toHaveBeenCalled()
    expect((await supervision.fault)?.source).toBe('protocol')
  })
})

describe('Controller 交付失败与底层句柄异常', () => {
  test('交付失败及时通知，之后继续排空并保留结果，不重跑回调/执行', async () => {
    const cause = new Error('提交未确认')
    const progress = mock(async () => {
      throw cause
    })
    const supervision = superviseDriverRun(
      run([
        { type: 'status', status: 'running' },
        { type: 'status', status: 'waiting_remote' },
        settled(),
      ]),
      progress,
    )
    expect(await supervision.fault).toEqual({ source: 'progress', cause })
    const report = await supervision.finished
    expect(progress).toHaveBeenCalledTimes(1)
    expect(report.stream.progress).toEqual({ status: 'failed', cause })
    expect(report.stream).toMatchObject({
      status: 'eof',
      result: result(),
      violation: null,
    })
  })
  test('同步抛错与异步 reject 都记录交付失败', async () => {
    const cause = new Error('同步异常')
    const progress = mock((): never => {
      throw cause
    })
    const report = await superviseDriverRun(
      run([{ type: 'status', status: 'running' }, settled()]),
      progress,
    ).finished
    expect(report.stream.progress).toEqual({ status: 'failed', cause })
    expect(report.exit.status).toBe('fulfilled')
  })
  test('交付失败和退出 reject 分开保留，不把落库未知当作操作 indeterminate', async () => {
    const cleanup = deferred<void>()
    const deliveryCause = new Error('提交未知')
    const exitCause = new Error('清理未知')
    const supervision = superviseDriverRun(
      run([{ type: 'status', status: 'running' }, settled()], cleanup.promise),
      async () => {
        throw deliveryCause
      },
    )
    expect(await supervision.fault).toEqual({
      source: 'progress',
      cause: deliveryCause,
    })
    cleanup.reject(exitCause)
    const report = await supervision.finished
    expect(report.stream.progress).toEqual({
      status: 'failed',
      cause: deliveryCause,
    })
    expect(report.stream.result?.indeterminateInvocationIds).toEqual([
      'invocation-1',
    ])
    expect(report.exit).toEqual({ status: 'rejected', cause: exitCause })
  })
  test('不透明 cause 不深冻结、不执行 getter、不要求为 JSON', async () => {
    const cause = { nested: {}, self: null as unknown }
    cause.self = cause
    const getter = mock(() => 'secret')
    Object.defineProperty(cause, 'sensitive', { get: getter })
    const report = await superviseDriverRun(
      run([settled()], Promise.reject(cause)),
      handler(),
    ).finished
    expect(report.exit).toEqual({ status: 'rejected', cause })
    expect(getter).not.toHaveBeenCalled()
    expect(Object.isFrozen(cause)).toBe(false)
    expect(Object.isFrozen(cause.nested)).toBe(false)
  })
  test('不调用 DriverRun 附加 dispose 或提前 iterator.return', async () => {
    const close = mock(async () => ({ done: true as const, value: undefined }))
    const dispose = mock(() => {
      throw new Error('不应关闭实例')
    })
    const input = [settled(), settled()]
    let index = 0
    const events: AsyncIterable<DriverEvent> = {
      [Symbol.asyncIterator]: () => ({
        next: async () =>
          index < input.length
            ? { done: false, value: input[index++] as DriverEvent }
            : { done: true, value: undefined },
        return: close,
      }),
    }
    const supervision = superviseDriverRun(
      { events, finished: Promise.resolve(), dispose } as DriverRun,
      handler(),
    )
    await supervision.finished
    expect(close).not.toHaveBeenCalled()
    expect(dispose).not.toHaveBeenCalled()
  })
  test('只调用一次迭代入口且保留原 this，done.value 不作为结果读取', async () => {
    const getter = mock(() => {
      throw new Error('不能读取最终返回值')
    })
    let index = 0
    const end = Object.defineProperty({ done: true }, 'value', {
      get: getter,
    }) as IteratorReturnResult<void>
    const factory = mock(function (this: unknown) {
      expect(this).toBe(events)
      return {
        next: async () =>
          index++ === 0 ? { done: false as const, value: settled() } : end,
      }
    })
    const events = { [Symbol.asyncIterator]: factory }
    const report = await superviseDriverRun(
      { events, finished: Promise.resolve() },
      handler(),
    ).finished
    expect(factory).toHaveBeenCalledTimes(1)
    expect(getter).not.toHaveBeenCalled()
    expect(report.stream.violation).toBeNull()
  })
  test('非法 AsyncIterable 保留退出观察，不能把数组冒充单轮流', async () => {
    const driverRun = {
      events: [settled()],
      finished: Promise.resolve(),
    } as unknown as DriverRun
    const report = await superviseDriverRun(driverRun, handler()).finished
    expect(report.stream.status).toBe('failed')
    expect(report.exit.status).toBe('fulfilled')
  })
  test('finished 必须为原生 Promise，普通返回值/thenable 不提供退出证明', async () => {
    // biome-ignore lint/suspicious/noThenProperty: 故意构造 thenable，验证它不能冒充退出屏障。
    const thenable = { then: () => {} }
    for (const finished of [undefined, {}, thenable]) {
      const report = await superviseDriverRun(
        { events: stream([settled()]), finished } as unknown as DriverRun,
        handler(),
      ).finished
      expect(report.exit.status).toBe('rejected')
      expect(report.stream.result).toEqual(result())
    }
  })
  test('跨 realm 的真实 Promise 也被及时观察，保留实际退出失败', async () => {
    const finished: Promise<void> = runInNewContext(
      'Promise.reject("foreign-exit")',
    )
    const report = await superviseDriverRun(
      run([settled()], finished),
      handler(),
    ).finished
    expect(report.exit).toEqual({ status: 'rejected', cause: 'foreign-exit' })
    expect(report.stream.result).toEqual(result())
  })
  test('读流 getter 抛错也不能抛下已取得的退出屏障', async () => {
    const cleanup = deferred<void>()
    const cause = new Error('句柄读取失败')
    const driverRun = {
      get events(): AsyncIterable<DriverEvent> {
        throw cause
      },
      finished: cleanup.promise,
    }
    const supervision = superviseDriverRun(driverRun, handler())
    expect(await supervision.fault).toEqual({ source: 'stream', cause })
    cleanup.resolve()
    expect((await supervision.finished).exit.status).toBe('fulfilled')
  })
})

describe('闭合进程内事件复用 protocol 校验', () => {
  test.each([
    'created',
    'cancelling',
    'completed',
    'failed',
    'cancelled',
    'interrupted',
    'future',
  ])('普通状态 %s 不允许越过 Controller', async (status) => {
    const report = await superviseDriverRun(
      run([{ type: 'status', status }, settled()]),
      handler(),
    ).finished
    expect(report.stream.violation?.code).toBe('invalid-event')
    expect(report.stream.result).toEqual(result())
  })
  test.each([
    { type: 'assistant/started', itemId: '' },
    { type: 'assistant/text-delta', itemId: 'i', delta: '' },
    { type: 'assistant/text-delta', itemId: 'i', delta: 3 },
    {
      type: 'assistant/settled',
      itemId: 'i',
      message: { type: 'assistant_message', status: 'in_progress', text: '' },
    },
    {
      type: 'assistant/settled',
      itemId: 'i',
      message: {
        type: 'assistant_message',
        status: 'completed',
        text: '',
        secret: true,
      },
    },
    { type: 'status', status: 'running', seq: 2 },
    { type: 'unknown' },
    null,
    'unexpected',
  ])('拒绝非法/额外进展数据：%j', async (input) => {
    const progress = handler()
    const report = await superviseDriverRun(run([input, settled()]), progress)
      .finished
    expect(report.stream.violation?.code).toBe('invalid-event')
    expect(progress).not.toHaveBeenCalled()
  })
  test.each([
    { status: 'created', error: null, indeterminateInvocationIds: [] },
    {
      status: 'completed',
      error: { code: 'x', message: 'x' },
      indeterminateInvocationIds: [],
    },
    {
      status: 'cancelled',
      error: { code: 'x', message: 'x' },
      indeterminateInvocationIds: [],
    },
    { status: 'failed', error: null, indeterminateInvocationIds: [] },
    {
      status: 'failed',
      error: { code: '', message: 'x' },
      indeterminateInvocationIds: [],
    },
    { status: 'interrupted', indeterminateInvocationIds: [] },
    { status: 'completed', error: null },
    { status: 'completed', error: null, indeterminateInvocationIds: [''] },
    {
      status: 'completed',
      error: null,
      indeterminateInvocationIds: 'invocation-1',
    },
    {
      status: 'completed',
      error: null,
      indeterminateInvocationIds: [],
      throughSeq: 5,
    },
  ])('非法 settled 不能冒充结果：%j', async (input) => {
    const report = await superviseDriverRun(
      run([{ type: 'settled', result: input }]),
      handler(),
    ).finished
    expect(report.stream.result).toBeNull()
    expect(report.stream.violation?.code).toBe('invalid-event')
  })
  test.each([
    'getter',
    'hidden',
    'prototype',
    'cycle',
    'sparse',
    'nan',
  ] as const)('复用 JSON 图规则拒绝 %s', async (kind) => {
    const getter = mock(() => 'running')
    const event: Record<string, unknown> = { type: 'status', status: 'running' }
    if (kind === 'getter')
      Object.defineProperty(event, 'status', { get: getter, enumerable: true })
    if (kind === 'hidden') Object.defineProperty(event, 'secret', { value: 1 })
    if (kind === 'prototype') Object.setPrototypeOf(event, { secret: 1 })
    if (kind === 'cycle') event.self = event
    if (kind === 'sparse')
      Object.assign(event, {
        type: 'settled',
        result: { ...result(), indeterminateInvocationIds: new Array(1) },
      })
    if (kind === 'nan') event.status = Number.NaN
    const report = await superviseDriverRun(run([event, settled()]), handler())
      .finished
    expect(report.stream.violation?.code).toBe('invalid-event')
    expect(getter).not.toHaveBeenCalled()
    expect(report.stream.result).toEqual(result())
  })
})
