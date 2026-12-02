import assert from 'node:assert/strict'
import type { BrowserTabBackend } from '@browseros/harness-browser/api'
import { createBrowserService } from '@browseros/harness-browser/service'
import { BROWSER_SNAPSHOT } from '@browseros/harness-browser/tools/snapshot'
import { createPresetRegistry } from '@browseros/harness-preset/registry'
import { createHarnessWebSocket } from '../../../../../apps/server/src/harness/websocket'
import { createReadCurrentToolPolicy } from '../../../boot/src/factories/read-current-tool-policy'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import { DELEGATE_AGENT } from '../../../core/src/tools/delegate-agent'
import { scope } from './core-sqlite-harness'
import { loopFixture, modelFixture } from './native-loop'
import { browserPreset, fixtureModelCatalog, rootPreset } from './preset'
import { connectWire, origin } from './wire-client'

type Composition = 'static' | 'cordis'
type Mode =
  | 'completed'
  | 'cancelled'
  | 'deadline'
  | 'budget'
  | 'denied'
  | 'approval'
  | 'failed'
  | 'bounded'
const task = {
  agentId: 'browser',
  task: '总结页面内容',
  input: { url: 'https://example.test/' },
  expectedOutput: { fields: ['title'] },
}

interface BrowserFixtureOptions {
  readonly backend: BrowserTabBackend
  readonly otherProfile?: boolean
  readonly denyTabResource?: boolean
  readonly snapshotArguments?: string
  readonly beforeChildDispatch?: (signal: AbortSignal) => Promise<void>
  readonly previousHost?: string
}

export async function openDelegateFixture(
  path: string,
  composition: Composition,
  mode: Mode,
  hostEpoch = `delegate-${crypto.randomUUID()}`,
  browser?: BrowserFixtureOptions,
) {
  const entered = Promise.withResolvers<void>()
  const cancelled = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const model = modelFixture({
    toolName: (_step, { context }) =>
      browser && context.lineage.type === 'delegation'
        ? BROWSER_SNAPSHOT
        : DELEGATE_AGENT,
    argumentsText: (_step, { context }) =>
      browser && context.lineage.type === 'delegation'
        ? (browser.snapshotArguments ?? '{}')
        : JSON.stringify(task),
    finalStep: ({ context }) =>
      context.lineage.type === 'delegation' && !browser ? 1 : 2,
    finalText: ({ context }) =>
      mode === 'bounded' && context.lineage.type === 'delegation'
        ? '页😀"'.repeat(180)
        : undefined,
    beforeStep(_step, { context, signal }) {
      if (
        context.lineage.type !== 'delegation' ||
        (mode !== 'cancelled' && mode !== 'deadline')
      )
        return
      const abort = () => cancelled.resolve()
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      entered.resolve()
      return release.promise.finally(() =>
        signal.removeEventListener('abort', abort),
      )
    },
  })
  const fixture = loopFixture(
    path,
    {
      async prepare(request) {
        if (mode === 'failed' && request.context.lineage.type === 'delegation')
          throw new Error('测试子模型不可用')
        return model.prepare(request)
      },
    },
    true,
    undefined,
    hostEpoch,
    'static',
    undefined,
    undefined,
    undefined,
    (base) => async (request, signal) => {
      const setup = await base(request, signal)
      return {
        ...setup,
        toolLimits: {
          ...setup.toolLimits,
          maxArgumentsBytes: 2048,
          maxResultBytes: mode === 'bounded' ? 900 : 4096,
          maxModelContentBytes: 2048,
        },
      }
    },
  )
  const { options } = fixture
  const service =
    browser &&
    createBrowserService({
      hostEpoch,
      scopes: fixture.scopes,
      now: options.core.clock.now,
      scheduleDeadline: options.core.scheduleDeadline,
      backend: browser.backend,
    })
  const tab = service?.grant({
    principal: browser?.otherProfile
      ? { profileId: 'other-profile', subjectId: fixture.own.subjectId }
      : fixture.own,
    target: 'authorized-tab',
    expiresAt: Date.now() + 300_000,
  })
  const tools = options.tools
  if (!tools) throw new Error('缺少真实 ToolExecutor')
  const presets = createPresetRegistry(hostEpoch)
  presets.publish(fixture.own.profileId, {
    revision: 1,
    defaultRootAgentId: 'orchestrator',
    agents: [rootPreset, browserPreset],
  })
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
  const readCurrent = createReadCurrentToolPolicy({
    hostEpoch,
    scopes: fixture.scopes,
    now: Date.now,
    async readOwnerPolicy(_live, { binding, intent }) {
      if (
        mode === 'denied' ||
        intent.descriptor.reference.toolName !== DELEGATE_AGENT
      )
        return null
      return {
        binding,
        policyRevision: intent.context.authorization.policyRevision,
        active: true,
        expiresAt: null,
        limits: { readOnly: false, effects: ['write'], capabilities: [] },
        resourceGrants:
          browser?.denyTabResource && tab
            ? [
                {
                  resourceScopeId: binding.resourceScopeId,
                  resource: tab.reference,
                  active: false,
                  expiresAt: null,
                },
              ]
            : [],
        approval:
          mode === 'approval'
            ? {
                reason: '确认前台委派',
                argumentsSummary: '委派页面任务',
                resourceScopeSummary: 'Browser 子执行',
                expiresAt: intent.deadlineAt,
              }
            : null,
      }
    },
  })
  const recovery =
    browser?.previousHost &&
    createBootStartupRecovery({
      clock: { now: Date.now },
      maxTargets: 3,
      maxRecoveryFacts: 32,
      async resolveScope() {
        return scope(hostEpoch, 'write')
      },
      async verifyRecovery({ admission }) {
        assert.equal(admission.hostEpoch, browser.previousHost)
        return { ok: true, value: null }
      },
    })
  const host = await createHostLifecycle({
    composition,
    bootstrap: {
      ...options,
      presets,
      ...(service && tab
        ? { browser: { service, selectTab: () => tab.reference } }
        : {}),
      delegateAgent: {
        budget: {
          maxSteps: browser ? 2 : 1,
          maxModelAttempts: browser ? 2 : 1,
          maxToolCalls: mode === 'budget' ? 6 : browser ? 1 : 0,
        },
        timeoutMs: mode === 'deadline' ? 1000 : 6000,
      },
      tools: { ...tools, readCurrent },
      storage: {
        ...options.storage,
        ...(browser?.previousHost
          ? {
              verifyPreviousHost: async (previous) =>
                previous.hostEpoch === browser.previousHost,
            }
          : {}),
      },
      core: {
        ...options.core,
        modelCatalog: fixtureModelCatalog(hostEpoch, fixture.own),
        ...(recovery ? { checkStartup: recovery.checkStartup } : {}),
        async authorizeDispatch(check) {
          if (check.context.lineage.type === 'delegation')
            await browser?.beforeChildDispatch?.(check.context.signal)
          return options.core.authorizeDispatch(check)
        },
        async resolveAdmissionPlan(request, signal) {
          const plan = await options.core.resolveAdmissionPlan(request, signal)
          return plan.ok
            ? {
                ok: true,
                value: {
                  ...plan.value,
                  authorization: {
                    ...plan.value.authorization,
                    readOnly: false,
                  },
                },
              }
            : plan
        },
      },
    },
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
        clientRequestId: 'delegate-1',
        input: [{ type: 'text', text: '委派测试' }],
        budget: {
          maxSteps: browser ? 5 : 3,
          maxModelAttempts: browser ? 5 : 3,
          maxToolCalls: browser ? 4 : 2,
          timeoutMs: 8000,
        },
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
