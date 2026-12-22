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

const { harnessWorkflowReader } = await import('./harness-workflow')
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
const target = { threadId: 'root', workflowRunId: task.id }
const input = { choice: 'queued-summary', revision, text: '独立后台原文' }
function fixture(
  handler: (m: string, p: Record<string, string>) => Promise<unknown>,
  binding = scope,
) {
  const request = mock(handler)
  const controller = new AbortController()
  const reader = harnessWorkflowReader(
    { request } as unknown as Parameters<typeof harnessWorkflowReader>[0],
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
test('父任务原接纳丢帧，换代仅核对一次，拒绝丢失身份或错误版本', async () => {
  const { reader, request } = fixture(async () => {
    throw Error('lost')
  })
  await reader.submit(input)
  expect(request.mock.calls.map((x) => x[0])).toEqual(['workflow/submit'])
  expect(JSON.stringify([...entries])).not.toContain(input.text)
  const saved = original()
  const reload = fixture(
    async (method, params) => {
      expect(method).toBe('workflow/admission/read')
      expect(params).not.toHaveProperty('text')
      expect(params.requestId).toBe(saved.requestId)
      return {
        receipt: {
          ...params,
          mode: 'queue',
          threadId: `parent.${revision}.${saved.requestId}`,
          jobId: 'parent-id',
        },
      }
    },
    { ...scope, hostEpoch: 'next' },
  )
  const other = fixture(async () => ({
    receipt: {
      mode: 'direct',
      threadId: 'other',
      choice: 'summary',
      revision,
      requestId: saved.requestId,
      workflowRunId: 'old',
    },
  }))
  expect((await other.reader.verify(saved)).parent).toBeUndefined()
  expect(entries.size).toBe(1)
  const answer = await reload.reader.verify(saved)
  expect(answer.parent?.id).toBe('parent-id')
  expect(answer.accepted).toBeUndefined()
  expect(entries.size).toBe(0)
})
test('直接运行拒绝替换定义版本或根 ID，未知取消只核对原目标，阻断父任务重复取消', async () => {
  const { reader, request } = fixture(async (method, params) => {
    if (method === 'workflow/cancel') throw Error('lost')
    expect(params).toEqual(target)
    return { run: { ...target, status: 'cancelled' } }
  })
  await reader.cancel(task)
  const pending = original()
  const { harnessJobReader } = await import('./harness-jobs')
  const parent = harnessJobReader(
    { request } as unknown as Parameters<typeof harnessJobReader>[0],
    scope,
    new AbortController().signal,
    true,
  )
  expect((await parent.cancel({ ...task, id: 'parent' })).message).toContain(
    '另一目录',
  )
  await reader.verify(pending)
  expect(request.mock.calls.map((x) => x[0])).toEqual([
    'workflow/cancel',
    'workflow/read',
  ])
  expect(entries.size).toBe(0)
  const bad = fixture(async (_, params) => ({
    ...params,
    threadId: 'other',
    mode: 'direct',
    revision: 'b'.repeat(64),
    workflowRunId: 'wrong',
  }))
  expect(
    (await bad.reader.submit({ ...input, choice: 'measure' })).accepted,
  ).toBeUndefined()
  expect(entries.size).toBe(1)
})
test('双目录共用一条在线通道，切换隔离旧读取，卸载释放且无自动写', async () => {
  const { createHarnessTaskCenter } = await import('./harness-workflow')
  const signals: AbortSignal[] = []
  const openings: AbortSignal[] = []
  const { reader } = fixture(async () => {
    throw Error('unexpected')
  })
  const { harnessJobReader } = await import('./harness-jobs')
  const jobs = harnessJobReader(
    { request: mock() } as unknown as Parameters<typeof harnessJobReader>[0],
    scope,
    new AbortController().signal,
    true,
  )
  const watch = createHarnessTaskCenter(async (signal, events) => {
    openings.push(signal)
    events.ready((active) => {
      signals.push(active)
      return { jobs, workflow: reader }
    })
    await new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    )
  })
  const cb = {
    ready: mock(() => {}),
    offline: mock(() => {}),
    reconnecting: mock(() => {}),
    changed: mock(() => {}),
  }
  const a = new AbortController(),
    b = new AbortController()
  await watch.jobs(a.signal, cb)
  a.abort()
  await watch.workflow(b.signal, cb)
  expect(signals.map((s) => s.aborted)).toEqual([true, false])
  expect(openings).toHaveLength(1)
  expect(openings[0]?.aborted).toBeFalse()
  b.abort()
  await Promise.resolve()
  expect(openings[0]?.aborted).toBeTrue()
  expect(cb.ready).toHaveBeenCalledTimes(2)
})
