/** 私有模型记录复用统一 SQLite 作用域与事务，从原记录读取内部历史。 */
import { isDeepStrictEqual } from 'node:util'
import type { ModelCallIdentity } from '@browseros/harness-core-api/ports/model'
import {
  modelCount,
  modelFields,
  parseModelCall,
  parseModelRequest,
  parseModelResult,
} from '@browseros/harness-core-api/ports/model-data'
import type {
  ModelAttemptSettlement,
  ModelAttemptTarget,
  PersistedModelAttempt,
  PersistedModelHistoryFacts,
  PersistedTurnAdmission,
  PersistenceReadView,
  PersistenceTransaction,
  RemainingModelBudget,
} from '@browseros/harness-core-api/ports/persistence'
import { ItemCreatedEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'
import { readSqliteAdmission } from './admission-repository'
import { readHistoryCoverage } from './history-coverage'
import { readSqliteThreadSnapshot } from './thread-repository'
import { readSqliteModelInvocations } from './tool-invocation-repository'

type Bindings = (string | number | bigint)[]

interface AttemptRow {
  readonly thread_id: string
  readonly turn_id: string
  readonly model_request_id: string
  readonly attempt: bigint
  readonly host_epoch: string
  readonly agent_instance_id: string
  readonly recorded_at: bigint
  readonly request_json: string
  readonly settlement_json: string | null
  readonly input_upper_bound_tokens: bigint | null
}

/** 结算保留原始观察及其状态，未知用量或未知结果保持 null。 */
function captureSettlement(raw: unknown): ModelAttemptSettlement {
  const data = modelFields(JsonValueSchema.parse(raw), [
    'settledAt',
    'status',
    'result',
  ])
  const settledAt = modelCount(data.settledAt)
  const result = data.result === null ? null : parseModelResult(data.result)
  const status = data.status
  if (
    status !== 'completed' &&
    status !== 'failed' &&
    status !== 'cancelled' &&
    status !== 'faulted'
  )
    throw new Error('SQLite 模型结算状态无效')
  if (
    (status === 'completed' || status === 'failed') &&
    result?.status !== status
  )
    throw new Error('SQLite 模型结算与观察结果不一致')
  return { settledAt, status, result }
}

function captureExecution(raw: unknown): ModelAttemptTarget['execution'] {
  const data = modelFields(JsonValueSchema.parse(raw), [
    'threadId',
    'turnId',
    'agentInstanceId',
  ])
  return {
    threadId: sqliteIdentity(data.threadId),
    turnId: sqliteIdentity(data.turnId),
    agentInstanceId: sqliteIdentity(data.agentInstanceId),
  }
}

function verifyCallIndex(
  call: ModelCallIdentity,
  row: Pick<AttemptRow, 'model_request_id' | 'attempt'>,
) {
  if (
    call.modelRequestId !== row.model_request_id ||
    BigInt(call.attempt) !== row.attempt
  )
    throw new Error('SQLite 模型请求与索引不一致')
}

function decodeSettlement(
  row: Pick<AttemptRow, 'settlement_json' | 'recorded_at'>,
) {
  if (row.settlement_json === null) return null
  const settlement = captureSettlement(JSON.parse(row.settlement_json))
  if (BigInt(settlement.settledAt) < row.recorded_at)
    throw new Error('SQLite 模型结算早于原请求')
  return settlement
}

function decodeAttempt(row: AttemptRow): PersistedModelAttempt {
  const request = parseModelRequest(
    JsonValueSchema.parse(JSON.parse(row.request_json)),
  )
  verifyCallIndex(request.call, row)
  return {
    hostEpoch: row.host_epoch,
    execution: {
      threadId: row.thread_id,
      turnId: row.turn_id,
      agentInstanceId: row.agent_instance_id,
    },
    recordedAt: modelCount(Number(row.recorded_at)),
    request,
    inputUpperBoundTokens:
      row.input_upper_bound_tokens === null
        ? null
        : modelCount(Number(row.input_upper_bound_tokens)),
    settlement: decodeSettlement(row),
  }
}

function attemptFilter(
  scope: SqliteAccessScope,
  execution: ModelAttemptTarget['execution'],
  modelRequestId: string,
) {
  const filter = scope.whereThread(execution.threadId, 'm')
  return {
    sql: `${filter.sql} AND m.subject_id COLLATE BINARY = ?
      AND m.turn_id COLLATE BINARY = ? AND m.model_request_id COLLATE BINARY = ?`,
    bindings: [
      ...filter.bindings,
      sqliteIdentity(scope.scope.principal.subjectId),
      execution.turnId,
      sqliteIdentity(modelRequestId),
    ],
  }
}

function readAttempt(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  target: ModelAttemptTarget,
) {
  const execution = captureExecution(target.execution)
  const call = parseModelCall(JsonValueSchema.parse(target.call))
  const filter = attemptFilter(scope, execution, call.modelRequestId)
  const row = db
    .query<AttemptRow, Bindings>(
      `SELECT m.* FROM harness_model_attempts AS m
       WHERE ${filter.sql} AND m.agent_instance_id COLLATE BINARY = ? AND m.attempt = ?`,
    )
    .get(...filter.bindings, execution.agentInstanceId, call.attempt)
  if (row === null) return null
  const attempt = decodeAttempt(row)
  const purpose = attempt.request.call.purpose
  if (
    purpose.type !== call.purpose.type ||
    (purpose.type === 'step' &&
      call.purpose.type === 'step' &&
      purpose.step !== call.purpose.step)
  )
    return null
  return attempt
}

/** 原用户输入事实与接纳记录成对，模型与工具历史分别来自私有完整数据。 */
function readInputs(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  limit: bigint,
  coveredInputs: string,
) {
  const filter = scope.whereThread(threadId, 'u')
  const subjectId = sqliteIdentity(scope.scope.principal.subjectId)
  return db
    .query<
      {
        turn_id: string
        client_request_id: string
        accepted_seq: bigint
        input_seq: bigint | null
        event_json: string | null
      },
      Bindings
    >(
      `SELECT u.turn_id, u.client_request_id, u.accepted_seq, e.seq AS input_seq, e.event_json
       FROM harness_turns AS u JOIN harness_admissions AS a
         USING (profile_id, thread_id, client_request_id)
       LEFT JOIN harness_events AS e ON e.profile_id = u.profile_id AND e.thread_id = u.thread_id
         AND e.seq = (
           SELECT MIN(i.created_seq) FROM harness_items AS i
           WHERE i.profile_id = u.profile_id AND i.thread_id = u.thread_id AND i.turn_id = u.turn_id
             AND i.created_seq > u.accepted_seq AND json_extract(i.item_json, '$.payload.type') = 'user_message'
         )
       WHERE ${filter.sql}
         AND json_extract(a.admission_json, '$.context.principal.subjectId') COLLATE BINARY = ?
         AND (e.seq IS NULL OR e.seq NOT IN (SELECT value FROM json_each(?)))
       ORDER BY u.accepted_seq LIMIT ?`,
    )
    .all(...filter.bindings, subjectId, coveredInputs, limit)
    .map((row) => {
      const admission = readSqliteAdmission(
        db,
        scope,
        threadId,
        row.client_request_id,
      )
      if (!admission || row.event_json === null)
        throw new Error('SQLite 模型历史缺少原接纳输入')
      const event = ItemCreatedEventSchema.parse(JSON.parse(row.event_json))
      const payload = event.payload.item.payload
      if (
        event.profileId !== scope.scope.principal.profileId ||
        event.threadId !== threadId ||
        event.turnId !== row.turn_id ||
        BigInt(event.seq) !== row.input_seq ||
        event.seq <= Number(row.accepted_seq) ||
        payload.type !== 'user_message' ||
        !isDeepStrictEqual(payload.content, admission.request.input)
      )
        throw new Error('SQLite 模型历史的用户事实与原接纳不一致')
      return { turnId: row.turn_id, seq: event.seq, content: payload.content }
    })
}

function readHistory(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  maxRecords: number,
  mode?: 'effective',
): PersistedModelHistoryFacts | null {
  let remaining = modelCount(maxRecords, 1)
  const filter = scope.whereThread(threadId, 'm')
  const thread = readSqliteThreadSnapshot(db, scope, threadId)
  if (thread === null) return null
  function use(count: number) {
    remaining -= count
    if (remaining < 0) throw new Error('SQLite 内部模型历史超过完整读取上限')
  }
  const coverage =
    mode &&
    readHistoryCoverage(
      db,
      scope,
      threadId,
      thread.activeTurnId,
      thread.throughSeq,
    )
  const coveredInputs = JSON.stringify(coverage?.inputs ?? [])
  const coveredModels = JSON.stringify(coverage?.models ?? [])
  use(coverage?.effective.checkpoints.length ?? 0)
  const inputs = readInputs(
    db,
    scope,
    threadId,
    BigInt(remaining) + 1n,
    coveredInputs,
  )
  use(inputs.length)
  // 组装只读取普通步骤，辅助摘要仍可凭原调用关联点查。
  const attempts = db
    .query<
      Pick<
        AttemptRow,
        | 'turn_id'
        | 'model_request_id'
        | 'attempt'
        | 'recorded_at'
        | 'settlement_json'
      > & { call_json: string },
      Bindings
    >(
      `SELECT m.turn_id, m.model_request_id, m.attempt, m.recorded_at, m.settlement_json,
         json_extract(m.request_json, '$.call') AS call_json
       FROM harness_model_attempts AS m
       WHERE ${filter.sql} AND m.subject_id COLLATE BINARY = ?
         AND json_extract(m.request_json, '$.call.purpose.type') IS NOT 'compaction'
         AND json_array(m.turn_id, m.model_request_id, m.attempt) NOT IN (SELECT value FROM json_each(?))
       ORDER BY m.turn_id, m.model_request_id, m.attempt LIMIT ?`,
    )
    .all(
      ...filter.bindings,
      sqliteIdentity(scope.scope.principal.subjectId),
      coveredModels,
      BigInt(remaining) + 1n,
    )
    .map((row) => {
      const call = parseModelCall(
        JsonValueSchema.parse(JSON.parse(row.call_json)),
      )
      verifyCallIndex(call, row)
      return { turnId: row.turn_id, call, settlement: decodeSettlement(row) }
    })
  use(attempts.length)
  const tools = readSqliteModelInvocations(
    db,
    scope,
    threadId,
    BigInt(remaining) + 1n,
    coveredModels,
  )
  use(tools.length)
  return {
    ...(coverage && { effective: coverage.effective }),
    throughSeq: thread.throughSeq,
    activeTurnId: thread.activeTurnId,
    inputs,
    attempts,
    tools,
  }
}

export function createSqliteModelAttemptReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): PersistenceReadView['modelAttempts'] {
  return Object.freeze<PersistenceReadView['modelAttempts']>({
    read: (target) => context.run(() => readAttempt(db, scope, target)),
    history: (threadId, maxRecords, mode) =>
      context.run(() => readHistory(db, scope, threadId, maxRecords, mode)),
    remainingBudget: (target) =>
      context.run(() => {
        const admission = requireActiveAdmission(
          db,
          scope,
          captureExecution(target),
        )
        if (admission?.configuration.driver.kind !== 'native-loop') return null
        const remaining = modelBudgetBalance(db, admission)
        // 对预读呈现零余额。写入时仍能区分超额或旧用量未知。
        return {
          maxModelAttempts: usableBalance(remaining.maxModelAttempts),
          maxInputTokens: usableBalance(remaining.maxInputTokens),
          maxOutputTokens: usableBalance(remaining.maxOutputTokens),
        }
      }),
  })
}

