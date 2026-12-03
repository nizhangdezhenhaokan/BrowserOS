import { isDeepStrictEqual } from 'node:util'
import type {
  QuestionBinding,
  QuestionClosure,
  QuestionReader,
  QuestionWriter,
} from '@browseros/harness-core-api/ports/interaction'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  ASK_USER_QUESTION,
  offeredQuestionOption,
  QuestionAnswerSchema,
  type QuestionSnapshot,
  QuestionSnapshotSchema,
  type QuestionTarget,
  QuestionTargetSchema,
  type QuestionTurnTarget,
  QuestionTurnTargetSchema,
} from '@browseros/harness-protocol/domain/question'
import { QuestionEventSchema } from '@browseros/harness-protocol/events/domain'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'
import {
  readSqliteClaimedRevision,
  readSqliteToolInvocation,
} from './tool-invocation-repository'
import { readSqliteTurn } from './turn-repository'

interface QuestionRow {
  profile_id: string
  thread_id: string
  turn_id: string
  question_id: string
  invocation_id: string
  host_epoch: string
  status: string
  revision: bigint
  binding_json: string
}

function decode(row: QuestionRow): QuestionBinding {
  const raw = JSON.parse(row.binding_json) as QuestionBinding
  const snapshot = QuestionSnapshotSchema.parse(raw.snapshot)
  const {
    profileId,
    threadId,
    turnId,
    questionId,
    invocationId,
    status,
    revision,
  } = snapshot
  if (
    profileId !== row.profile_id ||
    threadId !== row.thread_id ||
    turnId !== row.turn_id ||
    questionId !== row.question_id ||
    invocationId !== row.invocation_id ||
    raw.hostEpoch !== row.host_epoch ||
    status !== row.status ||
    BigInt(revision) !== row.revision
  )
    throw new Error('问答事实与原调用索引不一致')
  return {
    snapshot,
    hostEpoch: sqliteIdentity(raw.hostEpoch),
    agentInstanceId: sqliteIdentity(raw.agentInstanceId),
    claimRevision: sqliteIdentity(raw.claimRevision),
  }
}

function read(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  target: QuestionTarget,
) {
  const { threadId, turnId, questionId } = QuestionTargetSchema.parse(target)
  const filter = scope.whereThread(threadId)
  const row = db
    .query<QuestionRow, string[]>(`
    SELECT * FROM harness_questions WHERE ${filter.sql} AND subject_id = ? AND turn_id = ? AND question_id = ?
  `)
    .get(
      ...filter.bindings,
      scope.scope.principal.subjectId,
      turnId,
      questionId,
    )
  return row && decode(row)
}

function pending(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  target: QuestionTurnTarget,
) {
  const { threadId, turnId } = QuestionTurnTargetSchema.parse(target)
  const filter = scope.whereThread(threadId)
  const row = db
    .query<QuestionRow, string[]>(`
    SELECT * FROM harness_questions WHERE ${filter.sql} AND subject_id = ? AND turn_id = ? AND status = 'pending'
  `)
    .get(...filter.bindings, scope.scope.principal.subjectId, turnId)
  return row && decode(row)
}

export function createSqliteQuestionReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): QuestionReader {
  return {
    read: (target) => context.run(() => read(db, scope, target)),
    pending: (target) =>
      context.run(() => pending(db, scope, target)?.snapshot ?? null),
  }
}

