import { expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type { BindThreadInterrupt } from '@browseros/harness-client-ui/thread-history'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import { JSON_RPC_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { ThreadClient } from './harness-thread-controls'
import { createThreadDetailSlot } from './harness-thread-detail-watch'

const readLatest = mock(async () => {
  throw new Error('不得读取最近的执行')
})
mock.module('@wxt-dev/storage', () => ({ storage: { getItem: readLatest } }))
const { bindThreadExpert } = await import('./harness-thread-expert')
const scope = { hostEpoch: 'epoch', profileId: 'profile', subjectId: 'subject' }
const start = 'expert/turn/watch'
const stop = 'expert/turn/unwatch'
const read = 'expert/turn/read'
const task = 'expert/task/read'
const tick = () => Bun.sleep(0)
const ref = { threadId: 'thread', turnId: 'turn', acceptedSeq: 2 }
const turn: ThreadTurnView = {
  ...ref,
  status: 'completed',
  createdAt: 1,
  startedAt: 2,
  completedAt: 3,
  throughSeq: 18,
}
const target = {
  ...ref,
  clientRequestId: 'first',
  textDigest: 'a'.repeat(64),
  expertRevision: crypto.randomUUID(),
  expertId: 'reports',
}
const taskId = crypto.randomUUID()
const reply = {
  kind: 'task',
  text: '首次',
  source: 'external-agent-data',
  state: 'working',
  taskId,
}
const view = {
  ...target,
  status: 'completed',
  throughSeq: 18,
  approvalText: null,
  pending: null,
  decision: {
    threadId: 'thread',
    turnId: 'turn',
    approvalId: 'approval',
    invocationId: 'call',
    decision: 'approve_once',
    decidedAt: 2,
    status: 'recorded',
    decidedSeq: 9,
  },
  reply,
}
const updated = {
  ...target,
  taskId,
  version: 5,
  phase: 'updated',
  observedVersion: 5,
  latest: { ...reply, text: '本地观察' },
}
function setup() {
  const watchId = crypto.randomUUID()
  const owner = new AbortController()
  const transport = new AbortController()
  const reconnect = mock(() => transport.abort())
  const slot = createThreadDetailSlot(transport.signal, reconnect)
  const initialization = {
    hostEpoch: scope.hostEpoch,
    session: { ...scope, connectionId: 'panel' },
  }
  const request = mock(
    async (method: string, _params: unknown): Promise<unknown> => {
      if (method === start) return { watchId, target }
      if (method === read) return view
      if (method === task) return updated
      if (method === stop) return { status: 'unsubscribed' }
      throw new Error(method)
    },
  )
  const client = {
    request,
    initialization,
    connectionSignal: transport.signal,
  } as unknown as ThreadClient
  const bind = () =>
    bindThreadExpert(
      { turn, signal: owner.signal } as Parameters<BindThreadInterrupt>[0],
      client,
      scope,
      slot,
    )
  return {
    owner,
    transport,
    request,
    watchId,
    initialization,
    reconnect,
    bind,
    hint(status: 'revoked' | 'changed', id = watchId) {
      slot.notify({
        jsonrpc: '2.0',
        method: 'expert/turn/changed',
        params: { status, watchId: id },
      })
    },
  }
}

test('只借原连接按三元组定位，独立读原任务和最近本地观察，不取扩展最近请求', async () => {
  const p = setup()
  const row = p.bind()
  await tick()
  expect(row.expert.getSnapshot()).toMatchObject({
    state: 'ready',
    expertRevision: target.expertRevision,
  })
  expect(row.expert.result.getSnapshot()?.map((r) => r.text)).toEqual([
    '本地观察',
    '首次',
  ])
  expect(
    p.request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([
    [start, ref],
    [read, target],
    [task, { ...target, taskId }],
  ])
  p.hint('revoked', crypto.randomUUID())
  expect(row.expert.getSnapshot().state).toBe('ready')
  p.owner.abort()
  await tick()
  expect(p.request.mock.calls.at(-1)?.slice(0, 2)).toEqual([
    stop,
    { ...ref, watchId: p.watchId },
  ])
  expect(row.expert.result.getSnapshot()).toBeUndefined()
  expect(readLatest).not.toHaveBeenCalled()
  expect(p.reconnect).not.toHaveBeenCalled()
})
test('手动刷新防重，变更突发只补查一次，撤回即清除并隔离未完成的本地读', async () => {
  const p = setup()
  const row = p.bind()
  await tick()
  const late = Promise.withResolvers<unknown>()
  p.request.mockImplementationOnce(() => late.promise)
  row.expert.refresh()
  row.expert.refresh()
  await tick()
  expect(p.request.mock.calls).toHaveLength(4)
  p.hint('changed')
  p.hint('changed')
  late.resolve(view)
  await tick()
  expect(p.request.mock.calls.filter(([m]) => m === read)).toHaveLength(3)
  const stale = Promise.withResolvers<unknown>()
  p.request.mockImplementationOnce(() => stale.promise)
  p.hint('changed')
  p.hint('revoked')
  expect(row.expert.getSnapshot().state).toBe('revoked')
  stale.resolve(view)
  await tick()
  expect(row.expert.result.getSnapshot()).toBeUndefined()
  expect(p.request.mock.calls.at(-1)?.[0]).toBe(stop)
  p.owner.abort()
})
test('目标、首次回执、Task、根水位及远端版本不匹配时隔离过期结果', async () => {
  for (const patch of [
    { turnId: 'other' },
    { threadId: 'wrong' },
    { acceptedSeq: 8 },
  ]) {
    const p = setup()
    p.request.mockResolvedValueOnce({
      watchId: p.watchId,
      target: { ...target, ...patch },
    })
    const row = p.bind()
    await tick()
    expect(row.expert.getSnapshot().state).toBe('revoked')
    expect(p.request.mock.calls.map(([m]) => m)).toEqual([start, stop])
    p.owner.abort()
  }
  for (const patch of [
    { expertRevision: crypto.randomUUID() },
    { throughSeq: 15 },
    { clientRequestId: 'second' },
    { status: 'failed' },
  ]) {
    const p = setup()
    const row = p.bind()
    await tick()
    p.request.mockResolvedValueOnce({ ...view, ...patch })
    row.expert.refresh()
    await tick()
    expect(row.expert.result.getSnapshot()).toBeUndefined()
    p.owner.abort()
  }
  const p = setup()
  const row = p.bind()
  await tick()
  p.request
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce({ ...updated, version: 3, observedVersion: 3 })
  row.expert.refresh()
  await tick()
  expect(row.expert.getSnapshot().state).toBe('unavailable')
  expect(row.expert.result.getSnapshot()).toBeUndefined()
  p.owner.abort()
})
test('身份、Host 代或原 Turn 改变停止交付；无能力的 Host 不回退到其他任务', async () => {
  for (const key of ['profileId', 'hostEpoch', 'subjectId'] as const) {
    const p = setup()
    const row = p.bind()
    if (key === 'hostEpoch') p.initialization.hostEpoch = 'other'
    else p.initialization.session[key] = 'other'
    await tick()
    expect(row.expert.getSnapshot().state).toBe('revoked')
    expect(p.request.mock.calls.find(([m]) => m === read)).toBeUndefined()
    p.owner.abort()
  }
  const old = setup()
  old.request.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
      message: 'old',
    }),
  )
  const oldRow = old.bind()
  await tick()
  expect(oldRow.expert.getSnapshot().state).toBe('unsupported')
  expect(old.request).toHaveBeenCalledTimes(1)
  old.owner.abort()
  const p = setup()
  const row = p.bind()
  await tick()
  row.update({ ...turn, turnId: 'successor' })
  row.expert.refresh()
  await tick()
  expect(row.expert.result.getSnapshot()).toBeUndefined()
  expect(p.request.mock.calls.at(-1)?.[0]).toBe(stop)
  p.owner.abort()
})
