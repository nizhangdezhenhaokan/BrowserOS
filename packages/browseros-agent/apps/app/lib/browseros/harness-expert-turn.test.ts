import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import {
  createExpertTurn,
  type ExpertTextTarget,
} from '@browseros/harness-client-ui/expert-turn'
import type { ExpertCancellation } from '@browseros/harness-protocol/app/expert-task'
import type { ExpertTurnView } from '@browseros/harness-protocol/app/expert-turn'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import { HARNESS_RPC_ERROR_CODE } from '@browseros/harness-protocol/rpc/errors'
import { createTestSessionLocks } from './__fixtures__/session-locks'
import type { ExpertTurnRecord } from './harness-expert-turn-record'

const identity = {
  hostEpoch: crypto.randomUUID(),
  profileId: 'profile',
  subjectId: 'owner',
}
const selection = {
  expertId: 'fixture-expert',
  expertRevision: crypto.randomUUID(),
}
const target: ExpertTextTarget = {
  ...selection,
  scope: JSON.stringify(identity),
  isCurrent: () => true,
}
const ids = { threadId: 'thread', turnId: 'turn' }
const receipt = { ...ids, status: 'created', acceptedSeq: 3 } as const
const text = '  仅本次的原文 !! '
const prompt = {
  ...ids,
  profileId: identity.profileId,
  approvalId: 'a',
  invocationId: 'i',
  toolName: 'call_expert_agent',
  policyRevision: 'v1',
  reason: '本次发送',
  argumentsDigest: 'digest',
  argumentsSummary: '一条',
  resourceScopeSummary: '原专家',
  requestedAt: 1,
  expiresAt: Date.now() + 60000,
}
const admission = 'expert/turn/admission'
const start = 'expert/turn/start'
const read = 'expert/turn/read'
const watch = 'agent/discovery/watch'
const answer = 'expert/turn/approval/respond'
const interrupt = 'expert/turn/interrupt'
const taskRead = 'expert/task/read'
const taskRefresh = 'expert/task/refresh'
const cancel = 'expert/task/cancel'
const cancelApproval = 'expert/task/cancel/approval/respond'
let cancellation: ExpertCancellation | null | undefined
const cancelIds = {
  threadId: 'management',
  turnId: 'cancellation',
  approvalId: 'other-approval',
  invocationId: 'other-call',
}
function cancelReply(method: string, params: Record<string, unknown>) {
  if (method === cancel) {
    expect(entry?.attempt?.kind).toBe('cancel')
    expect(params).toMatchObject({
      ...entry?.request,
      ...ids,
      taskId,
      expectedVersion: queryVersion,
      confirmed: true,
    })
    cancellation = {
      threadId: cancelIds.threadId,
      turnId: cancelIds.turnId,
      version: queryVersion + 3,
      expectedVersion: queryVersion,
      outcome: 'active',
      status: 'waiting_approval',
      decision: null,
      observation: null,
      pending: {
        ...prompt,
        ...cancelIds,
        toolName: 'cancel_expert_task',
        reason: '取消原任务',
      },
    }
    return { ...params, version: cancellation.version }
  }
  expect(entry?.attempt?.kind).toBe('cancel-approval')
  assert(cancellation)
  expect(params).toMatchObject({
    taskId,
    version: cancellation.version,
    approval: cancelIds,
  })
  const accepted =
    (params.approval as { decision: string }).decision === 'approve_once'
  const decision = {
    ...cancelIds,
    decision: accepted ? ('approve_once' as const) : ('reject' as const),
    status: 'recorded' as const,
    decidedSeq: cancellation.version + 3,
    decidedAt: 30,
  }
  cancellation = {
    ...cancellation,
    status: accepted ? 'completed' : 'failed',
    decision,
    pending: null,
    outcome: accepted ? 'settled' : 'not-dispatched',
    observation: accepted
      ? {
          taskId,
          kind: 'task',
          state: 'canceled',
          source: 'external-agent-data',
          text: '已取消。但不写入会话',
        }
      : null,
  }
  return decision
}
let queryVersion = 0
const taskId = crypto.randomUUID()
let entry: ExpertTurnRecord | null
let seen: { method: string; params: Record<string, unknown> }[]
let fault: string | undefined
let current: ExpertTurnView
let lost: string | undefined
let connected: typeof identity
let fresh: boolean
let privateWindow: boolean
let sockets: AbortController[]
const listeners = new Set<() => void>()
const held = new Set<string>()
const restores = new Set<() => void>()
function emit(next: ExpertTurnRecord | null) {
  entry = next
  for (const notify of listeners) notify()
}
const storage = {
  getItem: async () => structuredClone(entry),
  setItem: async (_: string, value: ExpertTurnRecord) => {
    if (fault === 'save') throw new Error('blocked')
    emit(structuredClone(value))
  },
  removeItem: async () => emit(null),
  watch: (_: string, listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
mock.module('@wxt-dev/storage', () => ({ storage }))
function fail(code: string) {
  return new JsonRpcResponseError({
    code: HARNESS_RPC_ERROR_CODE,
    message: 'private',
    data: { code, retryable: false },
  })
}
function taskReply(method: string, params: Record<string, unknown>) {
  if (method === taskRead) {
    if (fault === 'read-disabled') throw fail('CAPABILITY_UNSUPPORTED')
    const latest = queryVersion
      ? {
          taskId,
          kind: 'task',
          state: 'working',
          source: 'external-agent-data',
          text: '查询正文',
        }
      : null
    return {
      ...params,
      phase: queryVersion ? 'updated' : 'initial',
      version: queryVersion,
      observedVersion: queryVersion,
      latest,
      ...(cancellation !== undefined && {
        cancellation: { canRefresh: true, receipt: cancellation },
      }),
      ...(fault === 'swapped' ? { threadId: 'foreign' } : {}),
    }
  }
  expect(entry?.attempt?.kind).toBe('query')
  expect(params.taskId).toBe(taskId)
  expect(params.expectedVersion).toBe(queryVersion)
  queryVersion += 3
  return { ...params, version: queryVersion }
}
function reply(method: string, params: Record<string, unknown>) {
  if (method === watch)
    return {
      status: 'ready',
      catalogRevision: 1,
      discoveryId: crypto.randomUUID(),
      previousDiscoveryId: null,
    }
  if (method === 'expert/turn/capability')
    return { ...selection, available: fault !== 'unavailable' }
  if (method === 'expert/turn/thread/create')
    return {
      thread: {
        threadId: ids.threadId,
        profileId: identity.profileId,
        agentDefinitionId: 'native-expert-text',
        origin: { type: 'root' },
        driver: 'native-loop',
        archived: false,
      },
      activeTurnId: null,
      throughSeq: 1,
    }
  if (method === start) {
    assert(entry)
    expect(entry.request.clientRequestId).toBe(params.clientRequestId as string)
    expect(JSON.stringify(entry)).not.toContain(text)
    if (fault === 'stale') throw fail('STALE_RESOURCE')
    current = {
      ...entry.request,
      ...ids,
      acceptedSeq: 3,
      throughSeq: 6,
      status: 'running',
      pending: prompt,
      decision: null,
      reply: null,
      approvalText: text,
    }
    return receipt
  }
  if (method === admission)
    return { receipt: fault === 'missing' ? null : receipt }
  if (method === cancel || method === cancelApproval)
    return cancelReply(method, params)
  if (method === taskRead || method === taskRefresh)
    return taskReply(method, params)
  if (method === read) {
    if (fault === 'stale') throw fail('STALE_RESOURCE')
    if (fault === 'capacity') throw fail('HOST_UNAVAILABLE')
    if (fault === 'wrong-text')
      return { ...current, approvalText: '另一段文字' }
    if (fault === 'wrong-task') return { ...current, turnId: 'other' }
    return current
  }
  if (method === answer) {
    expect(entry?.attempt?.kind).toBe('approval')
    const decision = {
      ...ids,
      approvalId: 'a',
      invocationId: 'i',
      status: 'recorded' as const,
      decision:
        params.decision === 'reject'
          ? ('reject' as const)
          : ('approve_once' as const),
      decidedSeq: 7,
      decidedAt: 100,
    }
    current = {
      ...current,
      throughSeq: 9,
      decision,
      pending: null,
      approvalText: null,
      status: decision.decision === 'reject' ? 'failed' : 'completed',
      reply:
        decision.decision === 'reject'
          ? null
          : {
              kind: 'message',
              text: '外部的回执',
              source: 'external-agent-data',
            },
    }
    return decision
  }
  if (method === interrupt) {
    current = {
      ...current,
      status: 'cancelled',
      approvalText: null,
      pending: null,
      throughSeq: 10,
    }
    return { ...ids, status: 'cancelling', throughSeq: 7 }
  }
  throw new Error(method)
}
type Notify = (frame: HarnessServerNotification) => void
let discovery:
  | ((notify: Notify, socket: AbortController) => unknown)
  | undefined
const create = mock((notify?: Notify) => {
  const socket = new AbortController()
  sockets.push(socket)
  return {
    connect: async () => ({
      hostEpoch: connected.hostEpoch,
      capabilities: { transport: { subscriptions: true } },
      session: { ...connected, connectionId: crypto.randomUUID() },
    }),
    connectionSignal: socket.signal,
    close: () => socket.abort(),
    request: async (method: string, params: Record<string, unknown>) => {
      seen.push({ method, params })
      if (method === watch && discovery) {
        assert(notify)
        return discovery(notify, socket)
      }
      if (
        (method === answer ||
          method === taskRefresh ||
          method === cancel ||
          method === cancelApproval) &&
        fault === 'not-written'
      ) {
        socket.abort()
        throw new Error('closed before write')
      }
      const result = reply(method, params)
      if (method === lost) {
        lost = undefined
        socket.abort()
        throw new Error('reply lost')
      }
      if (method === 'expert/turn/thread/create' && fault === 'switch')
        fresh = false
      return result
    },
  }
})
mock.module('./harness-connection', () => ({
  createBrowserOSHarnessClient: create,
}))
const { expertComposerActions: composer, watchExpertTask } = await import(
  './harness-expert-turn'
)
const { expertTextDigest } = await import('./harness-expert-turn-record')
const { invalidateAgentDiscovery } = await import('./harness-agent-refresh')
const dispose = new Set<() => void>()
function replace(key: string, value: unknown) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { value, configurable: true })
  restores.add(() => {
    if (prior) Object.defineProperty(globalThis, key, prior)
    else Reflect.deleteProperty(globalThis, key)
  })
}
beforeEach(() => {
  seen = []
  discovery = undefined
  queryVersion = 0
  cancellation = undefined
  sockets = []
  fresh = true
  connected = identity
  entry = null
  lost = undefined
  fault = undefined
  privateWindow = false
  const locks = createTestSessionLocks()
  replace('navigator', {
    locks: {
      request: (
        key: string,
        options: LockOptions | (() => Promise<unknown>),
        work: (lock: object | null) => Promise<unknown>,
      ) => {
        if (typeof options === 'object' && options.ifAvailable) {
          if (held.has(key)) return work(null)
          held.add(key)
          return work({ name: key }).finally(() => held.delete(key))
        }
        return locks.request(key, options, work)
      },
    },
  })
  replace('chrome', {
    browserOS: { getHarnessConnection: () => {} },
    windows: { getCurrent: async () => ({ incognito: privateWindow }) },
  })
  replace('document', Object.assign(new EventTarget(), { hidden: false }))
  replace('window', new EventTarget())
})
afterEach(async () => {
  for (const off of dispose) off()
  dispose.clear()
  for (const restore of restores) restore()
  restores.clear()
  expect(listeners.size).toBe(0)
  expect(sockets.every((socket) => socket.signal.aborted)).toBe(true)
  expect(held.size).toBe(0)
})

