import { describe, expect, expectTypeOf, test } from 'bun:test'
import { z } from 'zod'
import { InitializeResultSchema } from '../../src/app/initialize'
import { ThreadItemSchema } from '../../src/app/item'
import {
  createHarnessEventSchema,
  EventTimestampSchema,
  HARNESS_EVENT_SCHEMA_VERSION,
  type HarnessEvent,
  type HarnessEventEnvelope,
  HarnessEventEnvelopeSchema,
  HarnessEventEnvelopeShape,
  HarnessEventSchema,
  HarnessEventTypeSchema,
  type ThreadEventCursor,
  ThreadEventCursorSchema,
  type ThreadEventSeq,
  ThreadEventSeqSchema,
} from '../../src/events/envelope'
import { JsonValueSchema } from '../../src/rpc/schema'
import initializeFixture from '../app/fixtures/initialize.json'
import itemFixtures from '../app/fixtures/item.json'
import fixtures from './fixtures/envelope.json'

/** envelope 只包含公共元数据，完整事件另外要求名称与载荷。 */
describe('公共事件元数据', () => {
  test('公共元数据保留身份、执行关联与 UTC 时间', () => {
    const parsed = HarnessEventEnvelopeSchema.parse(fixtures.metadata)
    expect<unknown>(parsed).toEqual(fixtures.metadata)
    expect<unknown>(
      HarnessEventEnvelopeSchema.parse(JSON.parse(JSON.stringify(parsed))),
    ).toEqual(parsed)
  })

  test('线程级事件可省略全部可选关联，不会自动补值', () => {
    const {
      turnId: _turnId,
      itemId: _itemId,
      causationId: _causationId,
      ...metadata
    } = fixtures.metadata
    const parsed = HarnessEventEnvelopeSchema.parse(metadata)
    expect(Object.hasOwn(parsed, 'turnId')).toBe(false)
    expect(Object.hasOwn(parsed, 'itemId')).toBe(false)
    expect(Object.hasOwn(parsed, 'causationId')).toBe(false)
  })

  test('线程级 Item 可以有 itemId 而没有 Turn', () => {
    const { turnId: _turnId, ...metadata } = fixtures.metadata
    expect(HarnessEventEnvelopeSchema.parse(metadata).itemId).toBe('item_1')
  })

  test('公共元数据的必填字段不能省略', () => {
    for (const key of [
      'schemaVersion',
      'eventId',
      'profileId',
      'threadId',
      'seq',
      'occurredAt',
    ]) {
      const metadata: Record<string, unknown> = { ...fixtures.metadata }
      delete metadata[key]
      expect(HarnessEventEnvelopeSchema.safeParse(metadata).success).toBe(false)
    }
  })

  test.each([
    { schemaVersion: 0 },
    { schemaVersion: 2 },
    { schemaVersion: '1' },
    { eventId: '' },
    { eventId: 0 },
    { profileId: '' },
    { threadId: '' },
    { turnId: '' },
    { turnId: null },
    { turnId: undefined },
    { itemId: '' },
    { itemId: null },
    { itemId: undefined },
    { causationId: '' },
    { causationId: null },
    { causationId: undefined },
    { seq: 0 },
    { aggregateType: 'job' },
    { aggregateId: 'job_1' },
    { catalogRevision: 'rev_1' },
    { hostEpoch: 'host_1' },
  ])('拒绝错版、无效身份及额外领域/传输字段 %#', (changes) => {
    expect(
      HarnessEventEnvelopeSchema.safeParse({ ...fixtures.metadata, ...changes })
        .success,
    ).toBe(false)
  })

  test('元数据 Schema 不接收完整事件或 RPC 字段', () => {
    expect(
      HarnessEventEnvelopeSchema.safeParse(fixtures.correlatedEvent).success,
    ).toBe(false)
    expect(
      HarnessEventEnvelopeSchema.safeParse({
        ...fixtures.metadata,
        jsonrpc: '2.0',
        id: 0,
      }).success,
    ).toBe(false)
  })
})