/** 从当前授权的活跃槽位查找原接纳配置。 */
function requireActiveAdmission(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  execution: ModelAttemptTarget['execution'],
) {
  const { principal, hostEpoch, authorization } = scope.scope
  const { threadId, turnId } = execution
  const filter = scope.whereThread(threadId, 'u')
  const turn = db
    .query<{ client_request_id: string }, string[]>(
      `SELECT u.client_request_id FROM harness_turns AS u
       JOIN harness_threads AS t USING (profile_id, thread_id)
       WHERE ${filter.sql} AND u.turn_id COLLATE BINARY = ?
         AND t.active_turn_id = u.turn_id AND u.status = 'running'`,
    )
    .get(...filter.bindings, turnId)
  if (turn === null) return null
  const admission = readSqliteAdmission(
    db,
    scope,
    threadId,
    turn.client_request_id,
  )
  if (
    !admission ||
    admission.context.hostEpoch !== hostEpoch ||
    admission.context.principal.subjectId !== principal.subjectId ||
    admission.context.authorization.scopeId !== authorization.scopeId ||
    admission.context.authorization.policyRevision !==
      authorization.policyRevision ||
    !isDeepStrictEqual(admission.context.execution, execution)
  )
    return null
  return admission
}

function usableBalance(balance: number | null): number | null {
  return balance === null ? null : Math.max(0, balance)
}

