/** 两套集成测试共用真实 Core/Storage 接线；授权、模型配置与驱动由用例控制。 */
import { Database } from 'bun:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type {
  SqliteStorage,
  SqliteStorageOptions,
} from '@browseros/harness-storage/api'
import type { AdmissionPlan } from '../../../core/src/access/admission-resolver'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import {
  createHarnessCore,
  type HarnessCore,
  type HarnessCoreDependencies,
  type HarnessCoreStartupContext,
} from '../../../core/src/create-harness-core'
import {
  CORE_PROJECTOR_VERSION,
  projectEvent,
} from '../../../core/src/events/project-event'
import { projectItemEvent } from '../../../core/src/events/projectors/item-projector'

const principal = {
  profileId: 'integration-profile',
  subjectId: 'integration-subject',
}
const authorization = {
  scopeId: 'integration-scope',
  policyRevision: 'policy-1',
}
const capabilities = {
  interrupt: true,
  resume: false,
  steer: false,
  approvalBridge: false,
  contextInspection: 'full',
} as const

export function caller(
  hostEpoch: string,
): Extract<CallerContext, { type: 'internal' }> {
  return { type: 'internal', hostEpoch, principal }
}

export function scope<A extends PersistenceScope['access']>(
  hostEpoch: string,
  access: A,
) {
  return { hostEpoch, principal, authorization, access }
}

export function sqliteOptions(
  path: string,
  hostEpoch: string,
): SqliteStorageOptions {
  let nextEvent = 0
  return {
    path,
    hostEpoch,
    journalMode: 'wal',
    busyTimeoutMs: 0,
    resolveAccess: async (input, options) => {
      options?.signal?.throwIfAborted()
      if (
        input.hostEpoch !== hostEpoch ||
        input.principal.profileId !== principal.profileId ||
        input.principal.subjectId !== principal.subjectId ||
        input.authorization.scopeId !== authorization.scopeId ||
        input.authorization.policyRevision !== authorization.policyRevision
      )
        throw new Error('集成测试 SQLite 授权拒绝')
      return { type: 'profile' }
    },
    projector: {
      version: CORE_PROJECTOR_VERSION,
      projectEvent,
      projectItemEvent,
    },
    limits: { maxPendingOperations: 8, maxEventsPerWrite: 16, maxPageSize: 32 },
    now: () => new Date().toISOString(),
    nextEventId: () => `${hostEpoch}-event-${++nextEvent}`,
  }
}

/** 接纳夹具和编译验收的 Hook 使用同一 Agent 定义 ID。 */
export const fixtureAgentDefinitionId = 'agent-1'

/** 复用真实接纳契约，只提供单个 native-loop Driver 所需的固定配置。 */
const admissionPlan: AdmissionPlan = {
  configuration: {
    revision: 'config-1',
    profileId: principal.profileId,
    agent: {
      agentDefinitionId: fixtureAgentDefinitionId,
      revision: 'agent-v1',
    },
    driver: {
      kind: 'native-loop',
      capabilities,
      model: {
        providerId: 'provider-1',
        providerRevision: 'provider-v1',
        modelId: 'model-1',
      },
    },
  },
  authorization: { ...authorization, readOnly: true },
  budget: {
    accountId: 'account-1',
    limits: {
      maxSteps: null,
      maxModelAttempts: null,
      maxToolCalls: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      timeoutMs: null,
      maxConcurrency: null,
      maxArtifactBytes: null,
    },
  },
  resources: {
    scopeId: 'integration-resource-scope',
    workspace: null,
    references: [],
  },
  deadlineAt: null,
  parent: null,
}

type NativeDriver = Extract<
  HarnessCoreDependencies['drivers'][number],
  { kind: 'native-loop' }
>

export function nativeDriver(
  driver: Pick<NativeDriver, 'execute' | 'interrupt'>,
): NativeDriver {
  return { kind: 'native-loop', capabilities, ...driver }
}

export async function checkSqliteStartup(
  { hostEpoch, signal }: HarnessCoreStartupContext,
  persistence: HarnessPersistence,
) {
  const version = await persistence.read(
    scope(hostEpoch, 'read'),
    async (view) => view.projectorVersion,
    { signal },
  )
  if (version !== CORE_PROJECTOR_VERSION)
    throw new Error('集成测试投影版本不匹配')
}

/** 直接装配与 Boot 集成共用同一套可信测试端口。 */
export function coreOptions(
  hostEpoch: string,
): Omit<
  HarnessCoreDependencies,
  'hostEpoch' | 'persistence' | 'drivers' | 'checkStartup'
