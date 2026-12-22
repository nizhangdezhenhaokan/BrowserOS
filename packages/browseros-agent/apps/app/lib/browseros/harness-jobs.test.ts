import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createTestSessionLocks } from './__fixtures__/session-locks'

const listeners = new Map<string, Set<() => void>>()
const entries = new Map<string, unknown>()
let storageDown = false
function changed(key: string) {
  for (const callback of listeners.get(key) ?? []) callback()
}
mock.module('@wxt-dev/storage', () => ({
  storage: {
    async getItem(key: string) {
      return entries.get(key)
    },
    async setItem(key: string, data: unknown) {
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

import type { PendingOperation } from '@browseros/harness-client-ui/background'

const { harnessJobReader } = await import('./harness-jobs')
const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const scope = { hostEpoch: 'host', profileId: 'p', subjectId: 'extension:1' }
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

const revision = 'a'.repeat(64)
const task = { threadId: 'root', id: 'older' }
const target = { threadId: 'root', jobId: task.id }
const input = { choice: 'new-root', revision, text: '独立后台原文' }
const signal = new AbortController().signal
function fixture(
  handler: (m: string, p: Record<string, string>) => Promise<unknown>,
  binding = scope,
) {
  const request = mock(handler)
  const controller = new AbortController()
  const reader = harnessJobReader(
    { request } as unknown as Parameters<typeof harnessJobReader>[0],
    binding,
    controller.signal,
    true,
  )
  return { reader, request, controller }
}
function original() {
  const row = [...entries.values()][0] as PendingOperation
  assert(row)
  return { requestId: row.requestId, operation: row.operation }
}
test('原接纳丢帧，在另一面板或 Host 重启后只按摘要和原键核对，其他主体不可借用', async () => {
  const { reader, request } = fixture(async () => {
    throw Error('lost')
  })
  const states: unknown[] = []
  const remove = reader.watch((p) => states.push(p))
  try {
    const [a, b] = await Promise.all([
      reader.submit(input),
      reader.submit(input),
    ])
    expect([a, b].some((x) => x.message.includes('未收到'))).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)
    expect([...entries.keys()][0]).toContain('session:')
    expect(JSON.stringify([...entries])).not.toContain(input.text)
    const pending = original()
    const restart = fixture(
      async (method, params) => {
        expect(method).toBe('jobs/admission/read')
        expect(params.jobRequestId).toBe(pending.requestId)
        expect(params.textDigest).toHaveLength(64)
        expect(params.text).toBeUndefined()
        return {
          receipt: {
            ...params,
            threadId: `job.${revision}.${pending.requestId}`,
            jobId: task.id,
          },
        }
      },
      { ...scope, hostEpoch: 'next' },
    )
    const other = fixture(async () => {}, { ...scope, subjectId: 'other' })
    await other.reader.verify(pending)
    expect(other.request).not.toHaveBeenCalled()
    await restart.reader.verify({ ...pending, requestId: crypto.randomUUID() })
    expect(restart.request).not.toHaveBeenCalled()
    expect((await restart.reader.verify(pending)).accepted?.id).toBe(task.id)
    await Bun.sleep(1)
    expect(states.at(-1)).toBe(null)
    expect(entries.size).toBe(0)
  } finally {
    remove()
  }
})
test('错误回执不清原记录，只有已核对未查到的一次请求才能明确移除', async () => {
  const { reader, request } = fixture(async (m) =>
    m === 'jobs/submit'
      ? { revision, jobRequestId: 'other' }
      : { receipt: null },
  )
  await reader.submit(input)
  const saved = original()
  await reader.dismiss(saved)
  expect(entries.size).toBe(1)
  expect((await reader.verify(saved)).notFound).toBe(true)
  await reader.dismiss({ ...saved, requestId: 'other' })
  expect(entries.size).toBe(1)
  await reader.dismiss(saved)
  expect(entries.size).toBe(0)
  expect(request.mock.calls.map((x) => x[0])).toEqual([
    'jobs/submit',
    'jobs/admission/read',
  ])
})
test('原取消只发一次，未确认仅核对原状态，无证据时不声明取消成功', async () => {
  let status = 'running'
  const { reader, request } = fixture(async (m, params) => {
    expect(params).toEqual(target)
    if (m === 'jobs/cancel') throw Error('lost')
    return { job: { ...target, status } }
  })
  await Promise.all([reader.cancel(task), reader.cancel(task)])
  const pending = original()
  expect((await reader.verify(pending)).message).toContain('尚未')
  await reader.cancel({ ...task, id: 'next' })
  status = 'completed'
  expect((await reader.verify(pending)).message).toContain('无法证明')
  expect(entries.size).toBe(0)
  expect(request.mock.calls.map((x) => x[0])).toEqual([
    'jobs/cancel',
    'jobs/read',
    'jobs/read',
  ])
})
test('存储拒绝、损坏或断连时不派发', async () => {
  const { reader, request, controller } = fixture(async () => null)
  storageDown = true
  await reader.submit(input)
  storageDown = false
  await reader.submit(input)
  expect(request).toHaveBeenCalledTimes(1)
  entries.set([...entries.keys()][0] ?? '', {})
  await reader.submit(input)
  entries.clear()
  controller.abort()
  await reader.cancel(task)
  expect(request).toHaveBeenCalledTimes(1)
})
test('独立序号续读，保留最近 64 项，拒绝缺口、错位、重定向及倒退，撤权清除事件', async () => {
  let seq = 68
  let enabled = true
  let override = {}
  let wrong = false
  const event = (i: number) => ({
    seq: i,
    status: 'running',
    updatedAt: String(i),
    turnId: 'turn',
    workflowRunId: null,
    failure: null,
  })
  const { reader, request } = fixture(async (m, p) => {
    if (m === 'jobs/read')
      return {
        job: { ...target, ...event(seq), ...override },
        canReadEvents: enabled,
      }
    const afterSeq = Number(p.afterSeq)
    return {
      ...target,
      afterSeq,
      throughSeq: seq,
      items: Array.from({ length: Number(p.limit) }, (_, i) =>
        event(afterSeq + 1 + i + (wrong ? 1 : 0)),
      ),
    }
  })
  const first = await reader.detail(task, null, signal)
  expect(first.events.map((x) => x.seq)).toEqual(
    Array.from({ length: 64 }, (_, i) => i + 5),
  )
  expect(first.truncated).toBe(true)
  expect(request).toHaveBeenCalledTimes(9)
  seq++
  const next = await reader.detail(task, first, signal)
  expect(next.events.at(-1)?.seq).toBe(seq)
  expect(request).toHaveBeenCalledTimes(11)
  seq--
  await assert.rejects(reader.detail(task, next, signal))
  seq += 2
  for (override of [
    { jobId: 'wrong' },
    { threadId: 'other' },
    { turnId: 'new' },
  ])
    await assert.rejects(reader.detail(task, next, signal))
  override = {}
  wrong = true
  await assert.rejects(reader.detail(task, next, signal))
  enabled = false
  expect((await reader.detail(task, next, signal)).events).toEqual([])
})
