import { isDeepStrictEqual } from 'node:util'
import type {
  LocalDelegationReader,
  PersistedLocalDelegation,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import { DelegationReferenceSchema } from '@browseros/harness-protocol/app/item'
import { DelegationSettledEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'
import { readSqliteAdmission } from './admission-repository'
import {
  delegationBudgetBalance,
  sharedBudgetFields,
} from './delegation-budget'
import { findItem } from './item-repository'
import { readSqliteThreadSnapshot } from './thread-repository'
import { readSqliteToolInvocation } from './tool-invocation-repository'
import { readSqliteTurn } from './turn-repository'

type Edge = PersistedLocalDelegation
type Row = {
  delegation_id: string
  parent_thread_id: string
  parent_turn_id: string
  parent_item_id: string
  parent_invocation_id: string
  child_thread_id: string
  child_turn_id: string
  child_request_id: string
  parent_seq: bigint
  record_json: string
}

function capture(record: Edge): Edge {
  JsonValueSchema.parse(record)
  const reference = DelegationReferenceSchema.parse(record.reference)
  function execution(value: Edge['parent']) {
    return {
      threadId: sqliteIdentity(value.threadId),
      turnId: sqliteIdentity(value.turnId),
      agentInstanceId: sqliteIdentity(value.agentInstanceId),
    }
  }
  const parent = execution(record.parent)
  const child = execution(record.child)
  if (
    child.threadId !== reference.childThreadId ||
    child.turnId !== reference.childTurnId ||
    child.agentInstanceId === parent.agentInstanceId ||
    !Number.isSafeInteger(record.parentSeq) ||
    record.parentSeq < 1
  )
    throw new Error('SQLite 委派定位无效')
  return {
    parent,
    parentItemId: sqliteIdentity(record.parentItemId),
    parentInvocationId: sqliteIdentity(record.parentInvocationId),
    authorizationRevision: sqliteIdentity(record.authorizationRevision),
    reference,
    child,
    childRequestId: sqliteIdentity(record.childRequestId),
    parentSeq: record.parentSeq,
  }
}

function decode(scope: SqliteAccessScope, row: Row): Edge {
  const edge = capture(JSON.parse(row.record_json))
  scope.whereThread(edge.parent.threadId)
  scope.whereThread(edge.child.threadId)
  if (
    edge.reference.delegationId !== row.delegation_id ||
    edge.parent.threadId !== row.parent_thread_id ||
    edge.parent.turnId !== row.parent_turn_id ||
    edge.parentItemId !== row.parent_item_id ||
    edge.parentInvocationId !== row.parent_invocation_id ||
    edge.child.threadId !== row.child_thread_id ||
    edge.child.turnId !== row.child_turn_id ||
    edge.childRequestId !== row.child_request_id ||
    BigInt(edge.parentSeq) !== row.parent_seq
  )
    throw new Error('SQLite 委派的私有记录与索引不一致')
  return edge
}

/** 父调用为唯一查询键，返回前核对原子 Thread 的当前存储访问权。 */
export function readSqliteLocalDelegation(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  parentThreadId: string,
  invocationId: string,
) {
  scope.whereThread(parentThreadId)
  const row = db
    .query<Row, string[]>(`
    SELECT * FROM harness_delegations
    WHERE profile_id = ? AND parent_thread_id = ? AND parent_invocation_id = ?
  `)
    .get(
      scope.scope.principal.profileId,
      parentThreadId,
      sqliteIdentity(invocationId),
    )
  return row === null ? null : decode(scope, row)
}

export function createSqliteDelegationReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): LocalDelegationReader {
  return {
    settlement: (edge) =>
      context.run(() => readSqliteDelegationSettlement(db, scope, edge)),
    find: (threadId, invocationId) =>
      context.run(() =>
        readSqliteLocalDelegation(db, scope, threadId, invocationId),
      ),
    parentOf: (threadId, turnId) =>
      context.run(() => {
        scope.whereThread(threadId)
        const row = db
          .query<Row, string[]>(`
        SELECT * FROM harness_delegations WHERE profile_id = ? AND child_thread_id = ? AND child_turn_id = ?
      `)
          .get(
            scope.scope.principal.profileId,
            threadId,
            sqliteIdentity(turnId),
          )
        return row === null ? null : decode(scope, row)
      }),
    children: (threadId, turnId, activeOnly) =>
      context.run(() => {
        scope.whereThread(threadId)
        return db
          .query<Row, string[]>(`
        SELECT d.* FROM harness_delegations d
        WHERE d.profile_id = ? AND d.parent_thread_id = ? AND d.parent_turn_id = ?
        ${
          activeOnly
            ? `AND EXISTS (SELECT 1 FROM harness_threads t
          WHERE t.profile_id = d.profile_id AND t.thread_id = d.child_thread_id
            AND t.active_turn_id = d.child_turn_id)`
            : ''
        }
        ORDER BY d.parent_seq
      `)
          .all(
            scope.scope.principal.profileId,
            threadId,
            sqliteIdentity(turnId),
          )
          .map((row) => decode(scope, row))
      }),
  }
}

/** 在同一 SQLite 快照中按原父调用找终态，重复事实直接拒绝。 */
export function readSqliteDelegationSettlement(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  edge: Edge,
) {
  const { parent, child, reference, parentInvocationId, parentItemId } = edge
  scope.whereThread(parent.threadId)
  scope.whereThread(child.threadId)
  const { profileId } = scope.scope.principal
  const rows = db
    .query<{ event_json: string }, [string, string, number, string]>(`
    SELECT event_json FROM harness_events
    WHERE profile_id = ? AND thread_id = ? AND seq > ?
      AND json_extract(event_json, '$.type') = 'delegation/settled'
      AND json_extract(event_json, '$.payload.invocationId') = ?
    LIMIT 2
  `)
    .all(profileId, parent.threadId, edge.parentSeq, parentInvocationId)
  if (rows.length > 1) throw new Error('SQLite 委派结算重复')
  const row = rows[0]
  if (!row) return null
  const event = DelegationSettledEventSchema.parse(JSON.parse(row.event_json))
  if (
    event.profileId !== profileId ||
    event.threadId !== parent.threadId ||
    event.turnId !== parent.turnId ||
    event.itemId !== parentItemId ||
    event.payload.invocationId !== parentInvocationId ||
    !isDeepStrictEqual(event.payload.delegation, reference)
  )
    throw new Error('SQLite 委派结算与原接纳不一致')
  return event
}

/** 在 SQLite 写锁内核对同一父活跃槽、授权占用、串行限制和预算。 */
export function createSqliteDelegationRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  recordInsert: (edge: Edge) => void,
): NonNullable<PersistenceTransaction['insertLocalDelegation']> {
  return (input) =>
    context.run(() => {
      const edge = capture(input)
      const { parent, child } = edge
      const { principal, hostEpoch } = scope.scope
      const { profileId, subjectId } = principal
      scope.assertThreadWrite(profileId, parent.threadId)
      scope.assertThreadWrite(profileId, child.threadId)
      const parentThread = readSqliteThreadSnapshot(db, scope, parent.threadId)
      const parentTurn = readSqliteTurn(
        db,
        scope,
        parent.threadId,
        parent.turnId,
      )
      if (
        parentThread?.activeTurnId !== parent.turnId ||
        parentThread.thread.archived ||
        parentTurn?.status !== 'running'
      )
        return false
      const original = readSqliteAdmission(
        db,
        scope,
        parent.threadId,
        parentTurn.clientRequestId,
      )
      const invocation = readSqliteToolInvocation(
        db,
        scope,
        edge.parentInvocationId,
      )
      const card = findItem(db, scope, parent.threadId, edge.parentItemId)
      if (
        original?.context.lineage.type !== 'root' ||
        original.context.hostEpoch !== hostEpoch ||
        original.context.principal.subjectId !== subjectId ||
        !isDeepStrictEqual(original.context.execution, parent) ||
        !invocation ||
        invocation.origin.source !== 'model' ||
        invocation.origin.itemId !== edge.parentItemId ||
        !isDeepStrictEqual(invocation.origin.turn, parent) ||
        (invocation.status !== 'authorized' &&
          invocation.status !== 'dispatched') ||
        card?.turnId !== parent.turnId ||
        card.payload.type !== 'tool_call' ||
        card.payload.invocationId !== invocation.invocationId ||
        card.payload.status !== invocation.status ||
        card.payload.argumentsDigest !== invocation.intent.argumentsDigest
      )
        return false
      const claim = db
        .query<{ revision: string | null }, [string]>(`
        SELECT claimed_revision AS revision FROM harness_tool_invocations
        WHERE invocation_id = ? AND dispatch_claimed = 1
      `)
        .get(edge.parentInvocationId)
      if (claim?.revision !== edge.authorizationRevision) return false

      const admission = readSqliteAdmission(
        db,
        scope,
        child.threadId,
        edge.childRequestId,
      )
      const allocation = admission?.context
      if (
        allocation?.lineage.type !== 'delegation' ||
        !isDeepStrictEqual(allocation.execution, child) ||
        allocation.principal.subjectId !== subjectId ||
        allocation.hostEpoch !== hostEpoch ||
        allocation.budget.accountId !== original.context.budget.accountId ||
        (original.context.authorization.readOnly &&
          !allocation.authorization.readOnly) ||
        allocation.deadlineAt === null ||
        allocation.deadlineAt > invocation.intent.deadlineAt ||
        (original.context.deadlineAt !== null &&
          allocation.deadlineAt > original.context.deadlineAt)
      )
        throw new Error('SQLite 子接纳与原授权或账户不一致')

      if (
        db
          .query(`
        SELECT 1 FROM harness_delegations d JOIN harness_threads t
        ON t.profile_id = d.profile_id AND t.thread_id = d.child_thread_id AND t.active_turn_id = d.child_turn_id
        WHERE d.profile_id = ? AND d.parent_thread_id = ? AND d.parent_turn_id = ? LIMIT 1
      `)
          .get(profileId, parent.threadId, parent.turnId)
      )
        return false
      const balance = delegationBudgetBalance(
        db,
        original.context,
        original.context.budget.limits,
        sharedBudgetFields,
      )
      if (
        sharedBudgetFields.some((key) => {
          const remaining = balance[key]
          const reserved = allocation.budget.limits[key]
          return (
            remaining !== null && (reserved === null || reserved > remaining)
          )
        })
      )
        return false

      recordInsert(edge)
      db.query(`
        INSERT INTO harness_delegations (profile_id, delegation_id,
          parent_thread_id, parent_turn_id, parent_item_id, parent_invocation_id,
          child_thread_id, child_turn_id, child_request_id, parent_seq, record_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        profileId,
        edge.reference.delegationId,
        parent.threadId,
        parent.turnId,
        edge.parentItemId,
        edge.parentInvocationId,
        child.threadId,
        child.turnId,
        edge.childRequestId,
        edge.parentSeq,
        JSON.stringify(edge),
      )
      return true
    })
}
