/** 使用正式 Client、真实 HTTPS、两种生命周期和独立 SQLite 读取版本与授权事实。 */
import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { expertResource } from '@browseros/harness-experts/registry/catalog'
import { createPresetRegistry } from '@browseros/harness-preset/registry'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { scope, withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  attachFixtureExperts,
  createExpertFixtureServer,
  expertId,
  expertTool,
  readExpertBinding,
  readExpertTools,
} from '../fixtures/expert-catalog'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import {
  browserPreset,
  fixtureModelCatalog,
  readPresetTurn,
  rootPreset,
} from '../fixtures/preset'
import { toolPlugin } from '../fixtures/tool-plugin'
import { connectWire, origin } from '../fixtures/wire-client'

const hostEpoch = 'expert-catalog-integration'
const secret = 'test-discovery-bearer'
const signal = () => AbortSignal.timeout(4500)
type Composition = 'static' | 'cordis'
type Mode =
  | 'orchestrator'
  | 'refresh'
  | 'revoke'
  | 'policy'
  | 'shutdown'
  | 'discovery-revoke'
type Wire = ReturnType<typeof connectWire>

async function start(wire: Wire) {
  const {
    thread: { threadId },
  } = await wire.result('thread/create', {})
  const { turnId } = await wire.result('turn/start', {
    threadId,
    clientRequestId: 'expert-turn',
    input: [{ type: 'text', text: '列出本轮专家' }],
    budget: {
      maxSteps: 4,
      maxModelAttempts: 4,
      maxToolCalls: 2,
      timeoutMs: 5000,
    },
  })
  return { threadId, turnId }
}

async function wait(wire: Wire, target: Awaited<ReturnType<typeof start>>) {
  const deadline = signal()
  for (;;) {
    const { turn } = await wire.result('turn/read', target)
    if (turn.status === 'completed') return
    if (['failed', 'cancelled', 'interrupted'].includes(turn.status))
      throw new Error(`专家 Turn 非预期结束 ${JSON.stringify(turn)}`)
    deadline.throwIfAborted()
    await Bun.sleep(5)
  }
}

async function setup(path: string, composition: Composition, mode: Mode) {
  const first = Promise.withResolvers<void>()
  const allowModel = Promise.withResolvers<void>()
  const lookupEntered = Promise.withResolvers<void>()
  const allowLookup = Promise.withResolvers<void>()
  const credentialEntered = Promise.withResolvers<void>()
  const allowCredential = Promise.withResolvers<void>()
  let seen = false
  let blocked = false
  let canRead = true
  let policyAllowed = true
  const peer = await createExpertFixtureServer(secret)
  const model = modelFixture({
    toolName: expertTool,
    finalStep: 2,
    argumentsText: () => '{}',
    beforeStep(step) {
      if (step === 1 && !seen) {
        seen = true
        first.resolve()
        return allowModel.promise
      }
    },
  })
  const f = loopFixture(
    path,
    model,
    true,
    undefined,
    hostEpoch,
    composition === 'static' ? 'static' : 'plugin',
    undefined,
    undefined,
    undefined,
    (base) =>
      fixture.experts.bindTurnSetup(async (request, active) => {
        const setup = await base(request, active)
        return {
          ...setup,
          toolLimits: {
            ...setup.toolLimits,
            maxModelContentBytes: 4096,
            maxResultBytes: 8192,
          },
          assembly: {
            ...setup.assembly,
            limits: { ...setup.assembly.limits, maxTools: 2 },
          },
        }
      }),
  )
  const owner = scope(hostEpoch, 'write')
  const other = {
    ...owner,
    principal: { ...owner.principal, profileId: 'other-profile' },
  }
  const fixture = attachFixtureExperts(f, f.options, peer, {
    other,
    canRead: () => canRead,
    async credentialSource(_ref, active) {
      if (mode === 'discovery-revoke') {
        credentialEntered.resolve()
        await allowCredential.promise
      }
      active.throwIfAborted()
      return { key: secret, revision: 'key-1' }
    },
    policyAllowed: () => policyAllowed,
    async lookup() {
      if (blocked) {
        lookupEntered.resolve()
        await allowLookup.promise
      }
      return [{ address: '127.0.0.1', family: 4 }]
    },
  })
  const transport = createHarnessWebSocket({
    port: 0,
    hostEpoch,
    serverInfo: { name: 'expert-test', version: '1' },
    allowedOrigins: [origin],
    authenticate: (request) =>
      request.headers.get('authorization') === 'Bearer ws' ? f.own : null,
    maxConnections: 1,
    maxPendingRequests: 4,
    maxMessageBytes: 8192,
    maxBufferedBytes: 65536,
    maxSubscriptionsPerConnection: 1,
  })
  let lifecycle: Awaited<ReturnType<typeof createHostLifecycle>> | undefined
  let wire: Wire | undefined
  async function close() {
    allowModel.resolve()
    allowLookup.resolve()
    allowCredential.resolve()
    try {
      await wire?.close()
      if (lifecycle) {
        expect(
          await lifecycle.shutdown({
            signal: signal(),
            deadlineAt: Date.now() + 4500,
          }),
        ).toMatchObject({ status: 'stopped' })
      } else {
        fixture.experts.stop()
        await fixture.experts.drain()
      }
      expect(peer.nonDiscovery()).toBe(0)
    } finally {
      peer.stop()
    }
  }
  try {
    const presets = createPresetRegistry(hostEpoch)
    if (mode === 'orchestrator')
      presets.publish(f.own.profileId, {
        revision: 1,
        defaultRootAgentId: 'orchestrator',
        agents: [rootPreset, browserPreset],
      })
    lifecycle = await createHostLifecycle({
      bootstrap:
        mode === 'orchestrator'
          ? {
              ...fixture.bootstrap,
              presets,
              core: {
                ...fixture.bootstrap.core,
                modelCatalog: fixtureModelCatalog(hostEpoch, f.own),
              },
            }
          : fixture.bootstrap,
      controlPlane: transport,
      startupRollbackTimeoutMs: 5000,
      ...(composition === 'static'
        ? { composition }
        : { composition, plugins: toolPlugin(f) }),
    })
    await lifecycle.start()
    if (mode !== 'shutdown' && mode !== 'discovery-revoke')
      await fixture.refresh(signal())
    const url = transport.url()
    if (!url) throw new Error('缺少正式 Client 地址')
    wire = connectWire(url, 'Bearer ws')
    await wire.initialize()
    return {
      wire,
      lifecycle,
      fixture,
      peer,
      close,
      model,
      other,
      first: first.promise,
      resume: allowModel.resolve,
      denyRead: () => {
        canRead = false
      },
      denyPolicy: () => {
        policyAllowed = false
      },
      credentialEntered: credentialEntered.promise,
      releaseCredential: allowCredential.resolve,
      blockLookup: () => {
        blocked = true
        return lookupEntered.promise
      },
      releaseLookup: allowLookup.resolve,
    }
  } catch (error) {
    await close()
    throw error
  }
}

