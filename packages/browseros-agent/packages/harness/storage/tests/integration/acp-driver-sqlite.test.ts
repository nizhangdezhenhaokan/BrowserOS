import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createPresetRegistry } from '@browseros/harness-preset/registry'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import { attachFixtureAcp, fixtureAcpPreset } from '../fixtures/acp'
import { scope, withSqliteFile } from '../fixtures/core-sqlite-harness'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import {
  fixtureModelCatalog,
  readPresetTurn,
  rootPreset,
} from '../fixtures/preset'
import {
  ACP_FIXTURE_SESSION,
  ACP_FIXTURE_STDERR,
} from '../fixtures/stdio-acp-agent'
import { connectWire, origin } from '../fixtures/wire-client'

type Composition = 'static' | 'cordis'
type Target = { threadId: string; turnId: string }
type Trace = { event: string; data?: unknown }
type Fixture = Awaited<ReturnType<typeof openFixture>>
const input = [
  { type: 'text', text: 'ACP 第一段🙂' },
  { type: 'text', text: ' ACP 第二段' },
] as const

function readTrace(path: string): Trace[] {
  try {
    return readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function until<T>(read: () => T | undefined | Promise<T | undefined>) {
  const signal = AbortSignal.timeout(11_000)
  for (;;) {
    signal.throwIfAborted()
    const value = await read()
    if (value !== undefined) return value
    await Bun.sleep(5)
  }
}

function terminal(fixture: Fixture, { threadId, turnId }: Target) {
  return until(async () => {
    const { turn } = await fixture.owner.result('turn/read', {
      threadId,
      turnId,
    })
    return isTerminalTurnStatus(turn.status) ? turn : undefined
  })
}

async function openFixture(
  path: string,
  composition: Composition,
  mode = 'complete',
  beforeDispatch?: () => Promise<void>,
) {
  const hostEpoch = `acp-${crypto.randomUUID()}`
  const model = modelFixture()
  const fixture = loopFixture(path, model, true, undefined, hostEpoch)
  const { own, guest } = fixture
  const tracePath = `${path}.acp.jsonl`
  const bound = attachFixtureAcp(fixture, tracePath, {
    mode,
    isolation: mode === 'isolation' ? 'required' : 'trusted-local',
  })
  const presets = createPresetRegistry(hostEpoch)
  const publish = (revision: number, authorized: boolean) =>
    presets.publish(own.profileId, {
      revision,
      defaultRootAgentId: 'orchestrator',
      agents: authorized ? [rootPreset, fixtureAcpPreset] : [rootPreset],
    })
  publish(1, true)
  const callerAccess = createCallerAccess(hostEpoch, async ({ caller }) => {
    const principal =
      caller.type === 'connection' ? caller.session : caller.principal
    const allowed = [own, guest].some(
      (who) =>
        who.profileId === principal.profileId &&
        who.subjectId === principal.subjectId,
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
    serverInfo: { name: 'acp-test', version: '1' },
    allowedOrigins: [origin],
    authenticate(request) {
      return request.headers.get('authorization') === 'Bearer guest'
        ? guest
        : own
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
      ...bound.options,
      presets,
      core: {
        ...bound.options.core,
        callerAccess,
        modelCatalog: fixtureModelCatalog(hostEpoch, own),
        async authorizeDispatch(check) {
          if (check.configuration.driver.kind === 'acp')
            await beforeDispatch?.()
          return bound.options.core.authorizeDispatch(check)
        },
      },
    },
    controlPlane: transport,
    startupRollbackTimeoutMs: 5000,
  })
  await host.start()
  const url = transport.url()
  assert(url)
  const owner = connectWire(url, 'Bearer owner')
  const outsider = connectWire(url, 'Bearer guest')
  const capabilities = (await owner.initialize()).capabilities
  await outsider.initialize()
  return {
    owner,
    outsider,
    capabilities,
    grant: bound.grant,
    withdraw: () => publish(2, false),
    trace: () => readTrace(tracePath),
    model,
    release: () => writeFileSync(`${tracePath}.release`, ''),
    async start() {
      const { thread } = await owner.result('thread/create', {
        agentDefinitionId: fixtureAcpPreset.agent.agentDefinitionId,
      })
      assert.equal(thread.driver, 'acp')
      const submit = () =>
        owner.result('turn/start', {
          threadId: thread.threadId,
          clientRequestId: 'acp-turn-1',
          input: [...input],
        })
      const { turnId } = await submit()
      return { threadId: thread.threadId, turnId, submit }
    },
    async close() {
      writeFileSync(`${tracePath}.release`, '')
      await Promise.all([owner.close(), outsider.close()])
      expect(
        (
          await host.shutdown({
            signal: AbortSignal.timeout(7000),
            deadlineAt: Date.now() + 7000,
          })
        ).status,
      ).toBe('stopped')
    },
  }
}

for (const composition of ['static', 'cordis'] as const) {
  test(`${composition} 真实单轮 ACP、输出投影、审批默认拒绝和重放幂等`, async () => {
    await withSqliteFile(async (path) => {
      const fixture = await openFixture(path, composition)
      try {
        expect(fixture.capabilities.drivers).toContainEqual({
          kind: 'acp',
          capabilities: {
            interrupt: true,
            resume: false,
            steer: false,
            approvalBridge: false,
            contextInspection: 'opaque',
          },
        })
        expect(
          (
            await fixture.outsider.call('thread/create', {
              agentDefinitionId: fixtureAcpPreset.agent.agentDefinitionId,
            })
          ).error.data,
        ).toMatchObject({ code: 'PERMISSION_DENIED' })
        expect(fixture.trace()).toEqual([])
        const target = await fixture.start()
        expect((await terminal(fixture, target)).status).toBe('completed')
        expect((await target.submit()).turnId).toBe(target.turnId)
        const evidence = fixture.trace()
        expect(evidence.map(({ event }) => event)).toEqual([
          'spawn',
          'initialize',
          'session/new',
          'session/prompt',
          'permission',
          'stdin-eof',
          'exit',
        ])
        expect(evidence[0]?.data).not.toBe(process.pid)
        expect(
          evidence.find(({ event }) => event === 'session/prompt')?.data,
        ).toMatchObject({
          sessionId: ACP_FIXTURE_SESSION,
          prompt: input,
        })
        expect(
          evidence.find(({ event }) => event === 'permission')?.data,
        ).toEqual({
          outcome: { outcome: 'cancelled' },
        })
        const committed = readPresetTurn(path, target.turnId)
        expect(committed.admission.configuration.driver).toMatchObject({
          kind: 'acp',
          acp: fixtureAcpPreset.acp,
        })
        expect(committed.requests).toEqual([])
        expect(fixture.model.requests).toEqual([])
        expect(committed.dispatches).toEqual([])
        const { events } = await fixture.owner.result('events/read', {
          threadId: target.threadId,
          afterSeq: 0,
        })
        const publicFacts = JSON.stringify(events)
        expect(publicFacts).not.toContain(ACP_FIXTURE_SESSION)
        expect(publicFacts).not.toContain(ACP_FIXTURE_STDERR)
        expect(publicFacts).toContain(input.map(({ text }) => text).join(''))
        expect(
          events.filter(({ type }) => type === 'turn/settled'),
        ).toHaveLength(1)
      } finally {
        await fixture.close()
      }
    })
  }, 24_000)

  test.each(['handshake-hang', 'prompt-hang'] as const)(
    `${composition} %s 中断时只取消原 session 并等待退出`,
    async (mode) => {
      await withSqliteFile(async (path) => {
        const fixture = await openFixture(path, composition, mode)
        try {
          const target = await fixture.start()
          await until(() =>
            fixture
              .trace()
              .find(
                ({ event }) =>
                  event ===
                  (mode === 'handshake-hang' ? 'session/new' : 'permission'),
              ),
          )
          const address = { threadId: target.threadId, turnId: target.turnId }
          await fixture.owner.result('turn/interrupt', address)
          if (mode === 'prompt-hang') {
            await until(() =>
              fixture.trace().find(({ event }) => event === 'stdin-eof'),
            )
            expect(
              (await fixture.owner.result('turn/read', address)).turn.status,
            ).toBe('cancelling')
            expect(fixture.trace().some(({ event }) => event === 'exit')).toBe(
              false,
            )
            fixture.release()
          }
          expect((await terminal(fixture, target)).status).toBe('cancelled')
          const evidence = fixture.trace()
          expect(evidence.at(-1)?.event).toBe('exit')
          expect(
            evidence.filter(({ event }) => event === 'session/prompt'),
          ).toHaveLength(mode === 'handshake-hang' ? 0 : 1)
          expect(
            evidence.filter(({ event }) => event === 'session/cancel'),
          ).toEqual(
            mode === 'handshake-hang'
              ? []
              : [
                  {
                    event: 'session/cancel',
                    data: { sessionId: ACP_FIXTURE_SESSION },
                  },
                ],
          )
        } finally {
          await fixture.close()
        }
      })
    },
    24_000,
  )

  test.each([
    'crash',
    'oversized',
    'wrong-session',
    'isolation',
    'ordinary-grant',
  ] as const)(
    `${composition} %s 保留明确结果，零重发`,
    async (mode) => {
      await withSqliteFile(async (path) => {
        const fixture = await openFixture(path, composition, mode)
        try {
          const target = await fixture.start()
          const denied = mode === 'isolation' || mode === 'ordinary-grant'
          expect((await terminal(fixture, target)).status).toBe(
            denied ? 'failed' : 'interrupted',
          )
          await target.submit()
          const evidence = fixture.trace()
          if (denied) expect(evidence).toEqual([])
          else
            expect(
              evidence.filter(({ event }) => event === 'session/prompt'),
            ).toHaveLength(1)
        } finally {
          await fixture.close()
        }
      })
    },
    24_000,
  )

  test.each(['grant', 'preset'] as const)(
    `${composition} 原 %s 撤回后零子进程`,
    async (mode) => {
      await withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const fixture = await openFixture(path, composition, 'complete', () => {
          entered.resolve()
          return release.promise
        })
        try {
          const target = await fixture.start()
          await entered.promise
          if (mode === 'grant') fixture.grant.revoke()
          else fixture.withdraw()
          release.resolve()
          expect((await terminal(fixture, target)).status).toBe('failed')
          expect(
            readPresetTurn(path, target.turnId).admission.configuration.driver,
          ).toMatchObject({ acp: fixtureAcpPreset.acp })
          expect(fixture.trace()).toEqual([])
        } finally {
          release.resolve()
          await fixture.close()
        }
      })
    },
    20_000,
  )
}
