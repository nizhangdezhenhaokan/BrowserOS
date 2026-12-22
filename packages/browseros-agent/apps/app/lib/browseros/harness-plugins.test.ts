import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type { PluginMutation } from '@browseros/harness-protocol/app/plugins'
import { createTestSessionLocks } from './__fixtures__/session-locks'

const records = new Map<string, unknown>()
const listeners = new Set<() => void>()
mock.module('@wxt-dev/storage', () => ({
  storage: {
    async getItem(key: string) {
      return records.get(key)
    },
    async setItem(key: string, value: unknown) {
      records.set(key, structuredClone(value))
      for (const listener of listeners) listener()
    },
    async removeItem(key: string) {
      records.delete(key)
      for (const listener of listeners) listener()
    },
    watch(_key: string, listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))
const { harnessPluginReader } = await import('./harness-plugins')
const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
beforeEach(() =>
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: createTestSessionLocks() },
  }),
)
afterEach(() => {
  expect(listeners.size).toBe(0)
  records.clear()
  if (original) Object.defineProperty(globalThis, 'navigator', original)
  else Reflect.deleteProperty(globalThis, 'navigator')
})
const identity = { profileId: 'a', subjectId: 'signed', hostEpoch: 'first' }
const setting = {
  pluginId: 'browseros.page-outline',
  version: '1',
  side: 'host',
  configRevision: 'a'.repeat(64),
  generation: crypto.randomUUID(),
  expectedRevision: 0,
  enabled: true,
} as const
const signal = new AbortController().signal
function fixture(
  handler: (method: string, params: PluginMutation) => Promise<unknown>,
  binding = identity,
) {
  const request = mock(handler)
  const controller = new AbortController()
  const reader = harnessPluginReader(
    { request } as unknown as Parameters<typeof harnessPluginReader>[0],
    controller.signal,
    true,
    binding,
  )
  const actions = reader.actions
  assert(actions)
  return { reader, actions, controller, request }
}
test('发布修订撕裂时有界重读，目录与已发布工具矛盾则拒绝交付', async () => {
  let index = 0
  const { reader, request } = fixture(async (method) =>
    method === 'plugins/settings/read'
      ? { catalogRevision: 1, entries: [], observable: false }
      : { catalogRevision: index++, plugins: [] },
  )
  expect((await reader.list(signal))?.observing).toBe(false)
  expect(request).toHaveBeenCalledTimes(4)
  const bad = fixture(async (method) =>
    method === 'plugins/settings/read'
      ? { catalogRevision: 3, entries: [{ ...setting, phase: 'active' }] }
      : { catalogRevision: 3, plugins: [] },
  )
  await assert.rejects(bad.reader.list(signal))
  const mixed = fixture(async (method) => ({
    catalogRevision: method === 'plugins/settings/read' ? 2 : 3,
    entries: [],
    plugins: [],
  }))
  await assert.rejects(mixed.reader.list(signal))
  expect(mixed.request).toHaveBeenCalledTimes(4)
})
test('断线后只按同一主体核对原请求，Host 换代或回执错配不重放', async () => {
  let saved: PluginMutation | undefined
  const a = fixture(async (_method, command) => {
    saved = command
    throw Error('断线')
  })
  let pending: string | null | undefined
  const close = a.actions.watch((id) => {
    pending = id
  })
  try {
    await a.actions.change(setting, signal)
    assert(saved)
    const id = saved.clientRequestId
    expect(pending).toBe(id)
    const b = fixture(async () => ({
      receipt: {
        revision: 1,
        request: { ...saved, generation: crypto.randomUUID() },
      },
    }))
    await b.actions.change(setting, signal)
    expect(b.request).not.toHaveBeenCalled()
    await b.actions.check(id, signal)
    expect(records.size).toBe(1)
    const foreign = fixture(async () => null, { ...identity, profileId: 'p2' })
    await foreign.actions.check(id, signal)
    expect(foreign.request).not.toHaveBeenCalled()
    const c = fixture(
      async () => ({ receipt: { request: saved, revision: 1 } }),
      { ...identity, hostEpoch: 'next' },
    )
    await c.actions.check(id, signal)
    expect(c.request.mock.calls.map(([m, p]) => [m, p])).toEqual([
      ['plugins/mutation/read', saved],
    ])
    expect(records.size).toBe(0)
    expect(a.request).toHaveBeenCalledTimes(1)
  } finally {
    close()
  }
})
test('原请求无回执后仅显式释放本地记录，释放前再核对迟到的持久决定', async () => {
  const a = fixture(async () => {
    throw Error('lost')
  })
  await a.actions.change(setting, signal)
  const record = [...records.values()][0] as { command: PluginMutation }
  const id = record.command.clientRequestId
  let late = false
  const b = fixture(async () => ({
    receipt: late ? { request: record.command, revision: 1 } : null,
  }))
  await b.actions.check(id, signal)
  expect(b.actions.canDismiss(id)).toBe(true)
  late = true
  expect(await b.actions.check(id, signal, true)).toContain('已核对原设置回执')
  expect(records.size).toBe(0)
})

test('旧 Host 每条连接最多探测一次，拒绝授权不能降级成能力缺失', async () => {
  const old = fixture(async () => {
    throw new JsonRpcResponseError({ code: -32601, message: 'unsupported' })
  })
  for (let i = 0; i < 2; i++) expect(await old.reader.list(signal)).toBeNull()
  expect(old.request.mock.calls.map(([m]) => m)).toEqual([
    'plugins/settings/read',
  ])
  const denied = fixture(async () => {
    throw new JsonRpcResponseError({
      code: -32000,
      message: 'denied',
      data: { code: 'PERMISSION_DENIED', retryable: false },
    })
  })
  await assert.rejects(denied.reader.list(signal))
})

test('受管提示不授权挂载，未核验或后继 API 均先保持通用视图', async () => {
  const { presentationFor } = await import('./harness-ui-contributions')
  const read = (version: string) =>
    presentationFor({
      serverInfo: { name: 'native', version },
      hostEpoch: version,
      session: {
        connectionId: 'panel',
        profileId: identity.profileId,
        subjectId: identity.subjectId,
      },
    })
  expect(read('1').presentation).toBeUndefined()
  for (const version of ['1+ui.1', '1+ui.2']) {
    expect(read(version).presentation?.getSnapshot()).toEqual({
      tabs: [],
      renderers: [],
    })
  }
})
