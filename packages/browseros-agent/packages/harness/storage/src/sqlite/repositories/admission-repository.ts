import type {
  DriverConfigurationSnapshot,
  TurnConfigurationSnapshot,
} from '@browseros/harness-core-api/configuration'
import { parseNativeDriverData } from '@browseros/harness-core-api/configuration-data'
import type { ExecutionBudget } from '@browseros/harness-core-api/execution-context'
import { isExpertCancelAdmission } from '@browseros/harness-core-api/ports/expert-task'
import type {
  PersistedTurnAdmission,
  PersistenceReadView,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import { parseTurnConfigurationFields } from '@browseros/harness-core-api/preset-data'
import { AgentExecutionResultSchema } from '@browseros/harness-protocol/app/agent-execution'
import { DriverDescriptorSchema } from '@browseros/harness-protocol/app/capabilities'
import {
  ThreadOriginSchema,
  ThreadSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  TurnBudgetLimitsSchema,
  TurnStartParamsSchema,
  TurnStartResultSchema,
} from '@browseros/harness-protocol/app/turn'
import { HARNESS_LIFECYCLE_EVENT_TYPES } from '@browseros/harness-protocol/events/lifecycle'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { createSqliteEventStore } from '../event-store'
import type {
  SqliteTransactionContext,
  SqliteWriteTransactionContext,
} from '../transaction-context'
import { directoryFilter, rootAdmissionProof } from './thread-repository'

type AppendedEvents = ReturnType<
  typeof createSqliteEventStore
>['appendedEvents']

/** 已由协议检查为纯 JSON；继续严格核对私有元数据允许保存的字段。 */
function fields<Key extends string>(
  input: JsonValue,
  expected: readonly Key[],
): Record<Key, JsonValue> {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== expected.length ||
    expected.some((key) => !Object.hasOwn(input, key))
  )
    throw new Error('SQLite 接纳记录字段不符合持久契约')
  return input as Record<Key, JsonValue>
}

function reference(input: JsonValue | undefined): string {
  if (typeof input !== 'string' || input.length === 0)
    throw new Error('SQLite 接纳记录引用必须为非空字符串')
  return input
}

/** 只保存当前公共接纳支持的固定驱动引用及协议能力。 */
function captureDriver(input: JsonValue): DriverConfigurationSnapshot {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new Error('SQLite 接纳缺少驱动配置')
  const { kind, capabilities } = DriverDescriptorSchema.parse({
    kind: input.kind,
    capabilities: input.capabilities,
  })
  if (kind === 'native-loop') {
    const { model, skills, mcp, experts, browserRead } =
      parseNativeDriverData(input)
    const { providerId, providerRevision, modelId } = fields(model, [
      'providerId',
      'providerRevision',
      'modelId',
    ])
    return {
      kind,
      capabilities,
      ...(skills ? { skills } : {}),
      ...(mcp ? { mcp } : {}),
      ...(experts ? { experts } : {}),
      ...(browserRead ? { browserRead } : {}),
      model: {
        providerId: reference(providerId),
        providerRevision: reference(providerRevision),
        modelId: reference(modelId),
      },
    }
  }
  if (kind === 'tool-task') {
    fields(input, ['kind', 'capabilities'])
    return { kind, capabilities }
  }
  const { acp } = fields(input, ['kind', 'capabilities', 'acp'])
  const { agentId, revision } = fields(acp, ['agentId', 'revision'])
  return {
    kind,
    capabilities,
    acp: { agentId: reference(agentId), revision: reference(revision) },
  }
}

function captureConfiguration(input: JsonValue): TurnConfigurationSnapshot {
  const { revision, profileId, agent, driver, preset } =
    parseTurnConfigurationFields(input)
  const agentRef = fields(agent, ['agentDefinitionId', 'revision'])
  return {
    revision: reference(revision),
    profileId: reference(profileId),
    ...(preset ? { preset } : {}),
    agent: {
      agentDefinitionId: reference(agentRef.agentDefinitionId),
      revision: reference(agentRef.revision),
    },
    driver: captureDriver(driver),
  }
}

const limitFields = TurnBudgetLimitsSchema.out.keyof().options