const signal = () => new AbortController().signal
const post = () =>
  composer.submit({ ...target, isCurrent: () => fresh }, text, signal())
function methods(method: string) {
  return seen.filter((item) => item.method === method)
}
function mount() {
  const source = createExpertTurn(watchExpertTask)
  const off = source.subscribe(() => {})
  dispose.add(off)
  return {
    source,
    off,
    async waitFor(state: 'ready' | 'error' | 'stale' | 'missing') {
      const deadline = AbortSignal.timeout(state === 'missing' ? 5500 : 2500)
      for (;;) {
        const value = source.getSnapshot()
        if (value?.phase.state === state && !value.busy) return value
        deadline.throwIfAborted()
        await Bun.sleep(5)
      }
    },
  }
}

test('先登记原文指纹；接纳与批准回执丢失，跨页重新挂载只按原身份核对', async () => {
  lost = start
  expect(await post()).toBe('unconfirmed')
  const saved = structuredClone(entry)
  assert(saved)
  expect(saved.receipt).toBeUndefined()
  expect(saved.request.textDigest).toBe(await expertTextDigest(text))
  expect(JSON.stringify(saved)).not.toContain(text)
  const page = mount()
  const shown = await page.waitFor('ready')
  expect(methods(admission)[0]?.params).toEqual(saved.request)
  expect(shown.task.accepted).toBe(true)
  lost = answer
  await page.source.answer(shown, 'approve_once')
  page.off()
  expect(entry?.attempt?.kind).toBe('approval')
  const freshPage = mount()
  const recovered = await freshPage.waitFor('ready')
  expect(recovered.phase).toMatchObject({
    state: 'ready',
    view: {
      decision: { decision: 'approve_once' },
      reply: { kind: 'message', text: '外部的回执' },
    },
  })
  expect(methods(start)).toHaveLength(1)
  expect(methods(answer)).toHaveLength(1)
  expect(entry?.attempt).toBeUndefined()
  expect(JSON.stringify(entry)).not.toContain('approve_once')
  expect(JSON.stringify(entry)).not.toContain('外部的回执')
  for (const item of seen)
    if (item.method !== start)
      expect(JSON.stringify(item.params)).not.toContain(text)
  await freshPage.source.dismiss(recovered)
  expect(entry).toBeNull()
})
test('终态停止轮询后，撤权广播仍清除两页首次回执，旧按钮不能再操作', async () => {
  await post()
  const first = mount()
  await first.source.answer(await first.waitFor('ready'), 'approve_once')
  const second = mount()
  const pages = [first, second]
  const completed = await Promise.all(
    pages.map((page) => page.waitFor('ready')),
  )
  for (const shown of completed)
    expect(shown.phase).toMatchObject({
      state: 'ready',
      view: {
        status: 'completed',
        reply: { kind: 'message', text: '外部的回执' },
      },
    })

  const saved = structuredClone(entry)
  const before = methods(read).length
  fault = 'stale'
  invalidateAgentDiscovery(crypto.randomUUID())
  for (const page of pages) {
    const stale = await page.waitFor('stale')
    expect(stale.phase).not.toHaveProperty('view')
  }
  expect(methods(read)).toHaveLength(before + 2)
  assert(completed[0])
  await first.source.dismiss(completed[0])
  expect(entry).toEqual(saved)
  expect(methods(start)).toHaveLength(1)
  expect(methods(answer)).toHaveLength(1)
  expect(methods(interrupt)).toHaveLength(0)
})

