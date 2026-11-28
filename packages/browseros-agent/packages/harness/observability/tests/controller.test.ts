import { describe, expect, test } from 'bun:test'
import type {
  DiagnosticRecord,
  MetricSample,
  ObservationDelivery,
} from '@browseros/harness-core-api/ports/observability'
import { createObservabilityController } from '../src/controller'

const record: DiagnosticRecord = {
  observedAt: 123,
  level: 'info',
  operation: 'turn/admit',
  context: { hostEpoch: 'epoch', scope: 'host', span: null },
  message: 'created',
  error: null,
  event: null,
}
const options = (ms = 2000) => ({
  signal: new AbortController().signal,
  deadlineAt: Date.now() + ms,
})
const queued = { status: 'queued' } as const
const dropped = (
  reason: Extract<ObservationDelivery, { status: 'dropped' }>['reason'],
): ObservationDelivery => ({ status: 'dropped', reason })

describe('本地观察队列', () => {
  test('同步接纳包含在途 write；后端阻塞时达到条数上限立即拒收', async () => {
    const gate = Promise.withResolvers<void>()
    let writes = 0
    const c = createObservabilityController({
      maxRecords: 2,
      sink: {
        async write() {
          writes++
          await gate.promise
        },
      },
    })
    const { emit } = c.observability.diagnostics
    expect(emit(record)).toEqual(queued)
    expect(writes).toBe(0)
    await Promise.resolve()
    expect(writes).toBe(1)
    expect(emit(record)).toEqual(queued)
    expect(emit(record)).toEqual(dropped('capacity'))
    const timeout = await c.flush(options(5))
    expect(timeout).toMatchObject({
      status: 'incomplete',
      reason: 'deadline',
      remainingRecords: 2,
      stats: { lossUnknown: true, droppedRecords: 1 },
    })
    gate.resolve()
    expect(await c.shutdown(options())).toMatchObject({
      status: 'drained',
      remainingRecords: 0,
      stats: { droppedRecords: 1 },
    })
    expect(writes).toBe(2)
  })

  test('按脱敏后实际 UTF-8 字节整体接纳，含在途字节', async () => {
    const source = { ...record, error: { code: 'sensitive', message: '绝密' } }
    const safe = {
      ...source,
      error: { code: 'operation-error', message: '操作异常' },
    }
    const bytes = Buffer.byteLength(JSON.stringify(safe))
    for (const limit of [bytes - 1, bytes, bytes * 2 - 1]) {
      const c = createObservabilityController({
        maxBytes: limit,
        sink: { write() {} },
      })
      const emit = c.observability.diagnostics.emit
      expect(emit(source)).toEqual(limit < bytes ? dropped('capacity') : queued)
      expect(emit(source)).toEqual(dropped('capacity'))
      await c.flush(options())
      expect(emit(source)).toEqual(limit < bytes ? dropped('capacity') : queued)
      await c.shutdown(options())
    }
  })

  test('先白名单物化再排队，忽略额外正文，替换任意消息及错误，拒绝无效关联和指标', async () => {
    const written: (DiagnosticRecord | MetricSample)[] = []
    const c = createObservabilityController({
      sink: {
        write(row) {
          written.push(row)
        },
      },
    })
    const secret = 'fake-key-long-secret'
    const source = {
      ...record,
      message: secret,
      context: { ...record.context, prompt: secret },
      error: { code: secret, message: secret },
      dom: secret,
    }
    expect(c.observability.diagnostics.emit(source)).toEqual(queued)
    source.context.hostEpoch = 'mutated'
    const sample = {
      name: 'model.tokens',
      kind: 'counter',
      unit: 'tokens',
      labels: { direction: 'input', token: secret },
      value: 30,
    } as const
    expect(c.observability.metrics.record(sample)).toEqual(queued)
    expect(c.observability.metrics.record({ ...sample, value: -1 })).toEqual(
      dropped('invalid'),
    )
    expect(
      c.observability.metrics.record({
        ...sample,
        labels: { direction: secret },
      } as never),
    ).toEqual(dropped('invalid'))
    expect(
      c.observability.diagnostics.emit({
        ...record,
        context: { ...record.context, hostEpoch: 'x'.repeat(161) },
      }),
    ).toEqual(dropped('invalid'))
    expect(
      c.observability.diagnostics.emit({
        ...record,
        event: {
          schemaVersion: 1,
          eventId: 'ev',
          seq: 1,
          threadId: 'wrong',
          profileId: 'wrong',
        },
      }),
    ).toEqual(dropped('invalid'))
    await c.shutdown(options())
    expect(written).toHaveLength(2)
    expect(written[0]).toMatchObject({
      context: record.context,
      message: 'turn/admit',
      error: { code: 'operation-error' },
    })
    expect(JSON.stringify(written)).not.toContain(secret)
    expect(c.readStats().droppedRecords).toBe(4)
  })

  test('flush 固定调用时边界，后续阻塞写入和 sink.flush 串行', async () => {
    const flushing = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>(),
      next = Promise.withResolvers<void>()
    const order: string[] = []
    const c = createObservabilityController({
      sink: {
        async write(row) {
          if (!('message' in row)) throw Error()
          order.push(row.message)
          if (row.message === 'completed') await next.promise
        },
        async flush() {
          order.push('flush')
          flushing.resolve()
          await release.promise
        },
      },
    })
    c.observability.diagnostics.emit(record)
    const first = c.flush(options()),
      concurrent = c.flush(options())
    await flushing.promise
    c.observability.diagnostics.emit({ ...record, message: 'completed' })
    expect(order).toEqual(['created', 'flush'])
    release.resolve()
    expect((await first).status).toBe('drained')
    expect((await concurrent).status).toBe('drained')
    expect(order).toEqual(['created', 'flush', 'completed'])
    next.resolve()
    await c.shutdown(options())
    expect(order.at(-1)).toBe('flush')
  })

  test('带内部缓存的 sink 排空逾期后保留未知尾部，迟到失败可由下次 flush 接续', async () => {
    const gate = Promise.withResolvers<void>()
    let attempts = 0
    const c = createObservabilityController({
      sink: {
        write() {},
        flush() {
          if (++attempts === 1) return gate.promise
        },
      },
    })
    c.observability.diagnostics.emit(record)
    expect(await c.flush(options(10))).toMatchObject({
      status: 'incomplete',
      reason: 'deadline',
      remainingRecords: null,
    })
    gate.reject(new Error('迟到的缓存异常'))
    await Bun.sleep(0)
    expect(await c.flush(options())).toMatchObject({
      status: 'drained',
      stats: { lossUnknown: true },
    })
    await c.shutdown(options())
    expect(attempts).toBe(2)
  })

  test('单条同步抛错和异步拒绝分别记一次，后续仍投递', async () => {
    let n = 0
    const c = createObservabilityController({
      sink: {
        write() {
          if (++n === 1) throw Error()
          if (n === 2) return Promise.reject(Error())
        },
      },
    })
    for (let i = 0; i < 3; i++)
      expect(c.observability.diagnostics.emit(record)).toEqual(queued)
    expect(await c.shutdown(options())).toMatchObject({
      status: 'drained',
      stats: { droppedRecords: 2 },
    })
    expect(n).toBe(3)
  })

  test('关闭同步拒收，并发等待独立超时或取消，迟到拒绝只关闭一次', async () => {
    const gate = Promise.withResolvers<void>()
    let closes = 0
    const c = createObservabilityController({
      sink: {
        write() {},
        shutdown() {
          closes++
          return gate.promise
        },
      },
    })
    const slow = c.shutdown(options()),
      timeout = c.shutdown(options(5))
    const abort = new AbortController()
    const cancelled = c.shutdown({ ...options(), signal: abort.signal })
    abort.abort()
    expect(c.observability.diagnostics.emit(record)).toEqual(dropped('closed'))
    expect(await cancelled).toMatchObject({
      status: 'incomplete',
      reason: 'cancelled',
    })
    expect(await timeout).toMatchObject({
      status: 'incomplete',
      reason: 'deadline',
    })
    gate.reject(new Error('迟到拒绝'))
    expect(await slow).toMatchObject({
      status: 'incomplete',
      reason: 'sink-unavailable',
      stats: { lossUnknown: true, droppedRecords: 1 },
    })
    expect(await c.shutdown(options())).toMatchObject({
      status: 'incomplete',
      reason: 'sink-unavailable',
    })
    expect(closes).toBe(1)
  })

  test('无 exporter 时返回 disabled；关闭后返回 closed，统计独立累计', async () => {
    const c = createObservabilityController()
    expect(c.observability.diagnostics.emit(record)).toEqual(
      dropped('disabled'),
    )
    expect(
      c.observability.tracer.start({
        operation: 'turn/admit',
        context: record.context,
        links: [],
      }),
    ).toBeNull()
    await c.shutdown(options())
    expect(c.observability.diagnostics.emit(record)).toEqual(dropped('closed'))
    expect(c.readStats()).toMatchObject({
      droppedRecords: 3,
      sampledOutRecords: 0,
    })
  })
})
