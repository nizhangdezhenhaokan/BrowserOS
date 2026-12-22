import { expect } from 'bun:test'
import assert from 'node:assert/strict'
import type { BrowserTurnDelegationReadParams } from '@browseros/harness-protocol/app/browser-turn'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { watchDelegation } from './browser-turn-delegation'
import type { connectWire } from './wire-client'

const release = 'browser/turn/delegation/unwatch'
/** 同一真实待审批根上反复重开，未命中和无权退订都不能腾出名额。 */
export async function checkDelegationLeases(
  panel: ReturnType<typeof connectWire>,
  unsigned: ReturnType<typeof connectWire>,
  target: BrowserTurnDelegationReadParams,
) {
  const start = () =>
    panel.result(watchDelegation, { ...target, releasable: true })
  const first = await start()
  assert(first.watchId)
  const previous = { ...target, watchId: first.watchId }
  expect((await unsigned.call(release, previous)).error.data).toMatchObject({
    code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
  })
  expect(await panel.result(release, previous)).toEqual({
    status: 'unsubscribed',
  })
  expect(await panel.result(release, previous)).toEqual({ status: 'not_found' })
  const next = await start()
  assert(next.watchId && first.watchId !== next.watchId)
  const active = { ...target, watchId: next.watchId }
  for (const other of [
    previous,
    { ...active, threadId: crypto.randomUUID() },
    { ...active, turnId: crypto.randomUUID() },
    { ...active, acceptedSeq: target.acceptedSeq + 1 },
  ]) {
    expect(await panel.result(release, other)).toEqual({ status: 'not_found' })
    expect(
      (await panel.call(watchDelegation, target)).error.data,
    ).toMatchObject({ code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE })
  }
  expect(await panel.result(release, active)).toEqual({
    status: 'unsubscribed',
  })
}
