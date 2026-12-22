import assert from 'node:assert/strict'
import { mountSignedProgress } from './sidebar-progress'
import { type HistoryTestPanel, page } from './sidebar-thread-history'

export type Inspect = HistoryTestPanel['inspect']
export const services =
  "document.querySelector('#harness-sidebar-progress-probe .native-services')"
export const serviceCalls = 'globalThis.harnessWorkspaceCardCalls'
export const serviceToggle = `${services}.firstElementChild.click()`
export const serviceCount = (method: string) =>
  `${serviceCalls}.filter(x=>x.method===${JSON.stringify(method)}).length`
export async function mountServices(left: Inspect, right: Inspect) {
  const panels = [page(left), page(right)]
  await Promise.all(
    panels.map(async (p) => {
      await mountSignedProgress(p.inspect, 'service-catalog')
      await p.until(`!!${services}`)
      assert.equal(await p.inspect('harnessWorkspaceSocketCount()'), 0)
      await p.inspect(serviceToggle)
    }),
  )
  return panels as [HistoryTestPanel, HistoryTestPanel]
}
export async function closeServices(panels: HistoryTestPanel[]) {
  await Promise.all(
    panels.map(async (p) => {
      await p.inspect('unmountHarnessProgress()')
      await p.until('harnessWorkspaceSocketCount()===0')
    }),
  )
}
export async function verifySignedCapacity(p: HistoryTestPanel) {
  const {
    largestRequest,
    largestReply,
    maxPending,
    maxConnected,
    maxBuffered,
    maxSubscriptions,
  } = (await p.inspect('globalThis.harnessFrameStats')) as Record<
    | 'largestRequest'
    | 'largestReply'
    | 'maxPending'
    | 'maxConnected'
    | 'maxBuffered'
    | 'maxSubscriptions',
    number
  >
  assert.equal(
    await p.inspect('harnessPublicProjectionOnly()'),
    true,
    '公开帧、可见视图和扩展存储不得含受控私有标记',
  )
  assert.equal(maxConnected, 1)
  assert(maxSubscriptions >= 0 && maxSubscriptions <= 2)
  assert(maxBuffered >= 0 && maxBuffered <= 65_536)
  assert(
    maxPending > 0 && maxPending <= 4,
    `单页在途峰值 ${maxPending} 超出允许范围`,
  )
  assert(largestRequest > 0 && largestRequest <= 8192)
  assert(largestReply > 0 && largestReply <= 8192)
  return {
    largestRequest,
    largestReply,
    maxPending,
    maxConnected,
    maxBuffered,
    maxSubscriptions,
  }
}
export async function verifyServiceCalls(
  p: HistoryTestPanel,
  allowed: string[],
) {
  const hints = await p.inspect('harnessServiceHints')
  assert(
    Array.isArray(hints) &&
      hints.includes('changed') &&
      hints.at(-1) === 'unavailable',
  )
  console.log(
    'Signed service catalog PASS',
    await verifySignedCapacity(p),
    hints.length,
    'bounded changes',
  )
  return p
    .inspect(
      `${serviceCalls}.every(x=>${JSON.stringify(['initialize', 'initialized', 'service/catalog/watch', ...allowed])}.includes(x.method))`,
    )
    .then((result) => assert.equal(result, true))
}