> {
  let nextThread = 0,
    nextTurn = 0,
    nextItem = 0,
    nextInstance = 0
  return {
    callerAccess: createCallerAccess(hostEpoch, async ({ caller }) =>
      caller.type === 'internal' &&
      caller.hostEpoch === hostEpoch &&
      caller.principal.profileId === principal.profileId &&
      caller.principal.subjectId === principal.subjectId
        ? { allowed: true, authorization }
        : { allowed: false },
    ),
    clock: { now: Date.now },
    ids: {
      nextThreadId: () => `${hostEpoch}-thread-${++nextThread}`,
      nextTurnId: () => `${hostEpoch}-turn-${++nextTurn}`,
      nextItemId: () => `${hostEpoch}-input-${++nextItem}`,
      nextAgentInstanceId: () => `${hostEpoch}-instance-${++nextInstance}`,
    },
    resolveBinding: async () => ({
      ok: true,
      value: {
        agentDefinitionId: admissionPlan.configuration.agent.agentDefinitionId,
        driver: { kind: 'native-loop', capabilities },
      },
    }),
    resolveAdmissionPlan: async ({ execution }) => ({
      ok: true,
      value: {
        ...admissionPlan,
        // 并发 Turn 各自持有原执行的资源作用域。
        resources: {
          ...admissionPlan.resources,
          scopeId: `integration-${execution.agentInstanceId}`,
        },
      },
    }),
    resolveOwnerScope: async () => scope(hostEpoch, 'write'),
    authorizeDispatch: async () => ({ ok: true, value: null }),
    verifySettlement: async () => ({ ok: true, value: null }),
    scheduleDeadline: (at, due) => {
      const timer = setTimeout(due, Math.max(0, at - Date.now()))
      return () => clearTimeout(timer)
    },
    limits: {
      maxControlTasks: 8,
      maxOwnedTurns: 4,
      maxAssistantItems: 4,
      maxAssistantTextLength: 100,
    },
    historyLimits: { defaultPageSize: 8, maxPageSize: 32 },
    maxFacadeCalls: 4,
    maxShutdownWaiters: 2,
  }
}

export function bootCore(
  hostEpoch: string,
  persistence: HarnessPersistence,
  driver: Pick<NativeDriver, 'execute' | 'interrupt'>,
  checkStartup: HarnessCoreDependencies['checkStartup'] = (context) =>
    checkSqliteStartup(context, persistence),
) {
  return createHarnessCore({
    ...coreOptions(hostEpoch),
    hostEpoch,
    persistence,
    drivers: [nativeDriver(driver)],
    checkStartup,
  })
}

/** 测试收尾确认 Core 已排空，再释放数据库所有权。 */
export async function shutdownCore(
  core: HarnessCore,
  owner: SqliteStorage['owner'],
) {
  try {
    const result = await core.owner.shutdown({
      signal: AbortSignal.timeout(5_000),
      deadlineAt: Date.now() + 5_000,
    })
    if (result.status !== 'stopped')
      throw new Error('集成测试 Core 未排空', { cause: result })
  } finally {
    await owner.close()
  }
}

/** 让验收者返回读回结果，同时始终清理独立数据库。 */
export async function withSqliteFile<T>(run: (path: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'harness-integration-'))
  try {
    return await run(join(dir, 'harness.sqlite'))
  } finally {
    await rm(dir, {
      force: true,
      recursive: true,
      maxRetries: 8,
      retryDelay: 50,
    })
  }
}

/** 在选中的 SQLite 事务实际提交后丢失一次确认，随后恢复原驱动方法。 */
export function loseSqliteCommitAcknowledgement(select: string) {
  const query = Database.prototype.query
  let lost = false
  Database.prototype.query = function (this: Database, sql: string) {
    const statement = query.call(this, sql)
    if (
      sql === 'COMMIT' &&
      !lost &&
      this.inTransaction &&
      query.call(this, select).get()
    ) {
      const original = statement.run
      statement.run = (...args) => {
        statement.run = original
        original.apply(statement, args)
        lost = true
        throw new Error('模拟 SQLite 已提交但确认丢失')
      }
    }
    return statement
  } as typeof query
  return {
    lost: () => lost,
    [Symbol.dispose]() {
      Database.prototype.query = query
    },
  }
}

export function requireSuccess<T>(result: RuntimeResult<T>): T {
  if (!result.ok)
    throw new Error(`Core 调用失败：${JSON.stringify(result.error)}`)
  return result.value
}
