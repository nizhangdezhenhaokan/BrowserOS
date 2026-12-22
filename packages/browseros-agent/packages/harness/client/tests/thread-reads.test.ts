import { expect, test } from 'bun:test'
import type { EventsReadResult } from '@browseros/harness-protocol/app/event-stream'
import type { HistoryReadResult } from '@browseros/harness-protocol/app/history'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import type { HarnessRequest } from '@browseros/harness-protocol/app/methods'
import { HarnessRequestSchema } from '@browseros/harness-protocol/app/schema'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type { TurnSnapshot } from '@browseros/harness-protocol/app/turn'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import { HARNESS_RPC_ERROR_CODE } from '@browseros/harness-protocol/rpc/errors'
import type { JsonRpcResponse } from '@browseros/harness-protocol/rpc/messages'
import {
  HARNESS_PROTOCOL_VERSION,
  JSON_RPC_VERSION,
} from '@browseros/harness-protocol/rpc/version'
import { createRpcRequests, JsonRpcResponseError } from '../src/rpc/requests'
import { createThreadReads } from '../src/services/thread-reads'

const scope = { profileId: 'profile-1', threadId: 'thread-1' }
const { threadId } = scope
const snapshot: ThreadSnapshot = {
  thread: {
    ...scope,
    agentDefinitionId: 'agent-1',
    driver: 'native-loop',
    title: '',
    archived: false,
    origin: { type: 'root' },
    createdAt: 1,
    updatedAt: 1,
  },
  throughSeq: 4,
  activeTurnId: 'turn-1',
}
const turnSnapshot: TurnSnapshot = {
  turn: {
    threadId,
    turnId: 'turn-1',
    clientRequestId: 'request-1',
    driver: 'native-loop',
    status: 'created',
    acceptedSeq: 2,
    createdAt: 1,
    startedAt: null,
    completedAt: null,
    error: null,
  },
  throughSeq: 4,
}

function item(seq: number, itemId = `item-${seq}`): ThreadItem {
  return {
    ...scope,
    itemId,
    turnId: null,
    createdAt: seq,
    updatedAt: seq,
    createdSeq: seq,
    lastSeq: seq,
    payload: {
      type: 'user_message',
      content: [{ type: 'text', text: '正文' }],
    },
  }
}

function event(seq: number, eventId = `event-${seq}`) {
  return {
    ...scope,
    schemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
    eventId,
    seq,
    occurredAt: '2026-11-26T00:00:00.000Z',
    turnId: 'turn-1',
    itemId: 'item-1',
    type: 'item/text_delta',
    payload: { previousSeq: 2, textOffset: 0, delta: '正文' },
  } satisfies EventsReadResult['events'][number]
}

type Reply = Omit<JsonRpcResponse, 'id' | 'jsonrpc'>

function fixture(respond: (request: HarnessRequest) => Reply | undefined) {
  const seen: HarnessRequest[] = []
  const connection = new AbortController()
  const initialization: InitializeResult = {
    protocolVersion: HARNESS_PROTOCOL_VERSION,
    eventSchemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
    hostEpoch: 'host-1',
    serverInfo: { name: 'test', version: '1' },
    session: {
      connectionId: 'connection-1',
      profileId: scope.profileId,
      subjectId: 'subject-1',
    },
    capabilities: {
      drivers: [],
      transport: {
        kind: 'websocket',
        subscriptions: false,
        maxMessageBytes: 1024,
        maxSubscriptionsPerConnection: 0,
      },
    },
  }
  const rpc = createRpcRequests({
    signal: connection.signal,
    send(text): void {
      const request = HarnessRequestSchema.parse(JSON.parse(text))
      seen.push(request)
      const reply = respond(request)
      if (reply)
        rpc.receive(
          JSON.stringify({
            jsonrpc: JSON_RPC_VERSION,
            id: request.id,
            ...reply,
          }),
        )
    },
  })
  return {
    attachment: { rpc, initialization, signal: connection.signal },
    connection,
    seen,
  }
}

test('Thread 和 Turn 返回各自的快照，并核对请求目标和 Host Profile', async () => {
  const { attachment } = fixture((request) => ({
    result: request.method === 'thread/read' ? snapshot : turnSnapshot,
  }))
  const reads = createThreadReads(() => attachment)
  expect(await reads.readThread({ threadId })).toEqual(snapshot)
  expect(await reads.readTurn({ threadId, turnId: 'turn-1' })).toEqual(
    turnSnapshot,
  )
  await expect(reads.readTurn({ threadId, turnId: 'turn-2' })).rejects.toThrow(
    '目标 Thread 或 Turn',
  )
  const wrongProfile = fixture(() => ({
    result: { ...snapshot, thread: { ...snapshot.thread, profileId: 'other' } },
  }))
  const otherReads = createThreadReads(() => wrongProfile.attachment)
  await expect(otherReads.readThread({ threadId })).rejects.toThrow('Profile')
})

