import assert from 'node:assert/strict'
import type { BrowserTabBackend } from '@browseros/harness-browser/api'
import { createBrowserService } from '@browseros/harness-browser/service'
import { BROWSER_SNAPSHOT } from '@browseros/harness-browser/tools/snapshot'
import { createPresetRegistry } from '@browseros/harness-preset/registry'
import type { ApprovalDecision } from '@browseros/harness-protocol/app/approval'
import {
  isTerminalTurnStatus,
  type TurnStartParams,
} from '@browseros/harness-protocol/app/turn'
import type { CoreBootstrapOptions } from '../../../boot/src/core-bootstrap'
import { createReadCurrentToolPolicy } from '../../../boot/src/factories/read-current-tool-policy'
import type { HostControlPlaneServices } from '../../../boot/src/lifecycle/host-runtime'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import type { ScopeRegistry } from '../../../core/src/scopes/scope-registry'
import { DELEGATE_AGENT } from '../../../core/src/tools/delegate-agent'
import { caller, requireSuccess, scope } from './core-sqlite-harness'
import { loopFixture, modelFixture } from './native-loop'
import { browserPreset, fixtureModelCatalog, rootPreset } from './preset'

export type Mode =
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

export interface BrowserFixtureOptions {
  readonly backend?: BrowserTabBackend
  /** 已装配的产品 Host 提供原作用域，Browser 策略借用同一所有者。 */
  readonly scopes?: ScopeRegistry
  readonly otherProfile?: boolean
  readonly denyTabResource?: boolean
  readonly snapshotArguments?: string
  readonly beforeChildDispatch?: (signal: AbortSignal) => Promise<void>
  readonly previousHost?: string
}

/** 原有父子模型、审批和 SQLite 装配也用于编译 Native Host。 */
export function delegateFixture(
  path: string,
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
    browser?.scopes,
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
    browser?.backend &&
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
  const bootstrap: CoreBootstrapOptions = {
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
  }
  return {
    bootstrap,
    fixture,
    entered,
    cancelled,
    release,
    model,
    tab,
    turnInput: {
      clientRequestId: 'delegate-1',
      input: [{ type: 'text' as const, text: '委派测试' }],
      budget: {
        maxSteps: browser ? 5 : 3,
        maxModelAttempts: browser ? 5 : 3,
        maxToolCalls: browser ? 4 : 2,
        timeoutMs: 8000,
      },
    },
  }
}

/** 编译探针通过 Core 门面提交原审批，不从私有方法接纳任意 Turn。 */
export async function driveNativeBrowserDelegation(
  {
    facade,
    respondApproval,
  }: Pick<HostControlPlaneServices, 'facade' | 'respondApproval'>,
  {
    bootstrap,
    turnInput,
  }: {
    bootstrap: Pick<CoreBootstrapOptions, 'hostEpoch'>
    turnInput: Omit<TurnStartParams, 'threadId'>
  },
  signal: AbortSignal,
  who = caller(bootstrap.hostEpoch),
  decision: ApprovalDecision = 'approve_once',
) {
  assert(respondApproval)
  const {
    thread: { threadId },
  } = requireSuccess(await facade.createThread(who, {}))
  const { turnId } = requireSuccess(
    await facade.startTurn(who, { threadId, ...turnInput }),
  )
  return settleNativeBrowserDelegation(
    { facade, respondApproval },
    { threadId, turnId },
    who,
    signal,
    decision,
  )
}

/** 同一审批和终态观察可用于已从可信产品入口接纳的原 Turn。 */
export async function settleNativeBrowserDelegation(
  {
    facade,
    respondApproval,
  }: Pick<HostControlPlaneServices, 'facade' | 'respondApproval'>,
  target: { readonly threadId: string; readonly turnId: string },
  who: Parameters<HostControlPlaneServices['facade']['readTurn']>[0],
  signal: AbortSignal,
  decision: ApprovalDecision = 'approve_once',
) {
  assert(respondApproval)
  let approved = false
  while (!signal.aborted) {
    if (!approved) {
      const { events } = requireSuccess(
        await facade.readEvents(who, {
          threadId: target.threadId,
          afterSeq: 0,
        }),
      )
      const approval = events.find(
        (event) => event.type === 'approval/requested',
      )?.payload.approval
      if (approval) {
        requireSuccess(
          await respondApproval(who, {
            ...target,
            approvalId: approval.approvalId,
            invocationId: approval.invocationId,
            decision,
          }),
        )
        approved = true
      }
    }
    const { turn } = requireSuccess(await facade.readTurn(who, target))
    if (isTerminalTurnStatus(turn.status)) return target
    await Bun.sleep(10)
  }
  throw signal.reason
}