test('两个面板同时提交与答复时最多执行一次，原调用无效时不能重新回答', async () => {
  const attempts = await Promise.all([post(), post()])
  expect(attempts.sort()).toEqual(['occupied', 'started'])
  expect(methods('expert/turn/thread/create')).toHaveLength(1)
  expect(methods(start)).toHaveLength(1)
  expect(await post()).toBe('occupied')
  const first = mount(),
    second = mount()
  const left = await first.waitFor('ready'),
    right = await second.waitFor('ready')
  await Promise.all([
    first.source.answer(left, 'reject'),
    second.source.answer(right, 'approve_once'),
  ])
  const verified = await second.waitFor('ready')
  expect(verified.phase).toMatchObject({
    state: 'ready',
    view: { decision: { decision: 'reject' }, reply: null },
  })
  expect(methods(answer)).toHaveLength(1)
  await first.source.answer(left, 'approve_once')
  expect(methods(answer)).toHaveLength(1)
})
test('未查到接纳时不重复提交，移除前读到迟到回执会保留原任务', async () => {
  lost = start
  expect(await post()).toBe('unconfirmed')
  fault = 'missing'
  const page = mount()
  const absent = await page.waitFor('missing')
  expect(methods(admission)).toHaveLength(4)
  expect(await post()).toBe('occupied')
  fault = undefined
  await page.source.dismiss(absent)
  expect((await page.waitFor('ready')).phase).toMatchObject({
    view: { approvalText: text },
  })
  expect(entry?.receipt).toEqual(receipt)
  expect(methods(start)).toHaveLength(1)
  expect(methods(answer)).toHaveLength(0)
}, 8000)
test('审批帧未写出时重挂只读，显式再次答复必须重核原请求，并清除原尝试', async () => {
  await post()
  const first = mount()
  const pending = await first.waitFor('ready')
  fault = 'not-written'
  await first.source.answer(pending, 'approve_once')
  first.off()
  fault = undefined
  const page = mount()
  const again = await page.waitFor('ready')
  expect(again.task.attempt).toBe('approval')
  expect(again.phase).toMatchObject({
    state: 'ready',
    view: { pending: prompt, decision: null },
  })
  expect(methods(answer)).toHaveLength(1)
  await page.source.answer(again, 'reject')
  const ended = await page.waitFor('ready')
  expect(ended.phase).toMatchObject({
    state: 'ready',
    view: { decision: { decision: 'reject' } },
  })
  expect(entry?.attempt).toBeUndefined()
  expect(methods(answer).map((f) => f.params.decision)).toEqual([
    'approve_once',
    'reject',
  ])
})
test('原调用停止丢回执不代发，换票后读取实际终态', async () => {
  await post()
  const page = mount()
  const running = await page.waitFor('ready')
  lost = interrupt
  await page.source.stop(running)
  page.off()
  const ended = await mount().waitFor('ready')
  expect(ended.phase).toMatchObject({
    state: 'ready',
    view: { status: 'cancelled', pending: null },
  })
  expect(methods(interrupt)).toHaveLength(1)
  expect(methods(answer)).toHaveLength(0)
})
test('连接断开后重新取票，只恢复原查询；容量错误不重试', async () => {
  await post()
  lost = read
  const first = mount()
  await first.waitFor('ready')
  expect(methods(read)).toHaveLength(2)
  first.off()
  fault = 'capacity'
  await mount().waitFor('error')
  expect(methods(read)).toHaveLength(3)
})
test('未获授权、过期选项、切换窗口和登记失败时不发送正文', async () => {
  fault = 'unavailable'
  expect(await composer.available(target, signal())).toBe(false)
  await expect(post()).rejects.toThrow()
  fault = 'switch'
  await expect(post()).rejects.toThrow()
  fresh = true
  fault = 'save'
  await expect(post()).rejects.toThrow()
  fault = undefined
  privateWindow = true
  expect(await composer.available(target, signal())).toBe(false)
  await expect(post()).rejects.toThrow()
  privateWindow = false
  for (const field of ['profileId', 'subjectId', 'hostEpoch'] as const) {
    connected = { ...identity, [field]: 'foreign' }
    expect(await composer.available(target, signal())).toBe(false)
    await expect(post()).rejects.toThrow()
  }
  expect(methods(start)).toHaveLength(0)
})
for (const change of ['wrong-text', 'wrong-task', 'stale']) {
  test(`${change} 不交付旧原文或审批，只有签名核对可以恢复`, async () => {
    await post()
    const page = mount()
    const shown = await page.waitFor('ready')
    fault = change
    await page.source.answer(shown, 'approve_once')
    const unavailable = await page.waitFor(
      change === 'stale' ? 'stale' : 'error',
    )
    expect(unavailable.phase).not.toHaveProperty('view')
    expect(methods(answer)).toHaveLength(0)
    fault = undefined
    page.source.check(unavailable)
    expect((await page.waitFor('ready')).phase).toMatchObject({
      state: 'ready',
      view: { approvalText: text },
    })
  })
}
test('明确拒绝释放原登记；隐身、旧主体及旧 Host 不能读取原任务或答复', async () => {
  fault = 'stale'
  await expect(post()).rejects.toThrow()
  expect(entry).toBeNull()
  fault = undefined
  await post()
  for (const field of ['profileId', 'subjectId', 'hostEpoch'] as const) {
    connected = { ...identity, [field]: 'foreign' }
    const page = mount()
    await Bun.sleep(30)
    expect(page.source.getSnapshot()).toBeNull()
    expect(page.source.result.getSnapshot()).toBeUndefined()
    page.off()
  }
  expect(methods(read)).toHaveLength(0)
})