test('读完所有历史页才返回 Item，在新提交后仍读取原 throughSeq', async () => {
  const records = [item(2), item(4)]
  const { attachment, seen } = fixture((request) => {
    if (request.method !== 'history/read') throw new Error('应读取历史')
    const { cursor, throughSeq = records.length * 2 } = request.params
    const visible = records.filter((row) => row.createdSeq <= throughSeq)
    const start = cursor === undefined ? 0 : 1
    const result: HistoryReadResult = {
      ...scope,
      throughSeq,
      items: visible.slice(start, start + 1),
      nextCursor: start + 1 < visible.length ? 'opaque' : null,
    }
    if (start === 0) records.push(item(6))
    return { result }
  })
  const reads = createThreadReads(() => attachment)
  const result = await reads.readHistory({ threadId, limit: 1 })
  expect(result).toEqual({
    ...scope,
    throughSeq: 4,
    items: records.slice(0, 2),
    nextCursor: null,
  })
  expect(seen.map(({ params }) => params)).toEqual([
    { threadId, limit: 1 },
    { threadId, limit: 1, throughSeq: 4, cursor: 'opaque' },
  ])
})

test('事件分页沿数字游标续读并保留原起点，接受契约允许的稀疏窗口', async () => {
  const facts = [event(3), event(5)]
  const { attachment, seen } = fixture((request) => {
    if (request.method !== 'events/read') throw new Error('应读取事件')
    const { afterSeq } = request.params
    const throughSeq = request.params.throughSeq ?? facts.at(-1)?.seq ?? 0
    const visible = facts.filter(
      ({ seq }) => seq > afterSeq && seq <= throughSeq,
    )
    const result: EventsReadResult = {
      ...scope,
      throughSeq,
      afterSeq,
      events: visible.slice(0, 1),
      nextAfterSeq: visible.length > 1 ? (visible[0]?.seq ?? null) : null,
    }
    if (afterSeq === 2) facts.push(event(6))
    return { result }
  })
  const reads = createThreadReads(() => attachment)
  expect(await reads.readEvents({ threadId, afterSeq: 2, limit: 1 })).toEqual({
    ...scope,
    afterSeq: 2,
    throughSeq: 5,
    events: facts.slice(0, 2),
    nextAfterSeq: null,
  })
  expect(seen.map(({ params }) => params)).toEqual([
    { threadId, afterSeq: 2, limit: 1 },
    { threadId, afterSeq: 3, limit: 1, throughSeq: 5 },
  ])
})

const firstHistoryPage: HistoryReadResult = {
  ...scope,
  throughSeq: 6,
  items: [item(3)],
  nextCursor: 'cursor-1',
}
const lastHistoryPage: HistoryReadResult = {
  ...scope,
  throughSeq: 6,
  items: [item(4)],
  nextCursor: null,
}

test.each([
  ['固定上界漂移', { throughSeq: 7 }, '固定 throughSeq'],
  ['页过大', { items: [item(4), item(5)] }, '超出请求的页大小'],
  ['游标循环', { nextCursor: 'cursor-1' }, '分页游标重复'],
  ['跨页重用 Item ID', { items: [item(4, 'item-3')] }, '跨页 Item 重复'],
  ['跨页顺序回退', { items: [item(2)] }, '跨页 Item 重复'],
] satisfies [string, Partial<HistoryReadResult>, string][])(
  '历史读取拒绝%s',
  async (_, change, detail) => {
    const { attachment, seen } = fixture((request) => ({
      result:
        request.id === 1 ? firstHistoryPage : { ...lastHistoryPage, ...change },
    }))
    const reads = createThreadReads(() => attachment)
    await expect(reads.readHistory({ threadId, limit: 1 })).rejects.toThrow(
      detail,
    )
    expect(seen).toHaveLength(2)
  },
)