/** 事实序号从 1 开始，读取边界可以从 0 开始，二者都使用安全整数。 */
describe('Thread 事件序号与读取边界', () => {
  test.each([1, Number.MAX_SAFE_INTEGER])(
    '序号和读取边界均允许 %s',
    (value) => {
      expect(ThreadEventSeqSchema.parse(value)).toBe(value)
      expect(ThreadEventCursorSchema.parse(value)).toBe(value)
    },
  )

  test('读取边界 0 不代表存在 seq=0 的已提交事件', () => {
    expect(ThreadEventCursorSchema.parse(0)).toBe(0)
    expect(ThreadEventSeqSchema.safeParse(0).success).toBe(false)
  })

  test.each([
    -1,
    0.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    '1',
    null,
    undefined,
  ])('拒绝非法事件序号或读取边界 %s', (value) => {
    expect(ThreadEventSeqSchema.safeParse(value).success).toBe(false)
    expect(ThreadEventCursorSchema.safeParse(value).success).toBe(false)
  })

  test('不同 Thread 可以各自具有 seq=1，不产生全局排序承诺', () => {
    const first = HarnessEventSchema.parse(fixtures.threadEvent)
    const second = HarnessEventSchema.parse({
      ...fixtures.threadEvent,
      eventId: 'event_other_1',
      threadId: 'thr_other',
    })
    expect(second.threadId).not.toBe(first.threadId)
    expect(second.seq).toBe(first.seq)
  })
})

/** 时间格式固定为 UTC 三位毫秒，不做隐式转换或依赖客户端本机时钟。 */
describe('事件时间格式', () => {
  test.each([
    '2026-11-01T00:00:00.000Z',
    '2024-02-29T23:59:59.999Z',
    new Date(0).toISOString(),
  ])('接受规范 UTC 时间 %s', (value) => {
    expect(EventTimestampSchema.parse(value)).toBe(value)
  })

  test.each([
    '',
    1793491200000,
    '2026-11-01',
    '2026-11-01T00:00:00Z',
    '2026-11-01T00:00:00.0Z',
    '2026-11-01T00:00:00.0000Z',
    '2026-11-01T00:00:00.000',
    '2026-11-01T08:00:00.000+08:00',
    '2026-11-01T00:00:00.000+00:00',
    '2026-02-29T00:00:00.000Z',
    '2026-13-01T00:00:00.000Z',
    '2026-11-01T24:00:00.000Z',
  ])('拒绝非规范、无时区或无效日期 %#', (value) => {
    expect(EventTimestampSchema.safeParse(value).success).toBe(false)
    expect(
      HarnessEventSchema.safeParse({
        ...fixtures.threadEvent,
        occurredAt: value,
      }).success,
    ).toBe(false)
  })
})

/** 基础 Schema 负责完整格式，具体名称与载荷必须经过业务 Schema。 */
describe('完整事件基础格式', () => {
  test.each([
    fixtures.threadEvent,
    fixtures.correlatedEvent,
    fixtures.unregisteredEvent,
  ])('合法基础格式可以 JSON 往返 %#', (input) => {
    const before = structuredClone(input)
    const event = HarnessEventSchema.parse(input)
    expect<unknown>(event).toEqual(before)
    expect<unknown>(
      HarnessEventSchema.parse(JSON.parse(JSON.stringify(event))),
    ).toEqual(before)
    expect(input).toEqual(before)
  })

  test.each(
    [null, 0, false, 'text', [], { nested: [1, true] }].map((payload) => ({
      payload,
    })),
  )('基础载荷允许合法 JSON，不擅自规定具体事件的数据 %#', ({ payload }) => {
    expect<unknown>(
      HarnessEventSchema.parse({ ...fixtures.threadEvent, payload }).payload,
    ).toEqual(payload)
  })

  test.each([
    { type: '' },
    { type: null },
    { payload: undefined },
    { payload: Infinity },
    { payload: new Date() },
    { method: 'thread/event' },
    { jsonrpc: '2.0' },
    { ignorable: true },
  ])('拒绝无效名称、载荷或未定义标记 %#', (changes) => {
    expect(
      HarnessEventSchema.safeParse({ ...fixtures.threadEvent, ...changes })
        .success,
    ).toBe(false)
  })

  test('名称和载荷字段都必须显式提供', () => {
    const { type: _type, ...withoutType } = fixtures.threadEvent
    const { payload: _payload, ...withoutPayload } = fixtures.threadEvent
    expect(HarnessEventSchema.safeParse(withoutType).success).toBe(false)
    expect(HarnessEventSchema.safeParse(withoutPayload).success).toBe(false)
  })
})