async function openRemote() {
  await post()
  const approval = mount()
  await approval.source.answer(await approval.waitFor('ready'), 'approve_once')
  await approval.waitFor('ready')
  approval.off()
  current = {
    ...current,
    reply: {
      kind: 'task',
      state: 'submitted',
      text: '首次回执',
      source: 'external-agent-data',
      taskId,
    },
  }
  return mount()
}
for (const field of ['profileId', 'subjectId', 'hostEpoch'] as const) {
  test(`切换 ${field} 清除已展示的远端正文，不向新身份请求原任务或授权目录`, async () => {
    const page = await openRemote()
    await page.source.refreshTask(await page.waitFor('ready'))
    const old = await page.waitFor('ready')
    expect(page.source.result.getSnapshot()?.[0]?.text).toBe('查询正文')
    const before = seen.length
    connected = { ...identity, [field]: crypto.randomUUID() }
    page.source.check(old)
    expect(page.source.result.getSnapshot()).toBeUndefined()
    const deadline = AbortSignal.timeout(2000)
    while (page.source.getSnapshot() !== null) {
      deadline.throwIfAborted()
      await Bun.sleep(5)
    }
    expect(page.source.progress.getSnapshot()).toBeUndefined()
    expect(page.source.result.getSnapshot()).toBeUndefined()
    await page.source.refreshTask(old)
    expect(seen).toHaveLength(before)
    page.off()
    connected = identity
    const again = mount()
    await again.waitFor('ready')
    expect(again.source.result.getSnapshot()?.[0]?.text).toBe('查询正文')
    expect(methods(taskRefresh)).toHaveLength(1)
    expect(methods(start)).toHaveLength(1)
    expect(methods(cancel)).toHaveLength(0)
  })
}