async function run(
  path: string,
  composition: Composition,
  mode: Mode,
  check: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>,
) {
  const f = await setup(path, composition, mode)
  try {
    await check(f)
  } finally {
    await f.close()
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(
    `${composition} 授权 Orchestrator 只向模型提供专家发现，正式工具派发只返回本次原版本`,
    () =>
      withSqliteFile((path) =>
        run(path, composition, 'orchestrator', async (f) => {
          f.resume()
          for (const version of ['first', 'updated']) {
            if (version === 'updated') {
              f.peer.update('updated')
              await f.fixture.refresh(signal())
            }
            const target = await start(f.wire)
            await wait(f.wire, target)
            const { admission, requests, dispatches } = readPresetTurn(
              path,
              target.turnId,
            )
            expect(admission.configuration.agent.agentDefinitionId).toBe(
              'orchestrator',
            )
            expect(requests[0]?.input.tools.map((t) => t.name)).toEqual([
              expertTool,
            ])
            expect(dispatches).toEqual([expertTool])
            expect(readExpertTools(path, target.turnId)[0]).toMatchObject({
              claimed: 1,
              snapshot: {
                status: 'succeeded',
                output: {
                  value: {
                    agents: [{ id: expertId, name: `Expert ${version}` }],
                  },
                },
              },
            })
          }
        }),
      ),
    15000,
  )
  test(
    `${composition} 正式 Client 固定原专家版本，刷新与 Profile 隔离`,
    async () =>
      withSqliteFile((path) =>
        run(path, composition, 'refresh', async (f) => {
          f.peer.update('other profile')
          await f.fixture.catalog.refresh(f.other, [f.fixture.config], signal())
          f.peer.update('first')
          const before = await start(f.wire)
          await f.first
          const original = readExpertBinding(path, before.turnId)
          expect(original?.entries).toMatchObject([{ expertId }])
          expect(
            f.model.requests[0]?.input.tools.map(({ name }) => name),
          ).toContain(expertTool)
          expect(
            f.fixture.catalog.describe(
              f.fixture.owner,
              original?.entries ?? [],
            ),
          ).toMatchObject([{ name: 'Expert first' }])
          f.peer.invalid(true)
          await expect(f.fixture.refresh(signal())).rejects.toThrow('刷新失败')
          expect(f.fixture.catalog.capture(f.fixture.owner)).toEqual(original)
          f.peer.invalid(false)
          f.peer.update('second')
          await f.fixture.refresh(signal())
          const beforeList = f.peer.calls()
          f.resume()
          await wait(f.wire, before)
          expect(readExpertBinding(path, before.turnId)).toEqual(original)
          expect(readExpertTools(path, before.turnId)).toMatchObject([
            {
              claimed: 1,
              snapshot: {
                status: 'succeeded',
                output: {
                  value: { agents: [], source: 'external-agent-data' },
                },
              },
            },
          ])

          const after = await start(f.wire)
          await wait(f.wire, after)
          const next = readExpertBinding(path, after.turnId)
          expect(next?.catalogRevision).toBe(
            (original?.catalogRevision ?? 0) + 1,
          )
          expect(next?.entries[0]?.expertRevision).not.toBe(
            original?.entries[0]?.expertRevision,
          )
          const [row] = readExpertTools(path, after.turnId)
          expect(row).toMatchObject({
            claimed: 1,
            snapshot: {
              status: 'succeeded',
              intent: { resources: next?.entries.map(expertResource) },
              output: {
                value: {
                  agents: [{ id: expertId, name: 'Expert second' }],
                  source: 'external-agent-data',
                },
              },
            },
          })
          const output = JSON.stringify(row?.snapshot.output)
          for (const privateValue of [
            secret,
            f.peer.cardUrl,
            '/tasks',
            'private-card-metadata',
            'Expert other profile',
          ])
            expect(output).not.toContain(privateValue)
          expect(f.peer.calls()).toBe(beforeList)
          expect(f.peer.authenticated()).toBe(beforeList)
        }),
      ),
    15000,
  )

  for (const mode of ['revoke', 'policy'] as const) {
    test(
      `${composition} ${mode} 在真实工具读取时复核`,
      async () =>
        withSqliteFile((path) =>
          run(path, composition, mode, async (f) => {
            const target = await start(f.wire)
            await f.first
            if (mode === 'revoke') f.denyRead()
            else f.denyPolicy()
            const count = f.peer.calls()
            f.resume()
            await wait(f.wire, target)
            expect(
              readExpertBinding(path, target.turnId)?.entries,
            ).toHaveLength(1)
            expect(readExpertTools(path, target.turnId)).toMatchObject([
              mode === 'revoke'
                ? {
                    claimed: 1,
                    snapshot: {
                      status: 'succeeded',
                      output: { value: { agents: [] } },
                    },
                  }
                : {
                    claimed: 0,
                    snapshot: { status: 'failed', dispatch: 'not-dispatched' },
                  },
            ])
            expect(f.peer.calls()).toBe(count)
          }),
        ),
      15000,
    )
  }

  test(
    `${composition} 真实凭据解析中撤销发现权，零 HTTPS 发包`,
    async () =>
      withSqliteFile((path) =>
        run(path, composition, 'discovery-revoke', async (f) => {
          const refreshing = f.fixture.refresh(signal()).catch((error) => error)
          await f.credentialEntered
          f.fixture.grant.revoke()
          f.releaseCredential()
          expect(await refreshing).toBeInstanceOf(Error)
          expect(f.fixture.catalog.capture(f.fixture.owner)).toBeUndefined()
          expect(f.peer.calls()).toBe(0)
        }),
      ),
    15000,
  )

  test(
    `${composition} 关闭保留 SQLite 资格直到原发现操作退出`,
    async () =>
      withSqliteFile((path) =>
        run(path, composition, 'shutdown', async (f) => {
          const entered = f.blockLookup()
          const discovering = f.fixture
            .refresh(signal())
            .catch((error) => error)
          await entered
          const incomplete = await f.lifecycle.shutdown({
            signal: AbortSignal.timeout(80),
            deadlineAt: Date.now() + 80,
          })
          expect(incomplete).toMatchObject({ status: 'incomplete' })
          using db = new Database(path, { readonly: true })
          const owner = () =>
            db
              .query(
                'SELECT host_epoch FROM harness_host_ownership WHERE singleton = 1',
              )
              .get()
          expect(owner()).toEqual({ host_epoch: hostEpoch })
          f.releaseLookup()
          expect(await discovering).toBeInstanceOf(Error)
          expect(
            await f.lifecycle.shutdown({
              signal: signal(),
              deadlineAt: Date.now() + 4500,
            }),
          ).toMatchObject({ status: 'stopped' })
          expect(owner()).toEqual({ host_epoch: null })
          expect(f.peer.calls()).toBe(0)
        }),
      ),
    15000,
  )
}
