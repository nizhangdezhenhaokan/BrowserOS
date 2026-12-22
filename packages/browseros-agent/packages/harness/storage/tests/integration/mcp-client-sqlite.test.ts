/** 正式 Client、两种 Host 装配、真实出站 HTTP 与独立 SQLite 证据。 */
import { expect, test } from 'bun:test'
import { credentialRef } from '@browseros/harness-credentials/api'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { modelFixture } from '../fixtures/native-loop'
import {
  createMcpFixtureServer,
  mcpLoopFixture,
  mcpTool,
  readMcpBinding,
  readMcpCalls,
  remoteTool,
} from '../fixtures/outbound-mcp'
import { toolPlugin } from '../fixtures/tool-plugin'
import { connectWire, origin } from '../fixtures/wire-client'

const hostEpoch = 'mcp-client-sqlite'
const key = 'fixture-mcp-key'
const signal = () => AbortSignal.timeout(5000)
type Mode =
  | 'replace'
  | 'refresh'
  | 'revoke'
  | 'policy'
  | 'unknown'
  | 'error'
  | 'watch'
  | 'isolation'

async function scenario(
  path: string,
  composition: 'static' | 'cordis',
  mode: Mode,
  run: (host: {
    readonly begin: () => Promise<string>
    readonly wait: (turnId: string) => Promise<void>
    readonly upstream: ReturnType<typeof createMcpFixtureServer>
    readonly binding: ReturnType<typeof mcpLoopFixture>
    readonly seen: Promise<void>
    readonly resume: () => void
    readonly credentialRead: Promise<void>
    readonly resumeCredential: () => void
    readonly deny: () => void
    readonly model: ReturnType<typeof modelFixture>
  }) => Promise<void>,
) {
  const seen = Promise.withResolvers<void>()
  const releaseModel = Promise.withResolvers<void>()
  const enteredCredential = Promise.withResolvers<void>()
  const releaseCredential = Promise.withResolvers<void>()
  let checking = false
  let allowed = true
  let first = true
  const model = modelFixture({
    toolName: mcpTool,
    argumentsText: () => '{"note":"same as intent"}',
    finalStep: 2,
    beforeStep(step) {
      if (step === 1 && first) {
        first = false
        seen.resolve()
        return releaseModel.promise
      }
    },
  })
  const evidence: unknown[] = []
  const upstream = createMcpFixtureServer(key, (name, args) => {
    try {
      const row = readMcpCalls(path).find(
        ({ snapshot }) =>
          snapshot.status === 'authorized' || snapshot.status === 'dispatched',
      )
      expect(row?.claimed).toBe(1)
      expect(name).toBe(remoteTool)
      expect(args).toEqual(row?.snapshot.intent.arguments)
      if (!row) throw new Error('远端收到调用前未发现原持久占用')
      const binding = readMcpBinding(path, row.turnId)
      expect(binding[0]?.tools).toEqual([
        row.snapshot.intent.descriptor.reference,
      ])
      evidence.push(null)
    } catch (error) {
      evidence.push(error)
    }
    return mode === 'unknown' ? 'unknown' : undefined
  })
  if (mode === 'watch') upstream.enableWatch()
  if (mode === 'error') upstream.errorReply()
  const binding = mcpLoopFixture(
    path,
    model,
    hostEpoch,
    composition,
    upstream.endpoint,
    key,
    {
      async readCredential(_ref, active) {
        if (checking && (mode === 'revoke' || mode === 'policy')) {
          enteredCredential.resolve()
          await releaseCredential.promise
        }
        active.throwIfAborted()
        return { key, revision: 'material-1' }
      },
      policyAllowed: () => allowed,
    },
  )
  const { fixture, bootstrap, remote, outboundMcp } = binding
  const transport = createHarnessWebSocket({
    port: 0,
    hostEpoch,
    serverInfo: { name: 'mcp-client-fixture', version: '1' },
    allowedOrigins: [origin],
    authenticate: (request) =>
      request.headers.get('authorization') === 'Bearer ws' ? fixture.own : null,
    maxConnections: 1,
    maxPendingRequests: 4,
    maxMessageBytes: 8192,
    maxBufferedBytes: 65536,
    maxSubscriptionsPerConnection: 1,
  })
  let lifecycle: Awaited<ReturnType<typeof createHostLifecycle>> | undefined
  let wire: ReturnType<typeof connectWire> | undefined
  try {
    lifecycle = await createHostLifecycle({
      bootstrap,
      controlPlane: transport,
      startupRollbackTimeoutMs: 5000,
      ...(composition === 'static'
        ? { composition }
        : { composition, plugins: toolPlugin(fixture) }),
    })
    await lifecycle.start()
    await remote.refresh(signal())
    const url = transport.url()
    if (!url) throw new Error('缺少 MCP 正式 Client 地址')
    const client = connectWire(url, 'Bearer ws')
    wire = client
    await client.initialize()
    const threads = new Map<string, string>()
    await run({
      async begin() {
        const {
          thread: { threadId },
        } = await client.result('thread/create', {})
        const { turnId } = await client.result('turn/start', {
          threadId,
          clientRequestId: 'mcp-turn',
          input: [{ type: 'text', text: '使用远端读取工具' }],
          budget: {
            maxSteps: 4,
            maxModelAttempts: 4,
            maxToolCalls: 2,
            timeoutMs: 5500,
          },
        })
        threads.set(turnId, threadId)
        return turnId
      },
      async wait(turnId) {
        const deadline = signal()
        const threadId = threads.get(turnId)
        if (!threadId) throw new Error('缺少本次 Turn')
        for (;;) {
          deadline.throwIfAborted()
          const { turn } = await client.result('turn/read', {
            threadId,
            turnId,
          })
          if (turn.status === 'completed') return
          if (['failed', 'cancelled', 'interrupted'].includes(turn.status))
            throw new Error(
              `MCP Turn 非预期结算 ${JSON.stringify({ turn, calls: readMcpCalls(path).map(({ snapshot }) => snapshot.status), received: upstream.calls() })}`,
            )
          await Bun.sleep(5)
        }
      },
      upstream,
      binding,
      seen: seen.promise,
      resume() {
        checking = true
        releaseModel.resolve()
      },
      credentialRead: enteredCredential.promise,
      resumeCredential() {
        checking = false
        releaseCredential.resolve()
      },
      deny() {
        allowed = false
      },
      model,
    })
    for (const failure of evidence) {
      if (failure) throw failure
    }
  } finally {
    releaseModel.resolve()
    releaseCredential.resolve()
    try {
      if (wire) await wire.close()
      if (lifecycle)
        expect(
          await lifecycle.shutdown({
            signal: signal(),
            deadlineAt: Date.now() + 5000,
          }),
        ).toMatchObject({ status: 'stopped' })
      else {
        outboundMcp.stop()
        await outboundMcp.drain()
      }
      if (mode === 'watch') expect(upstream.closedStreams()).toBe(1)
    } finally {
      upstream.stop()
    }
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(`${composition} 保留有效目录，刷新成功后新 Turn 使用新版`, async () => {
    await withSqliteFile((path) =>
      scenario(path, composition, 'refresh', async (f) => {
        const old = await f.begin()
        await f.seen
        const original = readMcpBinding(path, old)
        expect(original).toMatchObject([
          {
            serverId: 'notes',
            serverRevision: 'server-1',
            tools: [{ toolName: mcpTool }],
          },
        ])
        const originalDirectory = f.binding.remote.inspect()
        if (!original[0]) throw new Error('缺少原 MCP 接纳')
        expect(originalDirectory).toEqual({
          catalogRevision: original[0].catalogRevision,
          tools: [mcpTool],
        })
        const request = JSON.stringify(f.model.requests[0])
        expect(request).toContain('Note revision 1')
        expect(request).not.toContain('hidden')
        expect(request).not.toContain(key)
        expect(request).not.toContain(f.upstream.endpoint)
        for (const invalid of ['duplicate', 'cursor', 'schema'] as const) {
          f.upstream.bad(invalid)
          await expect(f.binding.remote.refresh(signal())).rejects.toThrow(
            '目录刷新失败',
          )
        }
        expect(f.binding.remote.inspect()).toEqual(originalDirectory)
        // 原连接仍可派发，验证失败的候选从未替换旧注册。
        f.resume()
        await f.wait(old)
        expect(
          readMcpCalls(path).find(({ turnId }) => turnId === old),
        ).toMatchObject({
          claimed: 1,
          snapshot: { status: 'succeeded', output: { value: 'note from 1' } },
        })
        expect(f.upstream.calls()).toBe(1)
        f.upstream.bad(undefined)
        await f.binding.remote.refresh(signal())
        expect(f.binding.remote.inspect()?.catalogRevision).not.toBe(
          originalDirectory?.catalogRevision,
        )
        const next = await f.begin()
        await f.wait(next)
        expect(readMcpBinding(path, next)[0]?.connectionId).not.toBe(
          original[0]?.connectionId,
        )
        expect(
          readMcpCalls(path).find(({ turnId }) => turnId === next),
        ).toMatchObject({
          claimed: 1,
          snapshot: { status: 'succeeded', output: { value: 'note from 5' } },
        })
        expect(f.upstream.calls()).toBe(2)
      }),
    )
  }, 15000)

  test(`${composition} 已广告版本被远端宣告失效，原 Turn 零 HTTP 派发`, async () => {
    await withSqliteFile((path) =>
      scenario(path, composition, 'watch', async (f) => {
        const old = await f.begin()
        await f.seen
        const probe = signal()
        while (!f.upstream.sendChanged()) {
          probe.throwIfAborted()
          await Bun.sleep(5)
        }
        while (!f.upstream.deleted()) {
          probe.throwIfAborted()
          await Bun.sleep(5)
        }
        f.resume()
        await f.wait(old)
        expect(readMcpBinding(path, old)[0]?.tools[0]?.toolName).toBe(mcpTool)
        expect(readMcpCalls(path)).toMatchObject([
          { claimed: 0, snapshot: { status: 'failed' } },
        ])
        expect(f.upstream.calls()).toBe(0)
      }),
    )
  }, 15000)

  test(`${composition} 成功换版后，旧 Turn 不借用新连接`, async () => {
    await withSqliteFile((path) =>
      scenario(path, composition, 'replace', async (f) => {
        const old = await f.begin()
        await f.seen
        const original = readMcpBinding(path, old)
        await f.binding.remote.refresh(signal())
        f.resume()
        await f.wait(old)
        expect(readMcpBinding(path, old)).toEqual(original)
        expect(readMcpCalls(path)).toMatchObject([
          { claimed: 0, snapshot: { status: 'failed' } },
        ])
        expect(f.upstream.calls()).toBe(0)
        const next = await f.begin()
        await f.wait(next)
        expect(readMcpBinding(path, next)[0]?.catalogRevision).not.toBe(
          original[0]?.catalogRevision,
        )
        expect(f.upstream.calls()).toBe(1)
      }),
    )
  }, 15000)

  for (const mode of ['revoke', 'policy'] as const) {
    test(`${composition} ${mode} 在实际 HTTP 前异步复核失败，零派发`, async () => {
      await withSqliteFile((path) =>
        scenario(path, composition, mode, async (f) => {
          const turn = await f.begin()
          await f.seen
          f.resume()
          await f.credentialRead
          if (mode === 'revoke') f.binding.grant.revoke()
          else f.deny()
          f.resumeCredential()
          await f.wait(turn)
          expect(f.upstream.calls()).toBe(0)
          expect(readMcpCalls(path)).toMatchObject([
            {
              claimed: 1,
              snapshot: {
                status: 'failed',
                dispatch: 'not-dispatched',
                error: { code: 'mcp-unavailable' },
              },
            },
          ])
        }),
      )
    }, 15000)
  }

  for (const mode of ['unknown', 'error'] as const) {
    test(`${composition} ${mode} 真实 HTTP 结算并保持单次派发`, async () => {
      await withSqliteFile((path) =>
        scenario(path, composition, mode, async (f) => {
          const turn = await f.begin()
          await f.seen
          f.resume()
          await f.wait(turn)
          expect(f.upstream.calls()).toBe(1)
          const rows = readMcpCalls(path)
          expect(rows).toMatchObject([
            {
              claimed: 1,
              snapshot:
                mode === 'error'
                  ? {
                      status: 'failed',
                      dispatch: 'dispatched',
                      error: { code: 'mcp-tool-failed' },
                    }
                  : { status: 'indeterminate', dispatch: 'unknown' },
            },
          ])
          expect(JSON.stringify(rows)).not.toContain('private remote failure')
        }),
      )
    }, 15000)
  }

  test(`${composition} 目录按 Profile、主体和策略版本绑定`, async () => {
    await withSqliteFile((path) =>
      scenario(path, composition, 'isolation', async (f) => {
        const { audience, credentials, outboundMcp } = f.binding
        // 曾登记的授权版本仍绑定原地址和工具范围。
        const temp = {
          ...audience,
          server: { ...audience.server, serverId: 'temp' },
          url: f.upstream.endpoint,
          readOnlyTools: [remoteTool],
        }
        outboundMcp.addServer(temp).dispose()
        expect(() =>
          outboundMcp.addServer({ ...temp, url: 'https://other.example/mcp' }),
        ).toThrow('同版本配置冲突')
        for (const target of [
          {
            ...audience,
            principal: { ...audience.principal, profileId: 'second-profile' },
          },
          {
            ...audience,
            principal: { ...audience.principal, subjectId: 'second-subject' },
          },
          {
            ...audience,
            authorization: {
              ...audience.authorization,
              policyRevision: 'policy-2',
            },
          },
        ]) {
          const config = {
            ...target,
            server: { ...target.server, serverId: 'hidden-notes' },
          }
          credentials.grant(config, credentialRef('ALT_MCP_KEY'))
          await outboundMcp
            .addServer({
              ...config,
              url: f.upstream.endpoint,
              readOnlyTools: [remoteTool],
            })
            .refresh(signal())
        }
        const turn = await f.begin()
        await f.seen
        const request = JSON.stringify(f.model.requests[0])
        expect(request).not.toContain('hidden-notes')
        expect(
          readMcpBinding(path, turn).map(({ serverId }) => serverId),
        ).toEqual(['notes'])
        f.resume()
        await f.wait(turn)
        expect(f.upstream.calls()).toBe(1)
      }),
    )
  }, 15000)
}
