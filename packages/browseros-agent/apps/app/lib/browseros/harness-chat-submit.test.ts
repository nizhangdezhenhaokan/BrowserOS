import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type { ChatRecord } from '@browseros/harness-client-ui/thread-history'
import { CHAT_TURN_AGENT } from '@browseros/harness-protocol/app/chat-turn'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import { createTestSessionLocks } from './__fixtures__/session-locks'

const listeners = new Map<string, Set<() => void>>()
const entries = new Map<string, ChatRecord>()
let storageDown = false
function changed(key: string) {
  for (const callback of listeners.get(key) ?? []) callback()
}
mock.module('@wxt-dev/storage', () => ({
  storage: {
    async getItem(key: string) {
      return entries.get(key)
    },
    async setItem(key: string, data: ChatRecord) {
      if (storageDown) throw new Error('quota')
      entries.set(key, structuredClone(data))
      changed(key)
    },
    async removeItem(key: string) {
      entries.delete(key)
      changed(key)
    },
    watch(key: string, callback: () => void) {
      const current = listeners.get(key) ?? new Set()
      current.add(callback)
      listeners.set(key, current)
      return () => current.delete(callback)
    },
  },
}))
const { bindChatSubmit, createHarnessChat } = await import(
  './harness-chat-submit'
)
const { harnessTextDigest } = await import('./harness-session-receipt')
const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const scope = { hostEpoch: 'host', profileId: 'p', subjectId: 'extension:1' }
const thread: Thread = {
  threadId: 'original',
  agentDefinitionId: CHAT_TURN_AGENT,
  driver: 'native-loop',
  profileId: 'p',
  origin: { type: 'root' },
  archived: false,
  title: '',
  createdAt: 2,
  updatedAt: 2,
}
const snapshot = { thread, activeTurnId: null, throughSeq: 1 }
const receipt = {
  threadId: thread.threadId,
  turnId: 'a',
  acceptedSeq: 2,
  status: 'created',
} as const
const submission = {
  text: '  @active 不是附件\n!echo  ',
  expectedThroughSeq: 1,
  clientRequestId: crypto.randomUUID(),
}
const start = 'chat/turn/start'
const read = 'chat/turn/admission'
const create = 'chat/turn/thread/create'
function stored() {
  const record = [...entries.values()][0]
  assert(record)
  return record
}
function fixture(
  handler: (method: string, params: unknown) => Promise<unknown>,
) {
  const request = mock(handler)
  const client = { request } as unknown as Parameters<typeof bindChatSubmit>[0]
  const controller = new AbortController()
  const channel = bindChatSubmit(client, scope, thread, controller.signal)
  assert(channel)
  return { channel, request, client, controller }
}
beforeEach(() => {
  storageDown = false
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: createTestSessionLocks() },
  })
})
afterEach(() => {
  for (const callbacks of listeners.values()) expect(callbacks.size).toBe(0)
  entries.clear()
  listeners.clear()
  if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator)
  else Reflect.deleteProperty(globalThis, 'navigator')
})
test('目录新建只发专用空参数，连接断开、其他主体和非普通会话不借用原提交', async () => {
  const { request, client, controller, channel } = fixture(async () => snapshot)
  expect(await createHarnessChat(client, scope, controller.signal)).toEqual(
    snapshot,
  )
  expect(request.mock.calls[0]?.slice(0, 2)).toEqual([create, {}])
  expect(
    await createHarnessChat(
      client,
      { ...scope, profileId: 'wrong' },
      controller.signal,
    ),
  ).toBe('unknown')
  for (const row of [
    { ...thread, archived: true },
    { ...thread, agentDefinitionId: 'orchestrator' },
    { ...thread, driver: 'tool-task' as const },
    { ...thread, profileId: 'q' },
    {
      ...thread,
      origin: {
        type: 'delegation' as const,
        delegationId: 'd',
        parentThreadId: 't',
      },
    },
  ])
    expect(
      bindChatSubmit(client, scope, row, controller.signal),
    ).toBeUndefined()
  controller.abort()
  expect(await channel.submit(submission)).toBe('unavailable')
  expect(request).toHaveBeenCalledTimes(2)
})
test('登记先于网络写，丢失回执后跨页和重挂只核对原请求，不存入原文', async () => {
  const tape: unknown[] = []
  const { channel, controller, client, request } = fixture(
    async (method, params) => {
      if (method === start) {
        expect(stored().receipt).toBeNull()
        expect(params).toEqual({ ...submission, threadId: 'original' })
        throw new Error('lost')
      }
      expect(method).toBe(read)
      expect(params).toEqual(stored().request)
      return { receipt }
    },
  )
  const another = bindChatSubmit(
    client,
    scope,
    thread,
    new AbortController().signal,
  )
  assert(another)
  const stop = another.watch((value) => tape.push(value))
  try {
    expect(await channel.submit(submission)).toBe('pending')
    controller.abort()
    const saved = stored()
    expect(saved.request).toEqual({
      threadId: 'original',
      clientRequestId: submission.clientRequestId,
      expectedThroughSeq: 1,
      textDigest: await harnessTextDigest(submission.text),
    })
    expect(JSON.stringify([...entries])).not.toContain('不是附件')
    expect(tape.at(-1)).toEqual(saved)
    expect(
      await another.submit({
        ...submission,
        clientRequestId: crypto.randomUUID(),
      }),
    ).toBe('busy')
    const remounted = bindChatSubmit(
      client,
      scope,
      thread,
      new AbortController().signal,
    )
    assert(remounted)
    for (const patch of [
      { hostEpoch: 'other' },
      { subjectId: 'ext:2' },
      { profileId: 'other' },
    ]) {
      const scoped = bindChatSubmit(
        client,
        { ...scope, ...patch },
        { ...thread, profileId: patch.profileId ?? scope.profileId },
        new AbortController().signal,
      )
      expect(await scoped?.verify(saved.request)).toBe('changed')
    }
    for (const change of [
      { expectedThroughSeq: 2 },
      { textDigest: '0'.repeat(64) },
      { clientRequestId: crypto.randomUUID() },
    ]) {
      expect(await remounted.verify({ ...saved.request, ...change })).toBe(
        'changed',
      )
      expect(await remounted.dismiss({ ...saved.request, ...change })).toBe(
        'changed',
      )
    }
    expect(request).toHaveBeenCalledTimes(1)
    const { textDigest, ...address } = saved.request
    expect(await remounted.verify({ textDigest, ...address })).toEqual({
      ...saved,
      receipt,
    })
    expect(tape.at(-1)).toEqual({ ...saved, receipt })
    expect(await remounted.dismiss(saved.request)).toBe('changed')
    expect(request.mock.calls.map((call) => call[0])).toEqual([start, read])
  } finally {
    stop()
  }
})
test('两个并发请求只能派发一次，核对空结果保留记录，显式移除只影响原登记', async () => {
  let count = 0
  const { request, channel } = fixture(async (method) => {
    if (method === start) {
      count++
      throw new Error('lost')
    }
    return { receipt: null }
  })
  expect(
    await Promise.all([
      channel.submit(submission),
      channel.submit({ ...submission, clientRequestId: crypto.randomUUID() }),
    ]),
  ).toEqual(['pending', 'busy'])
  expect(count).toBe(1)
  const original = stored().request
  expect(await channel.dismiss(original)).toBe('changed')
  expect(entries.size).toBe(1)
  expect(await channel.verify(original)).toBe('not-found')
  expect(entries.size).toBe(1)
  expect(await channel.dismiss(original)).toBe('dismissed')
  expect(entries.size).toBe(0)
  expect(request).toHaveBeenCalledTimes(2)
  expect(
    await channel.submit({
      ...submission,
      clientRequestId: crypto.randomUUID(),
    }),
  ).toBe('pending')
  expect(await channel.dismiss(original)).toBe('changed')
  expect(stored().request.clientRequestId).not.toBe(original.clientRequestId)
})
test('移除依据仅对原连接最后一次核对有效，断线与再核对未确认不会沿用空结果', async () => {
  let missing = true
  const { channel, client, controller } = fixture(async (method) => {
    if (method === start || !missing) throw new Error('dropped')
    return { receipt: null }
  })
  expect(await channel.submit(submission)).toBe('pending')
  const current = stored().request
  expect(await channel.verify(current)).toBe('not-found')
  controller.abort()
  const next = bindChatSubmit(
    client,
    scope,
    thread,
    new AbortController().signal,
  )
  assert(next)
  expect(await next.dismiss(current)).toBe('changed')
  expect(await next.verify(current)).toBe('not-found')
  missing = false
  expect(await next.verify(current)).toBe('pending')
  expect(await next.dismiss(current)).toBe('changed')
  expect(stored().request).toEqual(current)
})
test('错误回执与未知 RPC 结算仅保留原请求，明确拒绝允许修改草稿，旧 Host 支持降级', async () => {
  for (const change of [
    { threadId: 'elsewhere' },
    { acceptedSeq: 3 },
    { status: 'completed' },
  ]) {
    const { channel } = fixture(async (method) =>
      method === start
        ? { ...receipt, ...change }
        : { receipt: { ...receipt, ...change } },
    )
    expect(await channel.submit(submission)).toBe('pending')
    expect(await channel.verify(stored().request)).toBe('pending')
    expect(stored().receipt).toBeNull()
    entries.clear()
  }
  for (const [code, expected] of [
    ['PERMISSION_DENIED', 'denied'],
    ['STALE_RESOURCE', 'conflict'],
    ['TURN_ALREADY_ACTIVE', 'conflict'],
    ['REQUEST_ID_CONFLICT', 'conflict'],
    ['CAPABILITY_UNSUPPORTED', 'unsupported'],
    ['RESULT_INDETERMINATE', 'pending'],
  ] as const) {
    const { channel } = fixture(async () => {
      throw new JsonRpcResponseError({
        code: -32000,
        message: 'rejected',
        data: { code, retryable: false },
      })
    })
    expect(await channel.submit(submission)).toBe(expected)
    expect(entries.size).toBe(expected === 'pending' ? 1 : 0)
    entries.clear()
  }
  const { channel } = fixture(async () => {
    throw new JsonRpcResponseError({ code: -32601, message: 'old-host' })
  })
  expect(await channel.submit(submission)).toBe('unsupported')
})
test('存储、会话锁或输入校验失败时零派发', async () => {
  const { channel, request } = fixture(async () => receipt)
  storageDown = true
  expect(await channel.submit(submission)).toBe('unavailable')
  storageDown = false
  expect(await channel.submit({ ...submission, text: ' ' })).toBe('unavailable')
  expect(await channel.submit({ ...submission, text: 'é'.repeat(2049) })).toBe(
    'unavailable',
  )
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {},
  })
  expect(await channel.submit(submission)).toBe('unavailable')
  expect(request).not.toHaveBeenCalled()
  expect(entries.size).toBe(0)
})