/** 负余额表示超额，或有限额度下存在无法计量的原尝试。 */
function debitModelBudget(
  balance: number | null,
  used: bigint | null,
): number | null {
  if (balance === null || balance < 0) return balance
  if (typeof used !== 'bigint' || used < 0n || used > BigInt(balance)) return -1
  return balance - Number(used)
}

/** 预读与写事务复核共用逐笔扣减，避免求和溢出。 */
function modelBudgetBalance(
  db: LeasedDatabase,
  admission: PersistedTurnAdmission,
): RemainingModelBudget {
  const { principal, budget } = admission.context
  let { maxModelAttempts, maxInputTokens, maxOutputTokens } = budget.limits
  if (
    maxModelAttempts === null &&
    maxInputTokens === null &&
    maxOutputTokens === null
  )
    return { maxModelAttempts, maxInputTokens, maxOutputTokens }

  // 旧尝试从原 Turn 接纳记录关联账户，已知用量逐项替换预留。
  const statement = db.prepare<
    { input_tokens: bigint | null; output_tokens: bigint | null },
    [string, string]
  >(
    `SELECT
         COALESCE(json_extract(m.settlement_json, '$.result.usage.inputTokens'),
                  m.input_upper_bound_tokens) AS input_tokens,
         COALESCE(json_extract(m.settlement_json, '$.result.usage.outputTokens'),
                  json_extract(m.request_json, '$.configuration.settings.maxOutputTokens')) AS output_tokens
       FROM harness_admissions AS a
       JOIN harness_turns AS u USING (profile_id, thread_id, client_request_id)
       JOIN harness_model_attempts AS m USING (profile_id, thread_id, turn_id)
       WHERE a.profile_id = ? AND json_extract(a.admission_json, '$.context.budget.accountId') = ?`,
  )
  try {
    const rows = statement.iterate(
      principal.profileId,
      sqliteIdentity(budget.accountId),
    )
    for (const { input_tokens, output_tokens } of rows) {
      maxModelAttempts = debitModelBudget(maxModelAttempts, 1n)
      maxInputTokens = debitModelBudget(maxInputTokens, input_tokens)
      maxOutputTokens = debitModelBudget(maxOutputTokens, output_tokens)
    }
    return { maxModelAttempts, maxInputTokens, maxOutputTokens }
  } finally {
    // 本次事务结束前释放局部查询。
    statement.finalize()
  }
}

