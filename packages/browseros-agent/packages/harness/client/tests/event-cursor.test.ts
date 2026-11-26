import { expect, test } from 'bun:test'
import type { EventsReadResult } from '@browseros/harness-protocol/app/event-stream'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import type { ItemTextDeltaEvent } from '@browseros/harness-protocol/events/lifecycle'
import { createEventCursor } from '../src/subscriptions/event-cursor'

const scope = { profileId: 'profile-1', threadId: 'thread-1' }

function fact(seq: number): ItemTextDeltaEvent {
  return {
    ...scope,
    eventId: `event-${seq}`,
    schemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
    seq,
    type: 'item/text_delta',
    occurredAt: '2026-11-26T00:00:00.000Z',
    turnId: 'turn-1',
    itemId: 'item-1',
    payload: { previousSeq: 2, textOffset: 0, delta: `正文 ${seq}` },
  }
}

function window(
  afterSeq: number,
  throughSeq: number,
  events: ItemTextDeltaEvent[],
): EventsReadResult & { nextAfterSeq: null } {
  return { ...scope, afterSeq, throughSeq, events, nextAfterSeq: null }
}

test('等待异步应用完成才推进游标，重复事件不再次应用', async () => {
  const entered = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  const applied: number[] = []
  const cursor = createEventCursor({
    ...scope,
    afterSeq: 2,
    async applyEvent(event) {
      applied.push(event.seq)
      if (event.type === 'item/text_delta') event.payload.delta = '消费者修改'
      entered.resolve()
      await done.promise
    },
  })
  const event = fact(3)
  const pending = cursor.apply({ afterSeq: 2, event })
  await entered.promise
  expect(cursor.appliedSeq).toBe(2)
  const [concurrent] = await Promise.allSettled([
    cursor.apply({ afterSeq: 3, event: fact(4) }),
  ])
  expect(concurrent).toMatchObject({
    status: 'rejected',
    reason: { message: 'Harness 游标已有正在应用的事件' },
  })
  done.resolve()
  expect(await pending).toBe('applied')
  expect(cursor.appliedSeq).toBe(3)
  expect(event.payload.delta).toBe('正文 3')
  expect(
    await cursor.apply({
      afterSeq: 2,
      event: {
        ...event,
        payload: { delta: '正文 3', textOffset: 0, previousSeq: 2 },
      },
    }),
  ).toBe('duplicate')
  expect(applied).toEqual([3])
})

test.each([
  [{ ...fact(3), eventId: 'different-id' }, '身份冲突'],
  [{ ...fact(4), eventId: 'event-3' }, '身份冲突'],
  [
    { ...fact(3), payload: { ...fact(3).payload, delta: '修改后的正文' } },
    '内容冲突',
  ],
] as const)('拒绝与已应用事实冲突的消息 %#', async (incoming, detail) => {
  const applied: number[] = []
  const cursor = createEventCursor({
    ...scope,
    afterSeq: 2,
    applyEvent: (event) => {
      applied.push(event.seq)
    },
  })
  await cursor.apply({ afterSeq: 2, event: fact(3) })
  const [outcome] = await Promise.allSettled([
    cursor.apply({ afterSeq: 2, event: incoming }),
  ])
  expect(outcome).toMatchObject({
    status: 'rejected',
    reason: { message: expect.stringContaining(detail) },
  })
  expect(applied).toEqual([3])
  expect(cursor.appliedSeq).toBe(3)
})

test('按 Profile、Thread 和投递边界校验，对无法确认的旧事实明确失败', async () => {
  const applied: number[] = []
  const cursor = createEventCursor({
    ...scope,
    afterSeq: 4,
    applyEvent: (event) => {
      applied.push(event.seq)
    },
  })
  const rejected = await Promise.allSettled([
    cursor.apply({ afterSeq: 4, event: { ...fact(5), profileId: 'other' } }),
  ])
  expect(rejected[0]).toMatchObject({
    status: 'rejected',
    reason: { message: expect.stringContaining('Profile 或 Thread') },
  })
  const [otherThread] = await Promise.allSettled([
    cursor.apply({ afterSeq: 4, event: { ...fact(5), threadId: 'other' } }),
  ])
  expect(otherThread).toMatchObject({
    status: 'rejected',
    reason: { message: expect.stringContaining('Profile 或 Thread') },
  })
  const [gap] = await Promise.allSettled([
    cursor.apply({ afterSeq: 5, event: fact(6) }),
  ])
  expect(gap).toMatchObject({
    status: 'rejected',
    reason: { message: expect.stringContaining('不接续') },
  })
  const [invalidBoundary] = await Promise.allSettled([
    cursor.apply({ afterSeq: 5, event: fact(5) }),
  ])
  expect(invalidBoundary).toMatchObject({
    status: 'rejected',
    reason: { message: expect.stringContaining('晚于投递边界') },
  })
  const [covered] = await Promise.allSettled([
    cursor.apply({ afterSeq: 2, event: fact(3) }),
  ])
  expect(covered).toMatchObject({
    status: 'rejected',
    reason: { message: expect.stringContaining('缺少可核对') },
  })
  expect(cursor.appliedSeq).toBe(4)
  expect(applied).toEqual([])
  expect(await cursor.apply({ afterSeq: 4, event: fact(6) })).toBe('applied')
  expect(cursor.appliedSeq).toBe(6)
})