/** 工厂固定事件名称，并以业务 Schema 细化载荷且守住输出 JSON 边界。 */
describe('具名事件工厂', () => {
  const schema = createHarnessEventSchema(
    'example/text_changed',
    z.strictObject({ text: z.string() }),
  )

  test('固定名称与具体载荷字段，保留公共元数据', () => {
    const event = schema.parse(fixtures.correlatedEvent)
    expect(event.type).toBe('example/text_changed')
    expect(event.payload.text).toBe(fixtures.correlatedEvent.payload.text)
    expect(event.itemId).toBe('item_1')
    expectTypeOf(event.type).toEqualTypeOf<'example/text_changed'>()
    expectTypeOf(event.payload.text).toEqualTypeOf<string>()
  })

  test('基础格式接受的未知事件不能通过具体业务 Schema', () => {
    expect(
      HarnessEventSchema.safeParse(fixtures.unregisteredEvent).success,
    ).toBe(true)
    expect(schema.safeParse(fixtures.unregisteredEvent).success).toBe(false)
  })

  test.each([
    { type: 'example/thread_fact' },
    { schemaVersion: 2 },
    { payload: {} },
    { payload: { text: 1 } },
    { payload: { text: 'x', extra: true } },
    { payload: null },
  ])('拒绝不属于当前事件的名称、版本或载荷 %#', (changes) => {
    expect(
      schema.safeParse({ ...fixtures.correlatedEvent, ...changes }).success,
    ).toBe(false)
  })

  test('无效的固定事件名在构建 Schema 时被拒绝', () => {
    expect(() => createHarnessEventSchema('', JsonValueSchema)).toThrow()
    expect(HarnessEventTypeSchema.parse('example/custom')).toBe(
      'example/custom',
    )
  })

  test('业务回退不能让完整事件省略 payload', () => {
    const fallbackSchema = createHarnessEventSchema(
      'example/fallback',
      z.string().catch('fallback'),
    )
    const { payload: _payload, ...metadata } = fixtures.threadEvent
    expect(
      fallbackSchema.safeParse({ ...metadata, type: 'example/fallback' })
        .success,
    ).toBe(false)
    expect(
      fallbackSchema.parse({
        ...metadata,
        type: 'example/fallback',
        payload: 'text',
      }).payload,
    ).toBe('text')
  })

  test('业务转换发生数值溢出时拒绝非 JSON 输出', () => {
    const overflowSchema = createHarnessEventSchema(
      'example/overflow',
      z.number().transform((value) => value * 2),
    )
    expect(
      overflowSchema.safeParse({
        ...fixtures.threadEvent,
        type: 'example/overflow',
        payload: Number.MAX_VALUE,
      }).success,
    ).toBe(false)
  })

  test('业务转换生成 getter 时拒绝输出，且不执行 getter', () => {
    let reads = 0
    const transformedSchema = createHarnessEventSchema(
      'example/transformed',
      z.string().transform(() =>
        Object.defineProperty({ text: 'x' }, 'text', {
          enumerable: true,
          get() {
            reads += 1
            return 'unsafe'
          },
        }),
      ),
    )
    expect(
      transformedSchema.safeParse({
        ...fixtures.threadEvent,
        type: 'example/transformed',
        payload: 'text',
      }).success,
    ).toBe(false)
    expect(reads).toBe(0)
  })
})