/** 有效预算要求显式的 null，具体数值仍由公共预算 Schema 约束。 */
function captureBudget(input: JsonValue): ExecutionBudget {
  const { accountId, limits } = fields(input, ['accountId', 'limits'])
  const raw = fields(limits, limitFields)
  const checked = TurnBudgetLimitsSchema.parse(
    Object.fromEntries(
      Object.entries(raw).filter(([, value]) => value !== null),
    ),
  )
  return {
    accountId: reference(accountId),
    limits: Object.fromEntries(
      limitFields.map((key) => [key, checked[key] ?? null]),
    ) as ExecutionBudget['limits'],
  }
}

/** 历史授权只保存关联；运行时资源、句柄和权限凭据不属于这些字段。 */
function captureContext(input: JsonValue): PersistedTurnAdmission['context'] {
  const value = fields(input, [
    'hostEpoch',
    'principal',
    'execution',
    'lineage',
    'authorization',
    'budget',
    'deadlineAt',
  ])
  const principal = fields(value.principal, ['profileId', 'subjectId'])
  const execution = fields(value.execution, [
    'threadId',
    'turnId',
    'agentInstanceId',
  ])
  const authorization = fields(value.authorization, [
    'scopeId',
    'policyRevision',
    'readOnly',
  ])
  // 委派来源沿用协议字段，额外保存实际父执行和工具身份。
  const lineageData = value.lineage
  const { parentTurnId, parentItemId, parentInvocationId, ...origin } =
    lineageData &&
    typeof lineageData === 'object' &&
    !Array.isArray(lineageData)
      ? lineageData
      : {}
  const parsed = ThreadOriginSchema.parse(origin)
  const lineage =
    parsed.type === 'delegation'
      ? {
          ...parsed,
          parentTurnId: reference(parentTurnId),
          parentItemId: reference(parentItemId),
          parentInvocationId: reference(parentInvocationId),
        }
      : parsed
  if (parsed.type === 'root') fields(lineageData, ['type'])
  const { deadlineAt } = value
  if (
    deadlineAt !== null &&
    (typeof deadlineAt !== 'number' ||
      !Number.isSafeInteger(deadlineAt) ||
      deadlineAt < 0)
  )
    throw new Error('SQLite 接纳期限必须为非负安全整数或 null')
  if (typeof authorization.readOnly !== 'boolean')
    throw new Error('SQLite 接纳授权必须声明只读约束')
  return {
    hostEpoch: reference(value.hostEpoch),
    principal: {
      profileId: reference(principal.profileId),
      subjectId: reference(principal.subjectId),
    },
    execution: {
      threadId: reference(execution.threadId),
      turnId: reference(execution.turnId),
      agentInstanceId: reference(execution.agentInstanceId),
    },
    lineage,
    authorization: {
      scopeId: reference(authorization.scopeId),
      policyRevision: reference(authorization.policyRevision),
      readOnly: authorization.readOnly,
    },
    budget: captureBudget(value.budget),
    deadlineAt,
  }
}

