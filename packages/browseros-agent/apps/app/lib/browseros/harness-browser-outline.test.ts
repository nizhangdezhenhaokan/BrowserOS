import { expect, mock, test } from 'bun:test'
import {
  readBrowserOutline,
  watchBrowserOutline,
} from './harness-browser-outline'
import {
  createThreadDetailSlot,
  type ThreadDetailConnection,
} from './harness-thread-detail-watch'

const target = { threadId: 'original', turnId: 'root', acceptedSeq: 2 }
const saved = {
  receipt: target,
  hostEpoch: 'epoch',
  profileId: 'p',
  subjectId: 's',
}
const base = { ...target, purpose: 'page_outline', throughSeq: 35 }
const child = {
  throughSeq: 11,
  settled: true,
  status: 'completed',
  axStatus: 'succeeded',
}
const proof = {
  ...base,
  delegation: { approval: 'approve_once', status: 'succeeded', child },
}
const outline = {
  ...base,
  schemaVersion: 1,
  settledSeq: 25,
  childThroughSeq: 11,
  text: '标题候选 · <script>',
  truncated: false,
}
type Client = ThreadDetailConnection['client']
function caseRead(evidence: object, body: object | null) {
  const request = mock(async (method: string) =>
    method === 'browser/turn/delegation/read' ? evidence : { outline: body },
  )
  const run = () =>
    readBrowserOutline(
      { request } as unknown as Client,
      target,
      new AbortController().signal,
      34,
    )
  return { request, run }
}
test('只交付有界标签文本，允许原根之后有更新，空结算不合成正文', async () => {
  expect(await caseRead(proof, { ...outline, throughSeq: 40 }).run()).toEqual({
    text: outline.text,
    truncated: false,
  })
  expect(await caseRead(proof, null).run()).toBeNull()
})
test('原接纳、审批、AX、父子水位及原输出不能相互替代', async () => {
  for (const bad of [
    { threadId: 'b' },
    { turnId: 'other' },
    { acceptedSeq: 3 },
    { throughSeq: 32 },
    { purpose: undefined },
  ]) {
    const { run, request } = caseRead({ ...proof, ...bad }, outline)
    await expect(run()).rejects.toBeDefined()
    expect(request).toHaveBeenCalledTimes(1)
  }
  for (const bad of [
    { threadId: 'b' },
    { turnId: 'other' },
    { acceptedSeq: 3 },
    { throughSeq: 34 },
    { childThroughSeq: 9 },
    { settledSeq: 35 },
    { schemaVersion: 2 },
    { text: '<script>' },
    { raw: 'secret' },
  ])
    await expect(
      caseRead(proof, { ...outline, ...bad }).run(),
    ).rejects.toBeDefined()
  for (const bad of [
    { status: 'failed' },
    { approval: 'reject' },
    { child: { ...child, settled: false } },
    { child: { ...child, axStatus: 'failed' } },
  ])
    await expect(
      caseRead(
        { ...proof, delegation: { ...proof.delegation, ...bad } },
        outline,
      ).run(),
    ).rejects.toBeDefined()
})

test('失效提示抢在正文之前抵达，迟到帧不交付且只解除原实例的观察', async () => {
  const lifetime = new AbortController()
  const reply = Promise.withResolvers<unknown>(),
    started = Promise.withResolvers<void>()
  const update = mock((_value: unknown) => {}),
    reconnect = mock(() => {})
  const slot = createThreadDetailSlot(lifetime.signal, reconnect)
  const watchId = crypto.randomUUID()
  const request = mock(async (method: string, _params: unknown) => {
    if (method === 'browser/turn/delegation/watch')
      return { status: 'watching', watchId }
    if (method === 'browser/turn/delegation/read') return proof
    if (method === 'browser/turn/outline/read') {
      started.resolve()
      return reply.promise
    }
    if (method === 'browser/turn/delegation/unwatch') return {}
    throw new Error('意外请求')
  })
  const watch = watchBrowserOutline(saved, () => 32, {
    connection: { slot, client: { request } as unknown as Client },
    lifetime: lifetime.signal,
  })
  watch(lifetime.signal, update)
  await started.promise
  function ended(id: string) {
    slot.notify({
      jsonrpc: '2.0',
      method: 'browser/turn/delegation/changed',
      params: { watchId: id, status: 'ended' },
    })
  }
  ended(crypto.randomUUID())
  expect(update).not.toHaveBeenCalled()
  ended(watchId)
  reply.resolve({ outline })
  await Bun.sleep(1)
  expect(update.mock.calls).toEqual([[{ state: 'unavailable' }]])
  expect(request.mock.calls.map(([m, p]) => [m, p])).toEqual([
    [
      'browser/turn/delegation/watch',
      { ...target, releasable: true, observeResult: true },
    ],
    ['browser/turn/delegation/read', target],
    ['browser/turn/outline/read', target],
    ['browser/turn/delegation/unwatch', { ...target, watchId }],
  ])
  lifetime.abort()
  expect(reconnect).not.toHaveBeenCalled()
})