function holdDiscovery(early = false) {
  const started = Promise.withResolvers<{
    socket: AbortController
    finish: (id?: string) => void
  }>()
  const discoveryId = crypto.randomUUID()
  const previousDiscoveryId = crypto.randomUUID()
  discovery = (notify, socket) => {
    const finish = (id: string = discoveryId) =>
      notify({
        jsonrpc: '2.0',
        method: 'agent/discovery/changed',
        params: {
          status: 'ready',
          previousDiscoveryId,
          discoveryId: id,
          catalogRevision: 2,
        },
      })
    started.resolve({ socket, finish })
    if (early) finish()
    return {
      status: 'discovering',
      previousDiscoveryId,
      discoveryId,
      catalogRevision: 1,
    }
  }
  return started.promise
}

test('目录正在发布时旧结果不回流，提前结束提示和发布后核权仍复用同一连接', async () => {
  const first = await openRemote()
  await first.waitFor('ready')
  first.off()
  const before = sockets.length
  const early = holdDiscovery(true)
  const next = mount()
  await early
  await next.waitFor('ready')
  expect(next.source.result.getSnapshot()?.[0]?.text).toBe('首次回执')
  expect(sockets).toHaveLength(before + 1)
  const waiting = holdDiscovery()
  invalidateAgentDiscovery(crypto.randomUUID())
  const { socket, finish } = await waiting
  await Bun.sleep(0)
  expect(next.source.result.getSnapshot()).toBeUndefined()
  expect(socket.signal.aborted).toBe(false)
  fault = 'stale'
  finish()
  await next.waitFor('stale')
  expect(socket.signal.aborted).toBe(true)
  expect(sockets).toHaveLength(before + 2)
  expect(next.source.result.getSnapshot()).toBeUndefined()
  expect(methods(start)).toHaveLength(1)
  expect(methods(taskRefresh)).toHaveLength(0)
  expect(methods(cancel)).toHaveLength(0)
})

