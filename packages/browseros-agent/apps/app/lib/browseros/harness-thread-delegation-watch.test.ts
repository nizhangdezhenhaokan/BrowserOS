import { expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type { BrowserDelegation } from '@browseros/harness-client-ui/browser-progress'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'
import {
  type ThreadDetailConnection,
  watchThreadDelegation,
} from './harness-thread-delegation-watch'
import { createThreadDetailSlot } from './harness-thread-detail-watch'

const target = { threadId: 'thread', turnId: 'turn', acceptedSeq: 5 }
const start = 'browser/turn/delegation/watch'
const stop = 'browser/turn/delegation/unwatch'
const tick = () => Bun.sleep(0)
const first = crypto.randomUUID()
const second = crypto.randomUUID()
function setup() {
  const owner = new AbortController()
  const reconnect = mock(() => owner.abort())
  const slot = createThreadDetailSlot(owner.signal, reconnect)
  const request = mock(
    async (method: string, _params: unknown): Promise<unknown> =>
      method === start
        ? { status: 'watching', watchId: first }
        : { status: 'unsubscribed' },
  )
  const read = mock(async (): Promise<BrowserDelegation> => null)
  let floor = 5
  const client = { request } as unknown as ThreadDetailConnection['client']
  const watch = watchThreadDelegation(
    { client, slot },
    target,
    owner.signal,
    () => floor,
    read,
  )
  function mount() {
    const row = new AbortController()
    const update = mock((_next: unknown) => {})
    const handle = watch(row.signal, update)
    return { close: () => row.abort(), update, ...handle }
  }
  return {
    reconnect,
    mount,
    read,
    request,
    owner,
    advance() {
      floor++
    },
    hint(status: 'watching' | 'ended', watchId = first) {
      slot.notify({
        jsonrpc: '2.0',
        method: 'browser/turn/delegation/changed',
        params: { status, watchId },
      })
    },
  }
}
test('收起等待在途观察回执，新行等原编号归还，迟到提示不能结束新观察', async () => {
  const x = setup()
  const receipt = Promise.withResolvers<unknown>()
  const released = Promise.withResolvers<unknown>()
  x.request
    .mockReturnValueOnce(receipt.promise)
    .mockReturnValueOnce(released.promise)
    .mockResolvedValueOnce({ status: 'watching', watchId: second })
  const a = x.mount()
  await tick()
  a.close()
  const b = x.mount()
  await tick()
  expect(x.request).toHaveBeenCalledTimes(1)
  receipt.resolve({ status: 'watching', watchId: first })
  await tick()
  expect(
    x.request.mock.calls.map(([method, params]) => [method, params]),
  ).toEqual([
    [start, { ...target, releasable: true }],
    [stop, { ...target, watchId: first }],
  ])
  expect(x.read).not.toHaveBeenCalled()
  released.resolve({ status: 'unsubscribed' })
  await tick()
  expect(a.update).not.toHaveBeenCalled()
  x.hint('ended')
  await tick()
  expect(x.read).toHaveBeenCalledTimes(1)
  expect(b.update).toHaveBeenLastCalledWith({
    state: 'ready',
    mode: 'watching',
    detail: null,
  })
  b.close()
  await tick()
  expect(x.request.mock.calls.at(-1)?.[1]).toEqual({
    ...target,
    watchId: second,
  })
  expect(x.reconnect).not.toHaveBeenCalled()
})
test('子流和连点合并；ended 后再读原证明，不能把失效或拒绝当作成功', async () => {
  const x = setup()
  const a = x.mount()
  await tick()
  const stale = Promise.withResolvers<BrowserDelegation>()
  x.read
    .mockReturnValueOnce(stale.promise)
    .mockRejectedValueOnce(new Error('撤权'))
  a.refresh()
  x.hint('watching')
  x.hint('watching')
  await tick()
  expect(x.read).toHaveBeenCalledTimes(2)
  x.hint('ended')
  x.advance()
  stale.resolve(null)
  await tick()
  expect(x.read).toHaveBeenCalledTimes(3)
  expect(a.update.mock.calls.map(([next]) => next)).toEqual([
    { state: 'ready', mode: 'watching', detail: null },
    { state: 'unavailable' },
  ])
  expect(x.request.mock.calls.at(-1)?.[0]).toBe(stop)
})
test('仅不支持可释放观察的旧 Host 手动降级；拒绝授权不读、不换票', async () => {
  const x = setup()
  x.request.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      message: 'old',
    }),
  )
  const old = x.mount()
  await tick()
  expect(old.update).toHaveBeenCalledWith({
    state: 'ready',
    detail: null,
    mode: 'manual',
  })
  x.request.mockRejectedValueOnce(
    new JsonRpcResponseError({
      code: HARNESS_RPC_ERROR_CODE,
      message: 'denied',
      data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
    }),
  )
  const denied = x.mount()
  await tick()
  expect(denied.update).toHaveBeenCalledWith({ state: 'unavailable' })
  expect(x.read).toHaveBeenCalledTimes(1)
  expect(x.reconnect).not.toHaveBeenCalled()
})
test('断线或迟到读取不交付；退订状态未知时只废弃本代，排队的订阅不能复用', async () => {
  const x = setup()
  const stale = Promise.withResolvers<BrowserDelegation>()
  x.read.mockReturnValueOnce(stale.promise)
  const a = x.mount()
  await tick()
  x.request.mockRejectedValueOnce(new Error('lost'))
  a.close()
  const b = x.mount()
  await tick()
  stale.resolve(null)
  await tick()
  expect(a.update).not.toHaveBeenCalled()
  expect(b.update).not.toHaveBeenCalled()
  expect(x.reconnect).toHaveBeenCalledTimes(1)
  expect(x.request).toHaveBeenCalledTimes(2)
})