function withinModelAttemptBudget(
  db: LeasedDatabase,
  admission: PersistedTurnAdmission,
  inputUpperBoundTokens: number | null,
  outputReservation: number,
): boolean {
  const { maxModelAttempts, maxInputTokens, maxOutputTokens } =
    modelBudgetBalance(db, admission)
  return (
    (maxModelAttempts === null || maxModelAttempts > 0) &&
    (maxInputTokens === null ||
      (inputUpperBoundTokens !== null &&
        inputUpperBoundTokens <= maxInputTokens)) &&
    (maxOutputTokens === null || outputReservation <= maxOutputTokens)
  )
}

/** 重试只接续同一逻辑请求的可重试结算，沿用原用途、配置和输入。 */
function followsPreviousAttempt(
  previous: PersistedModelAttempt | null,
  execution: ModelAttemptTarget['execution'],
  hostEpoch: PersistedModelAttempt['hostEpoch'],
  request: PersistedModelAttempt['request'],
): boolean {
  const { call } = request
  if (previous === null) return call.attempt === 1
  const { settlement } = previous
  if (
    settlement === null ||
    (settlement.status === 'completed' &&
      settlement.result?.status === 'completed' &&
      (settlement.result.finishReason === 'stop' ||
        settlement.result.finishReason === 'tool-calls'))
  )
    return false
  return (
    call.attempt === previous.request.call.attempt + 1 &&
    previous.hostEpoch === hostEpoch &&
    isDeepStrictEqual(execution, previous.execution) &&
    isDeepStrictEqual(call.purpose, previous.request.call.purpose) &&
    isDeepStrictEqual(request.configuration, previous.request.configuration) &&
    isDeepStrictEqual(request.input, previous.request.input)
  )
}