test('错误批次不交付旧版，断线待核对和卸载后到达的提示不串入新会话', async () => {
  const first = await openRemote()
  await first.waitFor('ready')
  first.off()
  const bad = holdDiscovery()
  const page = mount()
  const original = await bad
  original.finish(crypto.randomUUID())
  await page.waitFor('error')
  expect(page.source.result.getSnapshot()).toBeUndefined()
  const lost = holdDiscovery()
  page.source.check(await page.waitFor('error'))
  const old = await lost
  await Bun.sleep(0)
  const retry = holdDiscovery()
  old.socket.abort()
  const latest = await retry
  old.finish()
  expect(page.source.result.getSnapshot()).toBeUndefined()
  expect(latest.socket.signal.aborted).toBe(false)
  page.off()
  expect(latest.socket.signal.aborted).toBe(true)
  latest.finish()
  discovery = undefined
  const restored = mount()
  await restored.waitFor('ready')
  expect(restored.source.result.getSnapshot()?.[0]?.text).toBe('首次回执')
  expect(page.source.result.getSnapshot()).toBeUndefined()
  expect(methods(start)).toHaveLength(1)
  expect(methods(answer)).toHaveLength(1)
  expect(methods(taskRefresh)).toHaveLength(0)
  expect(methods(cancel)).toHaveLength(0)
})