test('窗口回放和实时投递共享去重记录，完整的稀疏窗口可以确认上界', async () => {
  const applied: number[] = []
  const cursor = createEventCursor({
    ...scope,
    afterSeq: 2,
    applyEvent: (event) => {
      applied.push(event.seq)
    },
  })
  const replay = window(2, 7, [fact(3), fact(5)])
  await cursor.applyWindow(replay)
  expect(cursor.appliedSeq).toBe(7)
  await cursor.applyWindow(replay)
  expect(await cursor.apply({ afterSeq: 3, event: fact(5) })).toBe('duplicate')
  expect(await cursor.apply({ afterSeq: 7, event: fact(8) })).toBe('applied')
  expect(applied).toEqual([3, 5, 8])
  expect(cursor.appliedSeq).toBe(8)
})

test('重叠稀疏窗口从已确认水位应用新事实，实时投递仍校验接续边界', async () => {
  const applied: number[] = []
  const cursor = createEventCursor({
    ...scope,
    afterSeq: 2,
    applyEvent(event) {
      applied.push(event.seq)
    },
  })
  await cursor.applyWindow(window(2, 4, [fact(3)]))
  expect(cursor.appliedSeq).toBe(4)
  // 实时消息的接续边界仍须明确等于当前游标。
  await expect(cursor.apply({ afterSeq: 3, event: fact(5) })).rejects.toThrow(
    '不接续',
  )

  await cursor.applyWindow(window(2, 6, [fact(3), fact(5)]))
  expect(applied).toEqual([3, 5])
  expect(cursor.appliedSeq).toBe(6)
})

test('已确认的空区间可以接续重叠窗口，区间内首次出现的事实仍拒绝', async () => {
  const applied: number[] = []
  const cursor = createEventCursor({
    ...scope,
    afterSeq: 2,
    applyEvent(event) {
      applied.push(event.seq)
    },
  })
  await cursor.applyWindow(window(2, 4, []))
  await expect(
    cursor.applyWindow(window(2, 6, [fact(4), fact(5)])),
  ).rejects.toThrow('缺少可核对')
  expect(applied).toEqual([])
  expect(cursor.appliedSeq).toBe(4)

  await cursor.applyWindow(window(2, 6, [fact(5)]))
  expect(applied).toEqual([5])
  expect(cursor.appliedSeq).toBe(6)
})

test('回放中途应用失败时保留最后成功位置，并可从该处恢复', async () => {
  const reason = new Error('消费者应用失败')
  let fail = true
  const applied: number[] = []
  const cursor = createEventCursor({
    ...scope,
    afterSeq: 2,
    async applyEvent(event) {
      if (fail && event.seq === 4) throw reason
      applied.push(event.seq)
    },
  })
  const outcomes = await Promise.allSettled([
    cursor.applyWindow(window(2, 8, [fact(3), fact(4), fact(5)])),
  ])
  expect(outcomes).toEqual([{ status: 'rejected', reason }])
  expect(applied).toEqual([3])
  expect(cursor.appliedSeq).toBe(3)
  fail = false
  await cursor.applyWindow(window(3, 8, [fact(4), fact(5)]))
  expect(applied).toEqual([3, 4, 5])
  expect(cursor.appliedSeq).toBe(8)
})

test('未读完的窗口和起点越界的窗口均不改变游标', async () => {
  const applied: number[] = []
  const cursor = createEventCursor({
    ...scope,
    afterSeq: 2,
    applyEvent: (event) => {
      applied.push(event.seq)
    },
  })
  const [partial] = await Promise.allSettled([
    Reflect.apply(cursor.applyWindow, undefined, [
      { ...window(2, 8, [fact(3)]), nextAfterSeq: 3 },
    ]),
  ])
  expect(partial).toMatchObject({
    status: 'rejected',
    reason: { message: expect.stringContaining('读取到末页') },
  })
  const [gap] = await Promise.allSettled([cursor.applyWindow(window(4, 8, []))])
  expect(gap).toMatchObject({
    status: 'rejected',
    reason: { message: expect.stringContaining('起点超出') },
  })
  expect(applied).toEqual([])
  expect(cursor.appliedSeq).toBe(2)
  await cursor.applyWindow(window(2, 4, []))
  expect(cursor.appliedSeq).toBe(4)
})
