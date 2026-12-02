/** 用正式 Client、真实 Provider HTTP 和独立 SQLite 连接核对同一轮版本。 */
import { expect, test } from 'bun:test'
import type { PresetReference } from '@browseros/harness-core-api/configuration'
import { createPresetRegistry } from '@browseros/harness-preset/registry'
import type { PresetDefinition } from '@browseros/harness-preset/schema'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import {
  caller,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  deepSeekLoopFixture,
  done,
  frame,
  sseHeaders,
  toolEnd,
  toolStart,
  usage,
} from '../fixtures/deepseek-provider'
import {
  childTask,
  openDelegationFixture,
  shutdown,
} from '../fixtures/local-delegation'
import {
  browserPreset,
  fixtureModel,
  fixtureModelCatalog,
  readPresetTurn,
  rootPreset,
} from '../fixtures/preset'
import { connectWire, origin } from '../fixtures/wire-client'

type Composition = 'static' | 'cordis'
type Wire = ReturnType<typeof connectWire>
const applied = { maxSteps: 3, maxToolCalls: 2, timeoutMs: 7000 }
const v1 = {
  ...rootPreset,
  agent: {
    ...rootPreset.agent,
    tools: [...rootPreset.agent.tools, 'echo-count'],
    budget: { maxSteps: 5, maxToolCalls: 4, timeoutMs: 9000 },
  },
  budget: { maxSteps: 4, maxToolCalls: 1, timeoutMs: 8000 },
}
const v2 = {
  ...v1,
  revision: 'preset-2',
  agent: {
    ...v1.agent,
    revision: '2',
    instructions: ['Orchestrator 第二版固定指令。'],
  },
  tools: ['load_skill', 'act'],
}
const ref = ({ presetId, revision }: PresetReference) => ({
  presetId,
  revision,
})
const publication = (revision: number, root: PresetDefinition) => ({
  revision,
  defaultRootAgentId: 'orchestrator',
  agents: [root, browserPreset],
})
const success =
  frame({ choices: [{ delta: { content: '完成' }, finish_reason: 'stop' }] }) +
  frame(usage) +
  done

interface RequestBody {
  model: string
  messages: { role: string; content?: string }[]
  tools?: { function: { name: string } }[]
}

async function runHost(
  composition: Composition,
  fixture: ReturnType<typeof deepSeekLoopFixture>,
  presets: ReturnType<typeof createPresetRegistry>,
  exercise: (owner: Wire, guest: Wire) => Promise<void>,
) {
  const { own, guest, configuration } = fixture
  const { hostEpoch } = configuration
  const access = createCallerAccess(hostEpoch, async ({ caller }) => {
    const who = caller.type === 'connection' ? caller.session : caller.principal
    const allowed = [own, guest].some(
      (principal) =>
        principal.profileId === who.profileId &&
        principal.subjectId === who.subjectId,
    )
    return allowed
      ? {
          allowed: true,
          authorization: scope(hostEpoch, 'write').authorization,
        }
      : { allowed: false }
  })
  const transport = createHarnessWebSocket({
    port: 0,
    hostEpoch,
    serverInfo: { name: 'preset-test', version: '1' },
    allowedOrigins: [origin],
    authenticate(request) {
      const token = request.headers.get('authorization')
      return token === 'Bearer owner'
        ? own
        : token === 'Bearer guest'
          ? guest
          : null
    },
    maxConnections: 2,
    maxPendingRequests: 4,
    maxMessageBytes: 8192,
    maxBufferedBytes: 65536,
    maxSubscriptionsPerConnection: 1,
  })
  const host = await createHostLifecycle({
    composition,
    bootstrap: {
      ...configuration,
      presets,
      core: {
        ...configuration.core,
        callerAccess: access,
        async resolveAdmissionPlan(request, signal) {
          const result = await configuration.core.resolveAdmissionPlan(
            request,
            signal,
          )
          if (!result.ok) return result
          const { budget } = result.value
          return {
            ok: true,
            value: {
              ...result.value,
              budget: {
                accountId: request.execution.turnId,
                limits: { ...budget.limits, maxSteps: 2, maxToolCalls: 3 },
              },
            },
          }
        },
      },
    },
    controlPlane: transport,
    startupRollbackTimeoutMs: 5000,
  })
  try {
    await host.start()
    const url = transport.url()
    if (!url) throw new Error('缺少 Preset 测试 WS 地址')
    const owner = connectWire(url, 'Bearer owner')
    const visitor = connectWire(url, 'Bearer guest')
    try {
      await Promise.all([owner.initialize(), visitor.initialize()])
      await exercise(owner, visitor)
    } finally {
      await Promise.all([owner.close(), visitor.close()])
    }
  } finally {
    const result = await host.shutdown({
      signal: AbortSignal.timeout(5000),
      deadlineAt: Date.now() + 5000,
    })
    expect(result.status).toBe('stopped')
    fixture.revokeCredential()
  }
}

