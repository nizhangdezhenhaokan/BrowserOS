import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PresetDefinition } from '@browseros/harness-preset/schema'
import type { SandboxRequirement } from '@browseros/harness-sandbox/api'
import { createSandboxService } from '@browseros/harness-sandbox/service'
import { startWindowsJobStdio } from '@browseros/harness-subprocess/backends/windows-job-stdio'
import { createSubprocessService } from '@browseros/harness-subprocess/service'
import { scope } from './core-sqlite-harness'
import type { loopFixture } from './native-loop'
import { ACP_FIXTURE_ARGUMENT } from './stdio-acp-agent'

export const fixtureAcpPreset = {
  presetId: 'stdio-acp',
  revision: 'preset-acp-1',
  acp: { agentId: 'stdio-agent', revision: 'acp-1' },
  agent: {
    agentDefinitionId: 'stdio-acp',
    revision: '1',
    driver: 'acp',
    creation: 'root',
    instructions: ['ACP 实际协议验收入口。'],
    tools: [],
    budget: { timeoutMs: 15_000 },
    delegationTargets: [],
  },
} satisfies PresetDefinition

// Job 场景会额外启动一个真实 Bun/exe 进程，单独为验收预留冷启动预算。
const jobFixtureTimeoutMs = 40_000
export const fixtureJobAcpPreset = {
  ...fixtureAcpPreset,
  agent: {
    ...fixtureAcpPreset.agent,
    budget: { timeoutMs: jobFixtureTimeoutMs },
  },
} satisfies PresetDefinition

/** 源码与编译 Host 使用同一个真实子进程协议夹具。 */
export function attachFixtureAcp(
  fixture: ReturnType<typeof loopFixture>,
  tracePath: string,
  {
    compiled = false,
    windowsJob = false,
    mode = 'complete',
    isolation = 'trusted-local',
  }: {
    readonly compiled?: boolean
    readonly windowsJob?: boolean
    readonly mode?: string
    readonly isolation?: SandboxRequirement
  } = {},
  options = fixture.options,
) {
  const { own, scopes } = fixture
  const { core, hostEpoch } = options
  const sandbox = createSandboxService({ hostEpoch, scopes })
  const subprocess = createSubprocessService({
    hostEpoch,
    sandbox,
    maxActive: 2,
    now: core.clock.now,
    scheduleDeadline: core.scheduleDeadline,
    ...(windowsJob && { startStdio: startWindowsJobStdio }),
  })
  const commandId = 'fixture-acp-command'
  const entry = compiled
    ? []
    : [fileURLToPath(new URL('./stdio-acp-agent.ts', import.meta.url))]
  const grant = subprocess.grant({
    ...(mode === 'ordinary-grant' ? {} : { mode: 'stdio' as const }),
    commandId,
    principal: own,
    authorization: scope(hostEpoch, 'write').authorization,
    timeoutMs: windowsJob ? jobFixtureTimeoutMs : 15_000,
    command: {
      executable: process.execPath,
      args: [...entry, ACP_FIXTURE_ARGUMENT, tracePath],
      cwd: dirname(tracePath),
      env: {
        HARNESS_FIXTURE_ACP_MODE: mode,
        ...(windowsJob && { HARNESS_FIXTURE_ACP_JOB_ROLE: 'root' }),
        ...(windowsJob && entry[0] && { HARNESS_FIXTURE_ACP_ENTRY: entry[0] }),
        ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }),
      },
      maxOutputBytes: 1024,
    },
  })
  return {
    grant,
    options: {
      ...options,
      sandbox,
      subprocess,
      acp: {
        resolveCommand(reference: typeof fixtureAcpPreset.acp) {
          return reference.agentId === fixtureAcpPreset.acp.agentId &&
            reference.revision === fixtureAcpPreset.acp.revision
            ? { commandId, isolation }
            : undefined
        },
      },
      core: {
        ...core,
        async resolveAdmissionPlan(
          ...args: Parameters<typeof core.resolveAdmissionPlan>
        ) {
          const plan = await core.resolveAdmissionPlan(...args)
          if (!plan.ok || args[0].thread.thread.driver !== 'acp') return plan
          return {
            ok: true as const,
            value: {
              ...plan.value,
              authorization: { ...plan.value.authorization, readOnly: false },
            },
          }
        },
      },
    },
  }
}
