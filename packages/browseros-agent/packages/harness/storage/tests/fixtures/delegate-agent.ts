import assert from 'node:assert/strict'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { DELEGATE_AGENT } from '../../../core/src/tools/delegate-agent'
import {
  type BrowserFixtureOptions,
  delegateFixture,
  type Mode,
} from './delegate-agent-setup'
import { connectWire, origin } from './wire-client'

type Composition = 'static' | 'cordis'

export async function openDelegateFixture(
  path: string,
  composition: Composition,
  mode: Mode,
  hostEpoch = `delegate-${crypto.randomUUID()}`,
  browser?: BrowserFixtureOptions,
) {
  const {
    bootstrap,
    fixture,
    entered,
    cancelled,
    release,
    model,
    tab,
    turnInput,
  } = delegateFixture(path, mode, hostEpoch, browser)
  const transport = createHarnessWebSocket({
    port: 0,
    hostEpoch,
    serverInfo: { name: 'delegate-test', version: '1' },
    allowedOrigins: [origin],
    authenticate: () => fixture.own,
    maxConnections: 2,
    maxPendingRequests: 4,
    maxMessageBytes: 8192,
    maxBufferedBytes: 65536,
    maxSubscriptionsPerConnection: 1,
  })
  const host = await createHostLifecycle({
    composition,
    bootstrap,
    controlPlane: transport,
    startupRollbackTimeoutMs: 5000,
  })
  await host.start()
  const url = transport.url()
  if (!url) throw new Error('缺少委派测试 WS')
  const wire = connectWire(url, 'Bearer test')
  await wire.initialize()
  return {
    wire,
    entered,
    cancelled,
    release,
    model,
    tab,
    async start() {
      const {
        thread: { threadId },
      } = await wire.result('thread/create', {})
      const { turnId } = await wire.result('turn/start', {
        threadId,
        ...turnInput,
      })
      return { threadId, turnId }
    },
    async close() {
      release.resolve()
      await wire.close()
      assert.equal(
        (
          await host.shutdown({
            signal: AbortSignal.timeout(6000),
            deadlineAt: Date.now() + 6000,
          })
        ).status,
        'stopped',
      )
      assert.equal(
        fixture.tool.registry.find(
          `${hostEpoch}:delegate-agent`,
          DELEGATE_AGENT,
        ),
        undefined,
      )
    },
  }
}