function params(threadId: string, clientRequestId: string) {
  return {
    threadId,
    clientRequestId,
    input: [{ type: 'text' as const, text: clientRequestId }],
    budget: applied,
  }
}

async function terminal(wire: Wire, threadId: string, turnId: string) {
  const signal = AbortSignal.timeout(6500)
  for (;;) {
    signal.throwIfAborted()
    const { turn } = await wire.result('turn/read', { threadId, turnId })
    if (isTerminalTurnStatus(turn.status)) return turn
    await Bun.sleep(5)
  }
}

const modelEndpoint = {
  modelId: 'preset-model',
  idleTimeoutMs: 3000,
  credentialSource: async () => ({
    key: 'preset-test-key',
    revision: 'source-1',
  }),
}

for (const composition of ['static', 'cordis'] as const) {
  test(`${composition} 可信父调用原子接纳 Browser，沿用预算和原执行链`, async () => {
    await withSqliteFile(async (path) => {
      const host = `preset-child-${composition}`
      const { principal } = scope(host, 'write')
      const presets = createPresetRegistry(host)
      presets.publish(principal.profileId, publication(1, v1))
      const child = Promise.withResolvers<{
        threadId: string
        turnId: string
      }>()
      const fixture = await openDelegationFixture(path, composition, host, {
        nativeChild: true,
        presetAssembly: {
          presets,
          modelCatalog: fixtureModelCatalog(host, principal),
        },
        async tool(boot, intent) {
          try {
            const wrong = await boot.admitLocalDelegation(intent, {
              ...childTask,
              targetAgentId: 'orchestrator',
            })
            expect(wrong).toMatchObject({
              status: 'rejected',
              error: { data: { code: 'PERMISSION_DENIED' } },
            })
            const result = await boot.admitLocalDelegation(intent, {
              ...childTask,
              targetAgentId: 'browser',
              budget: { ...childTask.budget, maxToolCalls: 0 },
            })
            if (result.status !== 'accepted')
              throw new Error(`Browser 未接纳 ${JSON.stringify(result)}`)
            const { threadId, turnId } = result.execution
            const target = { threadId, turnId }
            const wait = AbortSignal.timeout(5000)
            for (;;) {
              wait.throwIfAborted()
              const { turn } = requireSuccess(
                await boot.facade.readTurn(caller(host), target),
              )
              if (isTerminalTurnStatus(turn.status)) {
                expect(turn.status).toBe('completed')
                break
              }
              await Bun.sleep(5)
            }
            child.resolve(target)
          } catch (cause) {
            child.reject(cause)
            throw cause
          }
        },
      })
      try {
        const parent = await fixture.startParent()
        const wait = AbortSignal.timeout(5000)
        const target = await Promise.race([
          child.promise,
          new Promise<never>((_, reject) =>
            wait.addEventListener('abort', () => reject(wait.reason), {
              once: true,
            }),
          ),
        ])
        const original = readPresetTurn(path, parent.turnId).admission
        const { admission, requests, dispatches } = readPresetTurn(
          path,
          target.turnId,
        )
        expect(admission.configuration).toMatchObject({
          preset: ref(browserPreset),
          agent: { agentDefinitionId: 'browser', revision: '1' },
          driver: { model: fixtureModel },
        })
        expect(admission.context).toMatchObject({
          authorization: { readOnly: true },
          lineage: {
            type: 'delegation',
            parentThreadId: parent.threadId,
            parentTurnId: parent.turnId,
          },
          budget: {
            accountId: original.context.budget.accountId,
            limits: { maxSteps: 1, maxToolCalls: 0 },
          },
        })
        expect(requests[0]?.input.instructions.map(({ text }) => text)).toEqual(
          [browserPreset.agent.instructions.join('\n')],
        )
        expect(requests[0]?.input.tools).toEqual([])
        expect(dispatches).toEqual([])
      } finally {
        expect((await fixture.boot.shutdown(shutdown())).status).toBe('stopped')
      }
    })
  }, 20_000)

  test(`${composition} Preset 换版固定原指令、模型、工具和有效预算`, async () => {
    await withSqliteFile(async (path) => {
      const firstRequest = Promise.withResolvers<RequestBody>()
      const release = Promise.withResolvers<void>()
      const received: RequestBody[] = []
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          const body = (await request.json()) as RequestBody
          received.push(body)
          if (received.length === 1) {
            firstRequest.resolve(body)
            await release.promise
            return new Response(
              frame(toolStart) + frame(toolEnd) + frame(usage) + done,
              {
                headers: sseHeaders,
              },
            )
          }
          return new Response(success, { headers: sseHeaders })
        },
      })
      const fixture = deepSeekLoopFixture(
        path,
        { ...modelEndpoint, baseURL: server.url.href },
        true,
      )
      const { catalog, configuration, own } = fixture
      const version2 = {
        ...fixture.model,
        providerRevision: 'test-2',
        modelId: 'default-model',
      }
      const defaultProvider = {
        ...fixture.provider,
        providerRevision: version2.providerRevision,
        models: fixture.provider.models.map((model) => ({
          ...model,
          modelId: version2.modelId,
        })),
      }
      const grant = fixture.grant(version2)
      catalog.publish(
        own.profileId,
        2,
        [fixture.provider, defaultProvider],
        version2,
      )
      const presets = createPresetRegistry(configuration.hostEpoch)
      presets.publish(
        own.profileId,
        publication(1, { ...v1, model: fixture.model }),
      )
      try {
        await runHost(composition, fixture, presets, async (owner, guest) => {
          for (const id of ['browser', 'unknown']) {
            expect(
              (await owner.call('thread/create', { agentDefinitionId: id }))
                .error.data,
            ).toMatchObject({ code: 'PERMISSION_DENIED' })
          }
          expect(
            (
              await guest.call('thread/create', {
                agentDefinitionId: 'orchestrator',
              })
            ).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          expect(
            (await guest.call('thread/create', {})).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          expect(() =>
            presets.publish(own.profileId, {
              ...publication(2, v2),
              defaultRootAgentId: 'browser',
            }),
          ).toThrow()

          const { thread } = await owner.result('thread/create', {})
          expect(thread).toMatchObject({
            agentDefinitionId: 'orchestrator',
            origin: { type: 'root' },
          })
          const old = await owner.result(
            'turn/start',
            params(thread.threadId, 'original'),
          )
          try {
            await Promise.race([
              firstRequest.promise,
              terminal(owner, thread.threadId, old.turnId).then((turn) => {
                if (!received.length)
                  throw new Error(`首次请求未发出 ${JSON.stringify(turn)}`)
              }),
            ])
            expect(received[0]).toMatchObject({ model: fixture.model.modelId })
            presets.publish(own.profileId, {
              ...publication(2, v2),
              retained: [ref(v1)],
            })
          } finally {
            release.resolve()
          }
          expect(
            (await terminal(owner, thread.threadId, old.turnId)).status,
          ).toBe('completed')
          const current = await owner.result(
            'turn/start',
            params(thread.threadId, 'after-publication'),
          )
          expect(
            await terminal(owner, thread.threadId, current.turnId),
          ).toMatchObject({ status: 'completed' })
          const evidence = readPresetTurn(path, old.turnId)
          expect(evidence.admission.configuration).toMatchObject({
            preset: ref(v1),
            agent: { agentDefinitionId: 'orchestrator', revision: '1' },
            driver: { model: fixture.model },
          })
          expect(evidence.admission.context.budget.limits).toMatchObject({
            maxSteps: 2,
            maxToolCalls: 1,
            timeoutMs: 7000,
          })
          expect(evidence.dispatches).toEqual(['echo-count'])
          expect(fixture.observed).toEqual([7])
          expect(evidence.requests).toHaveLength(2)

          const latest = readPresetTurn(path, current.turnId)
          expect(latest.admission.configuration).toMatchObject({
            preset: ref(v2),
            agent: { agentDefinitionId: 'orchestrator', revision: '2' },
            driver: { model: version2 },
          })
          expect(latest.dispatches).toEqual([])
          const snapshots = [...evidence.requests, ...latest.requests]
          expect(received).toHaveLength(3)
          for (const [index, body] of received.entries()) {
            const request = snapshots[index]
            if (!request) throw new Error('缺少与实际 HTTP 对应的 SQLite 请求')
            const instructions =
              index < 2 ? v1.agent.instructions : v2.agent.instructions
            const expected = [instructions.join('\n')]
            expect(request.input.instructions.map(({ text }) => text)).toEqual(
              expected,
            )
            expect(
              body.messages
                .filter(({ role }) => role === 'system')
                .map(({ content }) => content),
            ).toEqual(expected)
            const tools = index < 2 ? ['echo-count'] : []
            expect(request.input.tools.map(({ name }) => name)).toEqual(tools)
            expect(
              body.tools?.map(({ function: tool }) => tool.name) ?? [],
            ).toEqual(tools)
            expect(body.model).toBe(request.configuration.model.modelId)
          }
          expect(
            await owner.result(
              'turn/start',
              params(thread.threadId, 'original'),
            ),
          ).toEqual(old)

          // 已配置的精确模型被目录撤回时，默认路由仍有效但不能代替它。
          presets.publish(
            own.profileId,
            publication(3, {
              ...v1,
              revision: 'preset-3',
              model: fixture.model,
            }),
          )
          catalog.publish(own.profileId, 3, [defaultProvider], version2)
          expect(
            (
              await owner.call(
                'turn/start',
                params(thread.threadId, 'removed-model'),
              )
            ).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          expect(received).toHaveLength(3)
        })
      } finally {
        release.resolve()
        grant.revoke()
        await server.stop(true)
      }
    })
  }, 20_000)

  test(`${composition} HTTP 前撤销原 Preset，保留已提交接纳且零 HTTP 和派发`, async () => {
    await withSqliteFile(async (path) => {
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      let checks = 0
      let requests = 0
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
          requests++
          return new Response(
            frame(toolStart) + frame(toolEnd) + frame(usage) + done,
            { headers: sseHeaders },
          )
        },
      })
      const fixture = deepSeekLoopFixture(
        path,
        {
          ...modelEndpoint,
          baseURL: server.url.href,
          async beforeCredentialCheck() {
            if (++checks === 2) {
              entered.resolve()
              await release.promise
            }
          },
        },
        true,
      )
      const { own, configuration } = fixture
      const presets = createPresetRegistry(configuration.hostEpoch)
      presets.publish(own.profileId, publication(1, v1))
      try {
        await runHost(composition, fixture, presets, async (owner) => {
          const {
            thread: { threadId },
          } = await owner.result('thread/create', {
            agentDefinitionId: 'orchestrator',
          })
          const { turnId } = await owner.result(
            'turn/start',
            params(threadId, 'before-revoke'),
          )
          try {
            await Promise.race([
              entered.promise,
              terminal(owner, threadId, turnId).then((turn) => {
                throw new Error(
                  `没有进入发请求前的凭据复核 ${JSON.stringify(turn)}`,
                )
              }),
            ])
            expect(readPresetTurn(path, turnId).requests).toHaveLength(1)
            expect(requests).toBe(0)
            presets.publish(own.profileId, publication(2, v2))
          } finally {
            release.resolve()
          }
          expect(await terminal(owner, threadId, turnId)).toMatchObject({
            status: 'failed',
            error: { code: 'native-loop-preset-unavailable' },
          })
          const stored = readPresetTurn(path, turnId)
          expect(stored.admission.configuration).toMatchObject({
            preset: ref(v1),
            agent: { revision: '1' },
            driver: { model: fixture.model },
          })
          expect(stored.dispatches).toEqual([])
          expect(fixture.observed).toEqual([])
          expect(requests).toBe(0)
        })
      } finally {
        release.resolve()
        await server.stop(true)
      }
    })
  }, 20_000)
}