test('两页同时刷新原远端任务，只登记一次；重挂恢复已持久结果，撤权清空两页', async () => {
  const left = await openRemote(),
    right = mount()
  const [l, r] = await Promise.all([
    left.waitFor('ready'),
    right.waitFor('ready'),
  ])
  expect(l.phase).toMatchObject({ remote: { version: 0, latest: null } })
  expect(left.source.result.getSnapshot()?.map((item) => item.text)).toEqual([
    '首次回执',
  ])
  await Promise.all([left.source.refreshTask(l), right.source.refreshTask(r)])
  for (const page of [left, right]) {
    const shown = await page.waitFor('ready')
    expect(shown.phase).toMatchObject({
      view: { reply: { text: '首次回执' } },
      remote: { version: 3, latest: { text: '查询正文' } },
    })
    expect(page.source.result.getSnapshot()?.map((item) => item.text)).toEqual([
      '查询正文',
      '首次回执',
    ])
  }
  const old = await left.waitFor('ready')
  expect(methods(taskRefresh)).toHaveLength(1)
  expect(JSON.stringify(entry)).not.toContain('查询正文')
  expect(JSON.stringify(entry)).not.toContain('首次回执')
  right.off()
  const again = mount()
  expect((await again.waitFor('ready')).phase).toMatchObject({
    remote: { observedVersion: 3 },
  })
  fault = 'stale'
  invalidateAgentDiscovery(crypto.randomUUID())
  for (const page of [left, again]) {
    expect((await page.waitFor('stale')).phase).not.toHaveProperty('remote')
    expect(page.source.result.getSnapshot()).toBeUndefined()
  }
  await left.source.refreshTask(old)
  expect(methods(taskRefresh)).toHaveLength(1)
  expect(methods(start)).toHaveLength(1)
  expect(methods(answer)).toHaveLength(1)
})
test('刷新接纳和后续快照丢失时换票，只读核对原版本，禁止重复外发', async () => {
  const first = await openRemote()
  lost = taskRefresh
  await first.source.refreshTask(await first.waitFor('ready'))
  first.off()
  expect(entry?.attempt).toMatchObject({
    kind: 'query',
    expectedVersion: 0,
    taskId,
  })
  lost = taskRead
  const again = mount()
  expect((await again.waitFor('ready')).phase).toMatchObject({
    remote: { version: 3, latest: { state: 'working' } },
  })
  expect(entry?.attempt).toBeUndefined()
  expect(methods(taskRefresh)).toHaveLength(1)
  expect(methods(taskRead).length).toBeGreaterThan(2)
  expect(methods(start)).toHaveLength(1)
  expect(methods(answer)).toHaveLength(1)
})
test('待核对的查询句柄与首次回执不同时拒绝读取和重放', async () => {
  const first = await openRemote()
  const shown = await first.waitFor('ready')
  first.off()
  assert(entry)
  entry = {
    ...entry,
    attempt: {
      kind: 'query',
      taskId: crypto.randomUUID(),
      id: crypto.randomUUID(),
      expectedVersion: 0,
    },
  }
  const before = methods(taskRead).length
  const again = mount()
  const stale = await again.waitFor('stale')
  expect(stale.phase).not.toHaveProperty('remote')
  await again.source.refreshTask(shown)
  expect(methods(taskRead)).toHaveLength(before)
  expect(methods(taskRefresh)).toHaveLength(0)
})
test('错误任务结果被隔离，未开查询权限仍能查看首次回执', async () => {
  const page = await openRemote()
  const first = await page.waitFor('ready')
  fault = 'swapped'
  await page.source.refreshTask(first)
  expect((await page.waitFor('ready')).phase).toMatchObject({
    view: { reply: { kind: 'task' } },
    remote: 'unavailable',
  })
  page.off()
  fault = 'read-disabled'
  const original = await mount().waitFor('ready')
  expect(original.phase).toMatchObject({
    state: 'ready',
    view: { reply: { kind: 'task' } },
  })
  expect(original.phase).not.toHaveProperty('remote')
  expect(methods(taskRefresh)).toHaveLength(0)
})
test('刷新请求没有写出时只核对原任务，明确再点才发送', async () => {
  const first = await openRemote()
  fault = 'not-written'
  await first.source.refreshTask(await first.waitFor('ready'))
  first.off()
  fault = undefined
  const again = mount()
  const timeout = AbortSignal.timeout(6500)
  while (again.source.getSnapshot()?.phase.state !== 'ready') {
    timeout.throwIfAborted()
    await Bun.sleep(5)
  }
  const checked = await again.waitFor('ready')
  expect(checked.phase).toMatchObject({ remote: { version: 0 } })
  expect(checked.task.attempt).toBe('query')
  expect(methods(taskRefresh)).toHaveLength(1)
  await again.source.refreshTask(checked)
  expect((await again.waitFor('ready')).phase).toMatchObject({
    remote: { version: 3 },
  })
  expect(methods(taskRefresh)).toHaveLength(2)
  expect(entry?.attempt).toBeUndefined()
}, 9000)

test('两页竞争取消和审批，原动作各发送一次，进度侧只接收状态，重挂与清理都不取消', async () => {
  cancellation = null
  const left = await openRemote(),
    right = mount()
  const [a, b] = await Promise.all([
    left.waitFor('ready'),
    right.waitFor('ready'),
  ])
  await Promise.all([left.source.cancelTask(a), right.source.cancelTask(b)])
  expect(methods(cancel)).toHaveLength(1)
  const [pending, second] = await Promise.all([
    left.waitFor('ready'),
    right.waitFor('ready'),
  ])
  expect(pending.phase).toMatchObject({
    remote: { cancellation: { receipt: { pending: cancelIds } } },
  })
  expect(JSON.stringify(left.source.progress.getSnapshot())).not.toContain(
    cancelIds.approvalId,
  )
  await Promise.all([
    left.source.cancelTask(pending, 'approve_once'),
    right.source.cancelTask(second, 'approve_once'),
  ])
  expect(methods(cancelApproval)).toHaveLength(1)
  for (const page of [left, right]) {
    expect((await page.waitFor('ready')).phase).toMatchObject({
      view: { reply: { text: '首次回执' } },
      remote: {
        cancellation: {
          receipt: { outcome: 'settled', observation: { state: 'canceled' } },
        },
      },
    })
    page.off()
  }
  const again = mount()
  const terminal = await again.waitFor('ready')
  await again.source.cancelTask(terminal)
  await again.source.refreshTask(terminal)
  await again.source.dismiss(terminal)
  expect(entry).toBeNull()
  expect(methods(cancel)).toHaveLength(1)
  expect(methods(cancelApproval)).toHaveLength(1)
  expect(methods(taskRefresh)).toHaveLength(0)
  expect(methods(interrupt)).toHaveLength(0)
})

