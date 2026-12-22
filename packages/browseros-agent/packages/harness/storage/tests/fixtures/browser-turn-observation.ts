import { expect } from 'bun:test'
import type { BrowserTurnInterruptParams } from '@browseros/harness-protocol/app/browser-turn'
import type { connectWire } from './wire-client'

type Wire = ReturnType<typeof connectWire>

/** 与历史入口相同的签名连接顺序。另一条连接仍持有原 Browser 委派观察。 */
export async function observeBrowserRoot(
  wire: Wire,
  target: BrowserTurnInterruptParams,
  history: boolean,
) {
  const { threadId, turnId } = target
  await wire.initialize()
  const { throughSeq, activeTurnId } = await wire.result('thread/read', {
    threadId,
  })
  expect(activeTurnId).toBe(turnId)
  const window = { threadId, throughSeq }
  const reference = { ...window, turnId }
  const watching = history
    ? await wire.result('history/watch', window)
    : await wire.result('thread/list/watch', {})
  expect(watching).toEqual({ status: 'watching' })
  const page = history ? await wire.result('history/read', window) : undefined
  const running = await wire.result('thread/turn/read', reference)
  expect(running).toMatchObject({ ...target, throughSeq, status: 'running' })
  expect(
    await wire.result('browser/turn/delegation/read', target),
  ).toMatchObject({ ...target, throughSeq })
  expect(await wire.result('thread/turn/read', reference)).toEqual(running)

  const changed = history ? 'history/changed' : 'thread/list/changed'
  return {
    throughSeq,
    reference,
    async confirmChange() {
      expect(
        await wire.waitFor(() =>
          wire.frames.find((f) => 'method' in f && f.method === changed),
        ),
      ).toEqual({
        jsonrpc: '2.0',
        method: changed,
        params: { status: 'changed' },
      })

      if (page) expect(await wire.result('history/read', window)).toEqual(page)
    },
  }
}
