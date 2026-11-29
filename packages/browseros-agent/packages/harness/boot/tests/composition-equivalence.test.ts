import { expect, test } from 'bun:test'
import type { HarnessLifecycleEvent } from '@browseros/harness-protocol/events/lifecycle'
import { createHarnessWebSocket } from '../../../../apps/server/src/harness/websocket'
import { createHarnessClient } from '../../client/src/client'
import { withSqliteFile } from '../../storage/tests/fixtures/core-sqlite-harness'
import {
  loopFixture,
  modelFixture,
} from '../../storage/tests/fixtures/native-loop'
import { normalizeTranscript } from '../../storage/tests/fixtures/normalize-transcript'
import { toolPlugin } from '../../storage/tests/fixtures/tool-plugin'
import { createHostLifecycle } from '../src/lifecycle/host-lifecycle'

async function waitFor<T>(read: () => T | undefined): Promise<T> {
  const signal = AbortSignal.timeout(5000)
  for (;;) {
    signal.throwIfAborted()
    const value = read()
    if (value !== undefined) return value
    await Bun.sleep(5)
  }
}

async function run(composition: 'static' | 'cordis', interrupt: boolean) {
  let transcript: unknown
  await withSqliteFile(async (path) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const model = modelFixture({
      onExecute: () => entered.resolve(),
      ...(interrupt
        ? { beforeStep: () => release.promise, finished: release.promise }
        : {}),
    })
    const fixture = loopFixture(
      path,
      model,
      true,
      undefined,
      'native-loop-sqlite',
      composition === 'cordis' ? 'plugin' : 'static',
    )
    const events: HarnessLifecycleEvent[] = []
    const origin = 'http://127.0.0.1:8080'
    const transport = createHarnessWebSocket({
      port: 0,
      hostEpoch: fixture.options.hostEpoch,
      serverInfo: { name: 'composition-test', version: '1' },
      allowedOrigins: [origin],
      authenticate: () => fixture.own,
      maxConnections: 1,
      maxPendingRequests: 4,
      maxMessageBytes: 8192,
      maxBufferedBytes: 65536,
      maxSubscriptionsPerConnection: 1,
    })
    const host = await createHostLifecycle({
      bootstrap: fixture.options,
      controlPlane: transport,
      ...(composition === 'cordis'
        ? { composition, plugins: toolPlugin(fixture) }
        : { composition }),
      startupRollbackTimeoutMs: 5000,
    })
    let client: ReturnType<typeof createHarnessClient> | undefined
    try {
      await host.start()
      const url = transport.url()
      if (!url) throw new Error('缺少 WebSocket 地址')
      const Socket = WebSocket as unknown as new (
        url: string | URL,
        options: Bun.WebSocketOptions,
      ) => WebSocket
      client = createHarnessClient({
        url,
        clientInfo: { name: 'parity-test', version: '1' },
        maxReassembledBytes: 65536,
        createSocket: (address) => new Socket(address, { headers: { origin } }),
      })
      const init = await client.connect()
      const health = await client.request('health/ping', undefined)
      const { thread } = await client.request('thread/create', {})
      const watch = await client.subscribeThread(
        { threadId: thread.threadId, afterSeq: 0 },
        {
          applyEvent(event) {
            events.push(event)
          },
        },
      )
      const params = {
        threadId: thread.threadId,
        clientRequestId: 'same-request',
        input: [{ type: 'text' as const, text: '相同输入' }],
      }
      const accepted = await client.request('turn/start', params)
      const target = { threadId: thread.threadId, turnId: accepted.turnId }
      let decision: unknown
      if (interrupt) {
        await entered.promise
        decision = await client.request('turn/interrupt', target)
        release.resolve()
      } else {
        const approval = await waitFor(
          () =>
            events.find((event) => event.type === 'approval/requested')?.payload
              .approval,
        )
        expect(fixture.values).toEqual([])
        decision = await client.request('approval/respond', {
          ...target,
          invocationId: approval.invocationId,
          approvalId: approval.approvalId,
          decision: 'approve_once',
        })
      }
      await waitFor(() => events.find((event) => event.type === 'turn/settled'))
      const turn = await client.request('turn/read', target)
      await waitFor(() =>
        watch.appliedSeq === turn.throughSeq ? true : undefined,
      )
      expect(turn.turn.status).toBe(interrupt ? 'cancelled' : 'completed')
      expect(await client.request('turn/start', params)).toEqual(accepted)
      const history = await client.readHistory({
        threadId: thread.threadId,
        limit: 2,
      })
      transcript = {
        capabilities: init.capabilities,
        health,
        thread,
        accepted,
        decision,
        turn,
        events,
        history,
        modelRequests: model.requests.length,
        toolDispatch: fixture.values,
      }
      expect(model.requests.length).toBe(interrupt ? 1 : 3)
      expect(fixture.values).toEqual(interrupt ? [] : [1, 2])
    } finally {
      release.resolve()
      client?.close()
      expect(
        await host.shutdown({
          signal: AbortSignal.timeout(5000),
          deadlineAt: Date.now() + 5000,
        }),
      ).toMatchObject({ status: 'stopped' })
      if (composition === 'cordis')
        expect(
          fixture.tool.registry.find('native-tools', 'echo-count'),
        ).toBeUndefined()
    }
  })
  return normalizeTranscript(transcript)
}

test.each([false, true])(
  '双装配 RPC、持久事件、历史投影和工具派发一致，interrupt=%s',
  async (interrupt) => {
    expect(await run('cordis', interrupt)).toEqual(
      await run('static', interrupt),
    )
  },
)