test('两目录同代才能选择，原请求带精确组合，回读拒绝错 Turn 和换版', async () => {
  const model = { providerId: 'v', providerRevision: 'one', modelId: 'local' }
  const selection = {
    presetId: 'native-chat',
    revision: '1',
    agentDefinitionId: CHAT_TURN_AGENT,
    agentRevision: '1',
    model,
  } as const
  let revision = 2
  let configuration = selection
  let fromTurn = 'wrong'
  const { channel, request } = fixture(async (method, params) => {
    if (method === 'model/list') return { catalogRevision: 1, models: [model] }
    if (method === 'preset/list')
      return {
        catalogRevision: revision,
        presetRevision: 1,
        presets: [{ selection, isDefault: true }],
      }
    if (method === start) {
      expect(params).toMatchObject({ selection })
      throw new Error('lost')
    }
    if (method === read)
      return { receipt: { ...receipt, turnId: fromTurn }, configuration }
    throw new Error('unexpected')
  })
  assert(channel.presets && channel.applied)
  const signal = new AbortController().signal
  await expect(channel.presets(signal)).rejects.toThrow()
  revision = 1
  expect((await channel.presets(signal)).presets).toHaveLength(1)
  expect(await channel.submit({ ...submission, selection })).toBe('pending')
  const saved = stored().request
  expect(saved.selection).toEqual(selection)
  expect(JSON.stringify(saved)).not.toContain(submission.text)
  expect(
    await channel.verify({
      ...saved,
      selection: { ...selection, revision: '2' },
    }),
  ).toBe('changed')
  const record = { request: saved, receipt }
  await expect(channel.applied(record, signal)).rejects.toThrow()
  fromTurn = receipt.turnId
  configuration = { ...selection, model: { ...model, providerRevision: 'new' } }
  await expect(channel.applied(record, signal)).rejects.toThrow()
  configuration = selection
  expect(await channel.applied(record, signal)).toEqual(selection)
  expect(
    request.mock.calls.filter(([method]) => method === start),
  ).toHaveLength(1)
})