test.each([
  ['回显起点变化', { afterSeq: 4 }, '分页起点'],
  ['复用持久事件 ID', { events: [event(5, 'event-3')] }, '重复出现'],
] satisfies [string, Partial<EventsReadResult>, string][])(
  '事件读取拒绝%s',
  async (_, change, detail) => {
    const { attachment, seen } = fixture((request) => ({
      result:
        request.id === 1
          ? {
              ...scope,
              throughSeq: 5,
              afterSeq: 2,
              events: [event(3)],
              nextAfterSeq: 3,
            }
          : {
              ...scope,
              throughSeq: 5,
              afterSeq: 3,
              events: [event(5)],
              nextAfterSeq: null,
              ...change,
            },
    }))
    const reads = createThreadReads(() => attachment)
    await expect(reads.readEvents({ threadId, afterSeq: 2 })).rejects.toThrow(
      detail,
    )
    expect(seen).toHaveLength(2)
  },
)

test('历史续页失败时保留服务端错误和快照水位', async () => {
  const error = {
    code: HARNESS_RPC_ERROR_CODE,
    message: 'Cursor expired',
    data: { code: 'CURSOR_EXPIRED', retryable: true, snapshotThroughSeq: 9 },
  }
  const { attachment, seen } = fixture((request) =>
    request.id === 1 ? { result: firstHistoryPage } : { error },
  )
  const reads = createThreadReads(() => attachment)
  const [outcome] = await Promise.allSettled([reads.readHistory({ threadId })])
  if (outcome.status !== 'rejected') throw new Error('应拒绝不完整的历史窗口')
  expect(outcome.reason).toBeInstanceOf(JsonRpcResponseError)
  expect(outcome.reason).toMatchObject(error)
  expect(seen).toHaveLength(2)
})

test.each(['调用方', '连接'] as const)(
  '续页等待被 %s 取消时不切换到新连接',
  async (source) => {
    const inSecondPage = Promise.withResolvers<void>()
    const original = fixture((request) => {
      if (request.id === 1) return { result: firstHistoryPage }
      inSecondPage.resolve()
      return undefined
    })
    const replacement = fixture(() => ({ result: lastHistoryPage }))
    const caller = new AbortController()
    let ready = original.attachment
    const reads = createThreadReads(() => ready)
    const outcomes = Promise.allSettled([
      reads.readHistory({ threadId }, { signal: caller.signal }),
    ])
    await inSecondPage.promise
    const reason = new Error('结束本次读取')
    ready = replacement.attachment
    const controller = source === '调用方' ? caller : original.connection
    controller.abort(reason)
    expect(await outcomes).toEqual([{ status: 'rejected', reason }])
    expect(original.seen).toHaveLength(2)
    expect(replacement.seen).toEqual([])
  },
)

test('历史单页只请求指定页，保持原游标和固定快照；完整窗口仍从首页开始', async () => {
  const first = {
    ...scope,
    throughSeq: 4,
    items: [item(2)],
    nextCursor: 'next',
  }
  const last = { ...scope, throughSeq: 4, items: [item(4)], nextCursor: null }
  const { attachment, seen } = fixture((request) => {
    if (request.method !== 'history/read') throw new Error('只允许历史读取')
    return { result: request.params.cursor ? last : first }
  })
  const reads = createThreadReads(() => attachment)
  const params = { threadId, limit: 1, throughSeq: 4 }
  expect(await reads.readHistoryPage(params)).toEqual(first)
  expect(seen).toHaveLength(1)
  const next = { ...params, cursor: 'next' }
  expect(await reads.readHistoryPage(next)).toEqual(last)
  expect(seen.map((request) => request.params)).toEqual([params, next])
  expect(await reads.readHistory(params)).toEqual({
    ...last,
    items: [...first.items, ...last.items],
  })
  expect(seen).toHaveLength(4)
})

test('单页拒绝换目标、水位漂移、超页和游标停滞，卸载仅结束读取', async () => {
  const page = { ...scope, throughSeq: 4, items: [item(2)], nextCursor: 'next' }
  const params = { threadId, limit: 1, throughSeq: 4, cursor: 'here' }
  for (const result of [
    { ...page, profileId: 'foreign', items: [], nextCursor: null },
    { ...page, threadId: 'other', items: [], nextCursor: null },
    { ...page, throughSeq: 5 },
    { ...page, nextCursor: 'here' },
    { ...page, items: [item(2), item(3)] },
  ]) {
    const { attachment, seen } = fixture(() => ({ result }))
    await expect(
      createThreadReads(() => attachment).readHistoryPage(params),
    ).rejects.toThrow()
    expect(seen).toHaveLength(1)
  }
  const { attachment, connection, seen } = fixture(() => undefined)
  const stop = new AbortController()
  const pending = createThreadReads(() => attachment).readHistoryPage(params, {
    signal: stop.signal,
  })
  stop.abort()
  await expect(pending).rejects.toThrow()
  expect(connection.signal.aborted).toBe(false)
  expect(seen).toHaveLength(1)
})