/** 读写复用相同的记录校验，保留原请求的输入顺序和预算字段。 */
function captureAdmission(input: unknown): PersistedTurnAdmission {
  const data = JsonValueSchema.parse(input)
  const hasToolTask =
    data !== null &&
    typeof data === 'object' &&
    Object.hasOwn(data, 'toolTaskFingerprint')
  const hasBrowser =
    data !== null &&
    typeof data === 'object' &&
    Object.hasOwn(data, 'browserGrantFingerprint')
  const value = fields(data, [
    'request',
    'receipt',
    'configuration',
    'context',
    ...(hasToolTask ? ['toolTaskFingerprint' as const] : []),
    ...(hasBrowser ? ['browserGrantFingerprint' as const] : []),
  ])
  const request = TurnStartParamsSchema.parse(value.request)
  const receipt = TurnStartResultSchema.parse(value.receipt)
  const configuration = captureConfiguration(value.configuration)
  const context = captureContext(value.context)
  const toolTaskFingerprint = hasToolTask
    ? reference(value.toolTaskFingerprint)
    : undefined
  const browserGrantFingerprint = hasBrowser
    ? reference(value.browserGrantFingerprint)
    : undefined
  if (
    (configuration.driver.kind === 'tool-task') !== hasToolTask ||
    (toolTaskFingerprint !== undefined &&
      (!/^[a-f0-9]{64}$/.test(toolTaskFingerprint) ||
        context.lineage.type !== 'root' ||
        (!context.authorization.readOnly &&
          !isExpertCancelAdmission(
            configuration.agent.agentDefinitionId,
            context.authorization.scopeId,
            request,
          ))))
  )
    throw new Error('SQLite 工具任务接纳来源或请求摘要无效')
  if (
    browserGrantFingerprint !== undefined &&
    (configuration.driver.kind !== 'native-loop' ||
      configuration.agent.agentDefinitionId !== 'orchestrator' ||
      context.lineage.type !== 'root' ||
      !/^[a-f0-9]{64}$/.test(browserGrantFingerprint))
  )
    throw new Error('SQLite Browser Tab 接纳来源或摘要无效')
  if (
    receipt.threadId !== request.threadId ||
    receipt.acceptedSeq < 2 ||
    context.execution.threadId !== request.threadId ||
    context.execution.turnId !== receipt.turnId ||
    configuration.profileId !== context.principal.profileId
  )
    throw new Error('SQLite 接纳请求、凭据、配置归属和执行身份不一致')
  for (const key of limitFields) {
    const requested = request.budget?.[key]
    const effective = context.budget.limits[key]
    if (
      requested !== undefined &&
      (effective === null || effective > requested)
    )
      throw new Error('SQLite 接纳有效预算超出请求上限')
  }
  return {
    request,
    receipt,
    configuration,
    context,
    ...(toolTaskFingerprint === undefined ? {} : { toolTaskFingerprint }),
    ...(browserGrantFingerprint === undefined
      ? {}
      : { browserGrantFingerprint }),
  }
}

/** 只从此次追加的已校验事实核对接纳位置、原文和时限。 */
export function requireSqliteAdmissionInputFact(
  admission: PersistedTurnAdmission,
  appendedEvents: ReturnType<AppendedEvents>,
) {
  const { request, receipt, configuration, context } = admission
  const facts = appendedEvents.filter(
    (fact) =>
      fact.profileId === context.principal.profileId &&
      fact.threadId === request.threadId &&
      'turnId' in fact &&
      fact.turnId === receipt.turnId,
  )
  const created = facts.find((fact) => fact.seq === receipt.acceptedSeq)
  if (
    created?.type !== HARNESS_LIFECYCLE_EVENT_TYPES.TURN_CREATED ||
    created.payload.turn.clientRequestId !== request.clientRequestId ||
    created.payload.turn.driver !== configuration.driver.kind
  )
    throw new Error('SQLite 接纳缺少本事务对应的 Turn 创建事实')
  const { createdAt } = created.payload.turn
  const { deadlineAt } = context
  const { timeoutMs } = context.budget.limits
  if (
    (deadlineAt !== null && deadlineAt <= createdAt) ||
    (timeoutMs !== null &&
      (deadlineAt === null || deadlineAt - createdAt > timeoutMs))
  )
    throw new Error('SQLite 接纳期限与接纳时间或有效预算不一致')

  const content = JSON.stringify(request.input)
  const input = facts.find(
    (fact) =>
      fact.type === HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_CREATED &&
      fact.seq > receipt.acceptedSeq &&
      fact.payload.item.payload.type === 'user_message' &&
      JSON.stringify(fact.payload.item.payload.content) === content,
  )
  if (input?.type !== HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_CREATED)
    throw new Error('SQLite 接纳缺少本事务对应的用户输入事实')
  return input
}