export function createSqliteQuestionWriter(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  now: () => number,
  nextEventId: () => string,
): QuestionWriter {
  const { profileId, subjectId } = scope.scope.principal

  /** 从 SQLite 核对原工具占用和仍处于活动状态的根 Turn。 */
  function live(binding: QuestionBinding) {
    const { threadId, turnId, invocationId, itemId } = binding.snapshot
    const tool = readSqliteToolInvocation(db, scope, invocationId)
    if (!tool || (tool.status !== 'authorized' && tool.status !== 'dispatched'))
      return false
    const { origin, intent } = tool
    const turn = readSqliteTurn(db, scope, threadId, turnId)
    return (
      origin.source === 'model' &&
      origin.lineage.type === 'root' &&
      tool.tool.toolName === ASK_USER_QUESTION &&
      origin.turn.threadId === threadId &&
      origin.turn.turnId === turnId &&
      origin.turn.agentInstanceId === binding.agentInstanceId &&
      origin.itemId === itemId &&
      intent.context.hostEpoch === binding.hostEpoch &&
      binding.hostEpoch === scope.scope.hostEpoch &&
      readSqliteClaimedRevision(db, scope, invocationId) ===
        binding.claimRevision &&
      binding.snapshot.expiresAt <= intent.deadlineAt &&
      isDeepStrictEqual(intent.arguments, binding.snapshot.prompt) &&
      turn?.driver === 'native-loop' &&
      turn.status === 'running'
    )
  }

  function append(snapshot: QuestionSnapshot) {
    const event = QuestionEventSchema.parse({
      schemaVersion: 1,
      aggregateType: 'question',
      aggregateId: snapshot.questionId,
      profileId,
      seq: snapshot.revision,
      eventId: sqliteIdentity(nextEventId()),
      occurredAt: new Date(snapshot.updatedAt).toISOString(),
      snapshot,
    })
    db.query(`
      INSERT INTO harness_question_events (profile_id, question_id, seq, event_id, event_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      profileId,
      snapshot.questionId,
      event.seq,
      event.eventId,
      JSON.stringify(event),
    )
  }

  function settle(
    binding: QuestionBinding,
    status: Exclude<QuestionSnapshot['status'], 'pending'>,
    at: number,
    answer: QuestionSnapshot['answer'] = null,
  ) {
    const { threadId, turnId, questionId, revision } = binding.snapshot
    const snapshot = {
      ...binding.snapshot,
      status,
      revision: revision + 1,
      updatedAt: at,
      answer,
    }
    const result = db
      .query(`
      UPDATE harness_questions SET status = ?, revision = ?, binding_json = ?
      WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND turn_id = ?
        AND question_id = ? AND status = 'pending' AND revision = ?
    `)
      .run(
        status,
        snapshot.revision,
        JSON.stringify({ ...binding, snapshot }),
        profileId,
        subjectId,
        threadId,
        turnId,
        questionId,
        revision,
      )
    if (result.changes !== 1) throw new Error('待答问题比较更新未命中')
    append(snapshot)
    return snapshot
  }

  return {
    open: (input) =>
      context.run(() => {
        const snapshot = QuestionSnapshotSchema.parse(input.snapshot)
        const { threadId, turnId, invocationId, questionId } = snapshot
        scope.assertThreadWrite(snapshot.profileId, threadId)
        const binding = { ...input, snapshot }
        if (
          snapshot.status !== 'pending' ||
          now() >= snapshot.expiresAt ||
          !live(binding)
        )
          return false
        const inserted = db
          .query(`
        INSERT INTO harness_questions (profile_id, subject_id, thread_id, turn_id, question_id,
          invocation_id, host_epoch, status, revision, binding_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?) ON CONFLICT DO NOTHING
      `)
          .run(
            profileId,
            subjectId,
            threadId,
            turnId,
            questionId,
            invocationId,
            input.hostEpoch,
            JSON.stringify(binding),
          )
        if (!inserted.changes) return false
        append(snapshot)
        return true
      }),
    answer: (input) =>
      context.run(() => {
        const {
          threadId,
          turnId,
          questionId,
          expectedRevision,
          requestId,
          optionId,
        } = QuestionAnswerSchema.parse(input)
        scope.assertThreadWrite(profileId, threadId)
        const record = read(db, scope, { threadId, turnId, questionId })
        if (!record) return null
        const { snapshot } = record
        if (snapshot.answer?.requestId === requestId)
          return snapshot.answer.optionId === optionId &&
            expectedRevision + 1 === snapshot.revision
            ? snapshot
            : 'conflict'
        if (
          snapshot.status !== 'pending' ||
          snapshot.revision !== expectedRevision
        )
          return null
        if (!offeredQuestionOption(snapshot.prompt, optionId)) return 'invalid'
        const at = Math.max(now(), snapshot.createdAt)
        if (at >= snapshot.expiresAt || !live(record)) return null
        return settle(record, 'answered', at, {
          threadId,
          turnId,
          questionId,
          requestId,
          optionId,
          revision: expectedRevision + 1,
          answeredAt: at,
        })
      }),
    close: (target, reason: QuestionClosure) =>
      context.run(() => {
        scope.assertThreadWrite(profileId, target.threadId)
        const record = read(db, scope, target)
        if (
          record?.snapshot.status === 'pending' &&
          record.hostEpoch === scope.scope.hostEpoch
        ) {
          const at = Math.max(now(), record.snapshot.createdAt)
          if (reason === 'expired' && at < record.snapshot.expiresAt) return
          settle(record, reason, at)
        }
      }),
    closeForTurn: (target, reason) =>
      context.run(() => {
        scope.assertThreadWrite(profileId, target.threadId)
        const record = pending(db, scope, target)
        if (!record) return
        const turn = readSqliteTurn(db, scope, target.threadId, target.turnId)
        if (!turn || !isTerminalTurnStatus(turn.status))
          throw new Error('原 Turn 必须结算后才能关闭遗留问题')
        settle(record, reason, Math.max(now(), record.snapshot.createdAt))
      }),
  }
}