/** 具体事件可复用公共字段并收紧关联，初始化与 Item 继续使用同一版本/身份语义。 */
describe('与现有协议组合', () => {
  test('初始化事件版本与当前 envelope 版本分别报告及验证', () => {
    const initialized = InitializeResultSchema.parse(
      initializeFixture.response.result,
    )
    expect(initialized.eventSchemaVersion).toBe(HARNESS_EVENT_SCHEMA_VERSION)
    expect(HarnessEventSchema.parse(fixtures.threadEvent).schemaVersion).toBe(
      HARNESS_EVENT_SCHEMA_VERSION,
    )
    expect(
      HarnessEventSchema.safeParse({
        ...fixtures.threadEvent,
        schemaVersion: 2,
      }).success,
    ).toBe(false)
  })

  test('业务事件可以组合完整 ThreadItem，并保留实际范围和投影序号', () => {
    const item = ThreadItemSchema.parse({
      ...itemFixtures.base,
      payload: itemFixtures.payloads.assistantMessage,
    })
    const itemSchema = createHarnessEventSchema(
      'example/item_snapshot',
      ThreadItemSchema,
    )
    const event = itemSchema.parse({
      schemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
      eventId: 'event_item_22',
      profileId: item.profileId,
      threadId: item.threadId,
      seq: item.lastSeq,
      turnId: item.turnId,
      itemId: item.itemId,
      occurredAt: new Date(item.updatedAt).toISOString(),
      type: 'example/item_snapshot',
      payload: item,
    })
    expect(event.payload.lastSeq).toBe(event.seq)
    expect(event.payload.profileId).toBe(event.profileId)
    expect(event.payload.threadId).toBe(event.threadId)
    expect(event.itemId).toBe(event.payload.itemId)
  })

  test('共享字段可以安全地收紧为必须携带 Turn/Item 的具体事件', () => {
    const requiredSchema = JsonValueSchema.pipe(
      z.strictObject({
        ...HarnessEventEnvelopeShape,
        turnId: z.string().min(1),
        itemId: z.string().min(1),
        type: z.literal('example/text_changed'),
        payload: z.strictObject({ text: z.string() }),
      }),
    )
    const { turnId: _turnId, ...withoutTurn } = fixtures.correlatedEvent
    const { itemId: _itemId, ...withoutItem } = fixtures.correlatedEvent
    expect(requiredSchema.safeParse(withoutTurn).success).toBe(false)
    expect(requiredSchema.safeParse(withoutItem).success).toBe(false)
    expect(requiredSchema.parse(fixtures.correlatedEvent).turnId).toBe('turn_1')
  })

  test('先拒绝输入中的嵌套 getter，且不触发读取', () => {
    let reads = 0
    const payload = { text: 'x' }
    Object.defineProperty(payload, 'text', {
      enumerable: true,
      get() {
        reads += 1
        return 'unsafe'
      },
    })
    expect(
      HarnessEventSchema.safeParse({ ...fixtures.correlatedEvent, payload })
        .success,
    ).toBe(false)
    const concrete = createHarnessEventSchema(
      'example/text_changed',
      z.strictObject({ text: z.string() }),
    )
    expect(
      concrete.safeParse({ ...fixtures.correlatedEvent, payload }).success,
    ).toBe(false)
    expect(reads).toBe(0)
  })

  test('Schema 推导与独立泛型类型保持一致，不形成自引用', () => {
    const metadata: HarnessEventEnvelope = HarnessEventEnvelopeSchema.parse(
      fixtures.metadata,
    )
    const sequence: ThreadEventSeq = ThreadEventSeqSchema.parse(metadata.seq)
    const cursor: ThreadEventCursor = ThreadEventCursorSchema.parse(0)
    const specific = createHarnessEventSchema(
      'example/text_changed',
      z.strictObject({ text: z.string() }),
    )
    const event: HarnessEvent<'example/text_changed', { text: string }> =
      specific.parse(fixtures.correlatedEvent)
    expectTypeOf(sequence).toEqualTypeOf<number>()
    expectTypeOf(cursor).toEqualTypeOf<number>()
    expectTypeOf(event.type).toEqualTypeOf<'example/text_changed'>()
    expectTypeOf(event.turnId).toEqualTypeOf<string | undefined>()
  })
})