/** 点查和提交检查共用原始凭据、归属和索引校验。 */
export function readSqliteAdmission(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  clientRequestId: string,
): PersistedTurnAdmission | null {
  const filter = scope.whereThread(threadId, 'a')
  const requestId = sqliteIdentity(clientRequestId)
  const row = db
    .query<
      {
        admission_json: string
        turn_id: string | null
        accepted_seq: bigint | null
      },
      string[]
    >(
      `SELECT a.admission_json, u.turn_id, u.accepted_seq
             FROM harness_admissions AS a
             LEFT JOIN harness_turns AS u ON u.profile_id = a.profile_id
               AND u.thread_id = a.thread_id AND u.client_request_id = a.client_request_id
             WHERE ${filter.sql} AND a.client_request_id COLLATE BINARY = ?`,
    )
    .get(...filter.bindings, requestId)
  if (row === null) return null
  const admission = captureAdmission(JSON.parse(row.admission_json))
  if (
    admission.context.principal.profileId !== scope.scope.principal.profileId ||
    admission.request.threadId !== threadId ||
    admission.request.clientRequestId !== requestId ||
    sqliteIdentity(admission.receipt.turnId) !== row.turn_id ||
    BigInt(admission.receipt.acceptedSeq) !== row.accepted_seq
  )
    throw new Error('SQLite 接纳记录与索引列或原 Turn 不一致')
  return admission
}

/** 只为精确根执行授予读取原接纳配置，普通状态、历史与 Profile 读取都没有此投影。 */
function executionProjection(db: LeasedDatabase, scope: SqliteAccessScope) {
  const target = scope.threadAccess
  if (target.type !== 'root-turn' || target.acceptedSeq === undefined)
    return null
  const filter = directoryFilter(scope)
  const row = db
    .query<
      { admission_json: string; through_seq: bigint },
      (string | bigint)[]
    >(`
    SELECT a.admission_json,t.through_seq FROM harness_threads AS t
    JOIN harness_turns AS r ON r.profile_id=t.profile_id AND r.thread_id=t.thread_id
    JOIN harness_admissions AS a ON a.profile_id=r.profile_id AND a.thread_id=r.thread_id AND a.client_request_id=r.client_request_id
    WHERE ${filter.sql} AND r.turn_id=? AND r.accepted_seq=? ${rootAdmissionProof}
 `)
    .get(
      ...filter.bindings,
      target.turnId,
      BigInt(target.acceptedSeq),
      scope.scope.principal.subjectId,
    )
  if (!row) return null
  const { configuration, receipt, context } = captureAdmission(
    JSON.parse(row.admission_json),
  )
  if (
    configuration.profileId !== scope.scope.principal.profileId ||
    context.lineage.type !== 'root' ||
    context.principal.subjectId !== scope.scope.principal.subjectId
  )
    return null
  const { driver, agent, preset } = configuration
  const result = AgentExecutionResultSchema.safeParse({
    threadId: receipt.threadId,
    turnId: receipt.turnId,
    acceptedSeq: receipt.acceptedSeq,
    throughSeq: Number(row.through_seq),
    execution: {
      agentDefinitionId: agent.agentDefinitionId,
      agentRevision: agent.revision,
      preset: preset ?? null,
      driver: driver.kind,
      capabilities: driver.capabilities,
      acpRevision: driver.kind === 'acp' ? driver.acp.revision : null,
    },
  })
  return result.success ? result.data : null
}

/** 当前授权决定读取范围，历史主体与 Host 保留原值。 */
export function createSqliteAdmissionReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): PersistenceReadView['admissions'] {
  return Object.freeze<PersistenceReadView['admissions']>({
    execution: () => context.run(() => executionProjection(db, scope)),
    ownsTranscript: (threadId, agentDefinitionId) =>
      context.run(() => {
        const filter = scope.whereThread(threadId, 't')
        // 新建空会话没有上下文。其余会话必须有原 Turn，且每轮都能关联本主体的同类根接纳。
        return (
          db
            .query<
              { thread_id: string },
              string[]
            >(`SELECT t.thread_id FROM harness_threads AS t
        WHERE ${filter.sql} AND t.origin_kind='root'
          AND json_extract(t.thread_json,'$.agentDefinitionId')=?
          AND (t.through_seq=1 OR EXISTS (SELECT 1 FROM harness_turns AS r
            WHERE r.profile_id=t.profile_id AND r.thread_id=t.thread_id))
          AND NOT EXISTS (
            SELECT 1 FROM harness_turns AS r
            LEFT JOIN harness_admissions AS a ON a.profile_id=r.profile_id AND a.thread_id=r.thread_id
              AND a.client_request_id=r.client_request_id
            WHERE r.profile_id=t.profile_id AND r.thread_id=t.thread_id
              AND (json_extract(a.admission_json,'$.configuration.agent.agentDefinitionId')=?
                ${rootAdmissionProof}) IS NOT TRUE
          )`)
            .get(
              ...filter.bindings,
              agentDefinitionId,
              agentDefinitionId,
              scope.scope.principal.subjectId,
            ) !== null
        )
      }),
    find: (threadId, clientRequestId) =>
      context.run(() =>
        readSqliteAdmission(db, scope, threadId, clientRequestId),
      ),
  })
}

