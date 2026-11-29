import type { ExecutionBudgetLimits } from '@browseros/harness-core-api/execution-context'
import type { PersistedTurnAdmission } from '@browseros/harness-core-api/ports/persistence'
import type { LeasedDatabase } from '../connection-lease'

export const modelBudgetFields = [
  'maxModelAttempts',
  'maxInputTokens',
  'maxOutputTokens',
] as const
export const sharedBudgetFields = [
  ...modelBudgetFields,
  'maxSteps',
  'maxToolCalls',
] as const
type Field = (typeof sharedBudgetFields)[number]
type Limits = Pick<ExecutionBudgetLimits, Field>
type Usage = {
  thread_id: string | null
  turn_id: string | null
} & Record<Field, bigint | null>

function debit(balance: number | null, used: bigint | null): number | null {
  if (balance === null || balance < 0) return balance
  return used === null || used < 0n || used > BigInt(balance)
    ? -1
    : balance - Number(used)
}

/** 账户计全部实际消耗，活跃子任务只占未用份额。子任务余额另按自身消耗计算。 */
export function delegationBudgetBalance<K extends Field>(
  db: LeasedDatabase,
  allocation: PersistedTurnAdmission['context'],
  rootLimits: Limits,
  fields: readonly K[],
): Pick<Limits, K> {
  const { budget, execution, principal, lineage } = allocation
  const args = [principal.profileId, budget.accountId] as const
  const root = { ...rootLimits }
  const local = { ...budget.limits }
  const isChild = lineage.type === 'delegation'
  const needed = fields.filter(
    (key) => root[key] !== null || local[key] !== null,
  )
  if (!needed.length) return local
  const held = new Map<string, { turn_id: string; balance: Limits }>()
  for (const row of db
    .query<
      {
        thread_id: string
        turn_id: string
        limits: string
      },
      [string, string]
    >(`
    SELECT d.child_thread_id AS thread_id, d.child_turn_id AS turn_id,
           json_extract(a.admission_json, '$.context.budget.limits') AS limits
    FROM harness_delegations d
    JOIN harness_admissions a ON a.profile_id = d.profile_id
      AND a.thread_id = d.child_thread_id AND a.client_request_id = d.child_request_id
    JOIN harness_turns t ON t.profile_id = d.profile_id
      AND t.thread_id = d.child_thread_id AND t.turn_id = d.child_turn_id
    WHERE a.profile_id = ? AND json_extract(a.admission_json, '$.context.budget.accountId') = ?
      AND t.status IN ('created', 'running', 'waiting_approval', 'waiting_remote', 'cancelling')
  `)
    .all(...args)) {
    if (
      row.thread_id !== execution.threadId ||
      row.turn_id !== execution.turnId
    )
      held.set(row.thread_id, {
        turn_id: row.turn_id,
        balance: JSON.parse(row.limits),
      })
  }

  function consume(row: Usage) {
    const reservation =
      row.thread_id === null ? undefined : held.get(row.thread_id)
    for (const key of needed) {
      root[key] = debit(root[key], row[key])
      if (
        isChild &&
        row.thread_id === execution.threadId &&
        row.turn_id === execution.turnId
      )
        local[key] = debit(local[key], row[key])
      if (reservation && row.turn_id === reservation.turn_id)
        reservation.balance[key] = debit(reservation.balance[key], row[key])
    }
  }

  if (needed.some((key) => key !== 'maxToolCalls')) {
    // 重试按同一持久步骤计一次。未知 token 用量沿用原请求预留。
    const query = db.prepare<Usage, [string, string]>(`
      SELECT m.thread_id, m.turn_id, 1 AS maxModelAttempts, 0 AS maxToolCalls,
        COALESCE(json_extract(m.settlement_json, '$.result.usage.inputTokens'),
                 m.input_upper_bound_tokens) AS maxInputTokens,
        COALESCE(json_extract(m.settlement_json, '$.result.usage.outputTokens'),
                 json_extract(m.request_json, '$.configuration.settings.maxOutputTokens')) AS maxOutputTokens,
        CASE WHEN m.attempt = 1 AND json_extract(m.request_json, '$.call.purpose.type') = 'step'
          THEN 1 ELSE 0 END AS maxSteps
      FROM harness_admissions a
      JOIN harness_turns u USING (profile_id, thread_id, client_request_id)
      JOIN harness_model_attempts m USING (profile_id, thread_id, turn_id)
      WHERE a.profile_id = ? AND json_extract(a.admission_json, '$.context.budget.accountId') = ?
    `)
    try {
      for (const row of query.iterate(...args)) consume(row)
    } finally {
      query.finalize()
    }
  }
  if (needed.includes('maxToolCalls' as K)) {
    for (const row of db
      .query<Usage, [string, string]>(`
      SELECT thread_id, turn_id, count(*) AS maxToolCalls,
        0 AS maxModelAttempts, 0 AS maxInputTokens, 0 AS maxOutputTokens, 0 AS maxSteps
      FROM harness_tool_invocations WHERE profile_id = ? AND dispatch_claimed = 1
        AND json_extract(snapshot_json, '$.intent.context.budget.accountId') = ?
      GROUP BY thread_id, turn_id
    `)
      .all(...args))
      consume(row)
  }
  for (const { balance } of held.values()) {
    for (const key of needed) {
      const remaining = balance[key]
      root[key] = debit(
        root[key],
        remaining === null ? null : BigInt(Math.max(0, remaining)),
      )
    }
  }
  if (!isChild) return root
  for (const key of needed) {
    const total = root[key]
    if (total !== null) local[key] = Math.min(local[key] ?? total, total)
  }
  return local
}

/** 子额度以上级原接纳为账户上限，跨授权读取也不返回上级的输入。 */
export function delegationRootLimits(
  db: LeasedDatabase,
  context: PersistedTurnAdmission['context'],
): ExecutionBudgetLimits {
  const { lineage, principal, budget } = context
  if (lineage.type === 'root') return budget.limits
  const row = db
    .query<{ limits: string }, string[]>(`
    SELECT json_extract(a.admission_json, '$.context.budget.limits') AS limits
    FROM harness_turns u JOIN harness_admissions a USING (profile_id, thread_id, client_request_id)
    WHERE u.profile_id = ? AND u.thread_id = ? AND u.turn_id = ?
      AND json_extract(a.admission_json, '$.context.budget.accountId') = ?
  `)
    .get(
      principal.profileId,
      lineage.parentThreadId,
      lineage.parentTurnId,
      budget.accountId,
    )
  if (!row) throw new Error('SQLite 子预算缺少原父账户')
  return JSON.parse(row.limits)
}