test('取消和批准先登记，再丢失回执。重挂、换票只查原管理请求和审批身份', async () => {
  cancellation = null
  const first = await openRemote()
  lost = cancel
  await first.source.cancelTask(await first.waitFor('ready'))
  first.off()
  expect(entry?.attempt).toMatchObject({
    kind: 'cancel',
    expectedVersion: 0,
    taskId,
  })
  lost = taskRead
  const next = mount()
  const shown = await next.waitFor('ready')
  expect(entry?.attempt).toBeUndefined()
  expect(shown.phase).toMatchObject({
    remote: { cancellation: { receipt: { pending: cancelIds } } },
  })
  lost = cancelApproval
  await next.source.cancelTask(shown, 'approve_once')
  next.off()
  expect(entry?.attempt).toMatchObject({
    kind: 'cancel-approval',
    taskId,
    ...cancelIds,
    version: 3,
  })
  for (const value of [
    text,
    'approve_once',
    '已取消。但不写入会话',
    '首次回执',
    '取消原任务',
  ])
    expect(JSON.stringify(entry)).not.toContain(value)
  const again = mount()
  expect((await again.waitFor('ready')).phase).toMatchObject({
    remote: {
      cancellation: {
        receipt: { decision: { decision: 'approve_once' }, outcome: 'settled' },
      },
    },
  })
  expect(entry?.attempt).toBeUndefined()
  expect(methods(cancel)).toHaveLength(1)
  expect(methods(cancelApproval)).toHaveLength(1)
  expect(methods(start)).toHaveLength(1)
  expect(methods(answer)).toHaveLength(1)
  expect(methods(taskRefresh)).toHaveLength(0)
})

for (const action of [cancel, cancelApproval]) {
  test(`${action} 未写出时保留原定位，只允许核对，不能借刷新或重挂重放`, async () => {
    cancellation = null
    const first = await openRemote()
    if (action === cancelApproval)
      await first.source.cancelTask(await first.waitFor('ready'))
    fault = 'not-written'
    await first.source.cancelTask(
      await first.waitFor('ready'),
      action === cancelApproval ? 'approve_once' : undefined,
    )
    first.off()
    fault = undefined
    const again = mount()
    const timeout = AbortSignal.timeout(6500)
    while (again.source.getSnapshot()?.phase.state !== 'ready') {
      timeout.throwIfAborted()
      await Bun.sleep(10)
    }
    const held = await again.waitFor('ready')
    expect(held.task.attempt).toBe(
      action === cancel ? 'cancel' : 'cancel-approval',
    )
    await again.source.refreshTask(held)
    await again.source.cancelTask(held)
    await again.source.cancelTask(held, 'approve_once')
    expect(methods(action)).toHaveLength(1)
    expect(methods(taskRefresh)).toHaveLength(0)
    expect(methods(interrupt)).toHaveLength(0)
  }, 9000)
}

test('已展示的取消审批在另一页改变或 Profile 调换后不能继续答复', async () => {
  cancellation = null
  const page = await openRemote()
  await page.source.cancelTask(await page.waitFor('ready'))
  const held = await page.waitFor('ready')
  const change = (value: ExpertCancellation | null | undefined) => {
    assert(value?.pending)
    value.pending.approvalId = 'replacement'
  }
  change(cancellation)
  await page.source.cancelTask(held, 'approve_once')
  const latest = await page.waitFor('ready')
  connected = { ...identity, profileId: 'other' }
  await page.source.cancelTask(latest, 'reject')
  expect(methods(cancelApproval)).toHaveLength(0)
  expect(methods(cancel)).toHaveLength(1)
})

test('未写出的取消审批只接受原审批的持久关闭身份，重挂后不会重发', async () => {
  cancellation = null
  const first = await openRemote()
  await first.source.cancelTask(await first.waitFor('ready'))
  fault = 'not-written'
  await first.source.cancelTask(await first.waitFor('ready'), 'approve_once')
  first.off()
  expect(entry?.attempt?.kind).toBe('cancel-approval')
  fault = undefined
  function expire(prior: ExpertCancellation | null | undefined) {
    assert(prior?.pending)
    cancellation = {
      ...prior,
      pending: null,
      status: 'failed',
      outcome: 'not-dispatched',
      closed: { ...cancelIds, status: 'expired' },
    }
  }
  expire(cancellation)
  const later = mount()
  const state = await later.waitFor('ready')
  expect(state.phase).toMatchObject({
    remote: {
      cancellation: {
        receipt: { closed: { ...cancelIds, status: 'expired' } },
      },
    },
  })
  expect(entry?.attempt).toBeUndefined()
  expect(methods(cancel)).toHaveLength(1)
  expect(methods(cancelApproval)).toHaveLength(1)
  expect(methods(taskRefresh)).toHaveLength(0)
})