/** 在 Core 的统一事务内首次插入接纳记录，由复合主键保护原凭据。 */
export function createSqliteAdmissionRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteWriteTransactionContext,
  appendedEvents: AppendedEvents,
): PersistenceTransaction['admissions'] {
  return Object.freeze<PersistenceTransaction['admissions']>({
    ...createSqliteAdmissionReader(db, scope, context),
    insert: (input) =>
      context.run(() => {
        const admission = captureAdmission(input)
        const {
          request,
          receipt,
          configuration,
          context: execution,
        } = admission
        scope.assertThreadWrite(execution.principal.profileId, request.threadId)
        if (
          execution.hostEpoch !== scope.scope.hostEpoch ||
          execution.principal.subjectId !== scope.scope.principal.subjectId
        )
          throw new Error('SQLite 接纳主体或 Host 与本次写范围不一致')

        const threadFilter = scope.whereThread(request.threadId)
        const row = db
          .query<{ thread_json: string }, string[]>(
            `SELECT thread_json FROM harness_threads WHERE ${threadFilter.sql}`,
          )
          .get(...threadFilter.bindings)
        if (row === null) throw new Error('SQLite 接纳缺少所属 Thread')
        const thread = ThreadSchema.parse(JSON.parse(row.thread_json))
        if (
          thread.profileId !== execution.principal.profileId ||
          thread.threadId !== request.threadId ||
          thread.origin.type !== execution.lineage.type ||
          (thread.origin.type === 'delegation' &&
            (execution.lineage.type !== 'delegation' ||
              thread.origin.parentThreadId !==
                execution.lineage.parentThreadId ||
              thread.origin.delegationId !== execution.lineage.delegationId)) ||
          thread.driver !== configuration.driver.kind ||
          thread.agentDefinitionId !== configuration.agent.agentDefinitionId
        )
          throw new Error('SQLite 接纳配置、来源或身份与所属 Thread 不一致')
        const inputFact = requireSqliteAdmissionInputFact(
          admission,
          appendedEvents(),
        )

        // 沿用 Codex 的 INSERT ... SELECT，将前置行限定为本范围的 Turn 和用户输入。
        const filter = scope.whereThread(request.threadId, 'u')
        context.recordWrite(request.threadId)
        const { changes } = db
          .query(
            `INSERT INTO harness_admissions (profile_id, thread_id, client_request_id, admission_json)
             SELECT u.profile_id, u.thread_id, u.client_request_id, ?
             FROM harness_turns AS u
             JOIN harness_items AS i ON i.profile_id = u.profile_id
               AND i.thread_id = u.thread_id AND i.turn_id = u.turn_id
             WHERE ${filter.sql} AND u.client_request_id COLLATE BINARY = ?
               AND u.turn_id COLLATE BINARY = ? AND u.accepted_seq = ? AND u.status = 'created'
               AND i.item_id COLLATE BINARY = ? AND i.created_seq = ?`,
          )
          .run(
            JSON.stringify(admission),
            ...filter.bindings,
            sqliteIdentity(request.clientRequestId),
            sqliteIdentity(receipt.turnId),
            receipt.acceptedSeq,
            inputFact.itemId,
            inputFact.seq,
          )
        if (changes !== 1)
          throw new Error(
            'SQLite 接纳缺少已保存的 created Turn 或用户输入 Item',
          )
      }),
  })
}