export function createSqliteModelAttemptRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): PersistenceTransaction['modelAttempts'] {
  const { principal, hostEpoch } = scope.scope
  return Object.freeze<PersistenceTransaction['modelAttempts']>({
    ...createSqliteModelAttemptReader(db, scope, context),
    admit: (input, budget) =>
      context.run(() => {
        const data = modelFields(JsonValueSchema.parse(input), [
          'execution',
          'request',
          'recordedAt',
        ])
        const execution = captureExecution(data.execution)
        // 用实际落盘的 JSON 做核对，重试比较不受输入对象原型影响。
        const requestJson = JSON.stringify(data.request)
        const request = parseModelRequest(JSON.parse(requestJson))
        const recordedAt = modelCount(data.recordedAt)
        const reservedInput = budget?.inputUpperBoundTokens ?? null
        const upperBound =
          reservedInput === null ? null : modelCount(reservedInput)
        const { call } = request
        scope.assertThreadWrite(principal.profileId, execution.threadId)
        const admission = requireActiveAdmission(db, scope, execution)
        if (!admission) return false
        const driver = admission.configuration.driver
        if (
          driver.kind !== 'native-loop' ||
          (budget !== undefined &&
            !isDeepStrictEqual(
              admission.context.budget,
              budget.expectedBudget,
            )) ||
          (call.purpose.type === 'step' &&
            !isDeepStrictEqual(driver.model, request.configuration.model))
        )
          return false

        const filter = attemptFilter(scope, execution, call.modelRequestId)
        const previousRow = db
          .query<AttemptRow, Bindings>(
            `SELECT m.* FROM harness_model_attempts AS m WHERE ${filter.sql} ORDER BY m.attempt DESC LIMIT 1`,
          )
          .get(...filter.bindings)
        const previous = previousRow && decodeAttempt(previousRow)
        if (!followsPreviousAttempt(previous, execution, hostEpoch, request))
          return false

        // 同一普通 step 串行登记。已有可进入历史的结果时不能再次生成该 step。
        if (call.purpose.type === 'step') {
          const taken = db
            .query<{ taken: bigint }, Bindings>(
              `SELECT 1 AS taken FROM harness_model_attempts
           WHERE profile_id = ? AND thread_id = ? AND turn_id = ? AND subject_id = ?
             AND json_extract(request_json, '$.call.purpose.type') = 'step'
             AND json_extract(request_json, '$.call.purpose.step') = ?
             AND (settlement_json IS NULL OR (
               json_extract(settlement_json, '$.status') = 'completed'
               AND json_extract(settlement_json, '$.result.finishReason') IN ('stop', 'tool-calls')
             ))
           LIMIT 1`,
            )
            .get(
              principal.profileId,
              execution.threadId,
              execution.turnId,
              principal.subjectId,
              call.purpose.step,
            )
          if (taken !== null) return false
        }
        if (
          !withinModelAttemptBudget(
            db,
            admission,
            upperBound,
            request.configuration.settings.maxOutputTokens,
          )
        )
          return false

        // 预留和原请求共用一行与同一写事务。
        const inserted = db
          .query(
            `INSERT INTO harness_model_attempts
           (profile_id, thread_id, turn_id, model_request_id, attempt, subject_id,
            host_epoch, agent_instance_id, recorded_at, request_json, input_upper_bound_tokens)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (profile_id, thread_id, turn_id, model_request_id, attempt) DO NOTHING`,
          )
          .run(
            principal.profileId,
            execution.threadId,
            execution.turnId,
            sqliteIdentity(call.modelRequestId),
            call.attempt,
            sqliteIdentity(principal.subjectId),
            sqliteIdentity(hostEpoch),
            execution.agentInstanceId,
            recordedAt,
            requestJson,
            upperBound,
          )
        return inserted.changes === 1
      }),
    settle: (target, raw) =>
      context.run(() => {
        const settlement = captureSettlement(raw)
        const attempt = readAttempt(db, scope, target)
        if (
          attempt === null ||
          attempt.hostEpoch !== hostEpoch ||
          attempt.settlement !== null
        )
          return false
        const { threadId, turnId, agentInstanceId } = attempt.execution
        scope.assertThreadWrite(principal.profileId, threadId)
        if (settlement.settledAt < attempt.recordedAt)
          throw new Error('SQLite 模型结算早于原尝试记录')
        const { call } = attempt.request
        // 原 Host 可以在取消后保全观察。精确比较旧状态，禁止改写已有结算。
        const updated = db
          .query(
            `UPDATE harness_model_attempts SET settlement_json = ?
         WHERE profile_id = ? AND thread_id = ? AND turn_id = ? AND model_request_id = ? AND attempt = ?
           AND subject_id = ? AND host_epoch = ? AND agent_instance_id = ? AND settlement_json IS NULL`,
          )
          .run(
            JSON.stringify(settlement),
            principal.profileId,
            threadId,
            turnId,
            call.modelRequestId,
            call.attempt,
            sqliteIdentity(principal.subjectId),
            sqliteIdentity(hostEpoch),
            agentInstanceId,
          )
        return updated.changes === 1
      }),
  })
}
