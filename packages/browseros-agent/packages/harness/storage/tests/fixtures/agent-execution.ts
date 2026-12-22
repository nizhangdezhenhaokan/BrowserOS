import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createPresetRegistry } from '@browseros/harness-preset/registry'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import { attachFixtureAcp, fixtureAcpPreset, fixtureJobAcpPreset } from './acp'
import { scope } from './core-sqlite-harness'
import { loopFixture, modelFixture } from './native-loop'
import { fixtureModelCatalog, rootPreset } from './preset'
import { readAcpJobMember } from './stdio-acp-agent'
import { connectWire, origin } from './wire-client'

type Composition = 'static' | 'cordis'
export type Target = { threadId: string; turnId: string }
type Trace = { event: string; data?: unknown }
type Fixture = Awaited<ReturnType<typeof openFixture>>
export const input = [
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

export async function until<T>(
  read: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 11_000,
) {
  const signal = AbortSignal.timeout(timeoutMs)
  for (;;) {
    signal.throwIfAborted()
    const value = await read()
    if (value !== undefined) return value
    await Bun.sleep(5)
  }
}

export function terminal(fixture: Fixture, { threadId, turnId }: Target) {
  return until(async () => {
    const { turn } = await fixture.owner.result('turn/read', {
      threadId,
      turnId,
    })
    return isTerminalTurnStatus(turn.status) ? turn : undefined
  })
}

export async function openFixture(
  path: string,
  composition: Composition,
  mode = 'complete',
  beforeDispatch?: () => Promise<void>,
  windowsJob = false,
) {
  const hostEpoch = `acp-${crypto.randomUUID()}`
  const model = modelFixture()
  const fixture = loopFixture(path, model, true, undefined, hostEpoch)
  const { own, guest } = fixture
  const tracePath = `${path}.acp.jsonl`
  const bound = attachFixtureAcp(fixture, tracePath, {
    mode,
    windowsJob,
    isolation: mode === 'isolation' ? 'required' : 'trusted-local',
  })
  const presets = createPresetRegistry(hostEpoch)
  const publish = (revision: number, authorized: boolean) =>
    presets.publish(own.profileId, {
      revision,
      defaultRootAgentId: 'orchestrator',
      agents: authorized
        ? [rootPreset, windowsJob ? fixtureJobAcpPreset : fixtureAcpPreset]
        : [rootPreset],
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
    hostEpoch,
    host,
    grant: bound.grant,
    withdraw: () => publish(2, false),
    trace: () => readTrace(tracePath),
    jobMember: () => readAcpJobMember(tracePath),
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
      assert.equal(
        (
          await host.shutdown({
            signal: AbortSignal.timeout(7000),
            deadlineAt: Date.now() + 7000,
          })
        ).status,
        'stopped',
      )
    },
  }
}

/** 实际的两个单轮 ACP 子进程。由受控装配写入，产品 Host 只读交接后的持久证据。 */
export async function seedAgentExecutions(
  path: string,
  composition: Composition,
) {
  const fixture = await openFixture(path, composition)
  try {
    const first = await fixture.start()
    const { threadId } = first
    assert.equal((await terminal(fixture, first)).status, 'completed')
    const next = await fixture.owner.result('turn/start', {
      threadId,
      clientRequestId: 'acp-turn-2',
      input: [{ type: 'text', text: 'ACP 新一轮' }],
    })
    assert.notEqual(next.turnId, first.turnId)
    assert.equal((await terminal(fixture, next)).status, 'completed')
    const trace = fixture.trace()
    for (const item of [
      'spawn',
      'initialize',
      'session/new',
      'session/prompt',
      'stdin-eof',
      'exit',
    ])
      assert.equal(trace.filter((e) => e.event === item).length, 2, item)
    assert.deepEqual(
      trace.filter((e) => e.event === 'permission').map((e) => e.data),
      [
        { outcome: { outcome: 'cancelled' } },
        { outcome: { outcome: 'cancelled' } },
      ],
    )
    assert.deepEqual(fixture.model.requests, [])
    const original = await first.submit()
    assert.equal(first.turnId, original.turnId)
    return {
      threadId,
      original,
      next,
      check() {
        assert.deepEqual(fixture.trace(), trace)
        for (const { event, data } of trace)
          if (event === 'spawn') {
            assert(typeof data === 'number' && data !== process.pid)
            assert.throws(() => process.kill(data, 0), { code: 'ESRCH' })
          }
      },
    }
  } finally {
    await fixture.close()
  }
}
