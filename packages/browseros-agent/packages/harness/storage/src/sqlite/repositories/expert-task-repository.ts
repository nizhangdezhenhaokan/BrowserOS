import { isDeepStrictEqual } from 'node:util'
import {
  EXPERT_RESOURCE_NAMESPACE,
  EXPERT_TASK_CONTROL_AGENT,
  EXPERT_TASK_NAMESPACE,
  EXPERT_TASK_READ_AGENT,
  EXPERT_TASK_TOOL_NAME,
  type ExpertQueryTurn,
  isTerminalExpertTask,
  type RemoteTaskBinding,
  type RemoteTaskReader,
  type RemoteTaskRepository,
} from '@browseros/harness-core-api/ports/expert-task'
import type { SqliteAccessScope } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'
import {
  readSqliteClaimedRevision,
  readSqliteToolInvocation,
} from './tool-invocation-repository'

export function createSqliteExpertTaskReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): RemoteTaskReader {
  const reader: RemoteTaskReader = {
    find: (threadId, taskId) =>
      context.run(() => {
        scope.whereThread(threadId)
        const { profileId, subjectId } = scope.scope.principal
        const row = db
          .query<
            { binding_json: string; revision: string },
            [string, string, string, string]
          >(
            `SELECT binding_json, revision FROM harness_expert_tasks
           WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND task_id = ?`,
          )
          .get(profileId, subjectId, threadId, taskId)
        if (!row) return null
        const binding = JSON.parse(row.binding_json) as RemoteTaskBinding
        if (
          binding.profileId !== profileId ||
          binding.subjectId !== subjectId ||
          binding.threadId !== threadId ||
          binding.taskId !== taskId ||
          binding.revision !== row.revision
        )
          throw new Error('远端任务绑定与索引不一致')
        return binding
      }),
    async queryTurn(binding, completed, action) {
      const { threadId, taskId, profileId, readerThreadId } = binding
      if (
        !readerThreadId ||
        !isDeepStrictEqual(await reader.find(threadId, taskId), binding)
      )
        throw new Error('未绑定原专家任务')
      // 前驱按整条管理线程计算。前缀只定位候选，Boot 仍核验完整请求摘要和接纳。
      const kind =
        action === 'cancel'
          ? "AND client_request_id GLOB 'cancel:*'"
          : action === 'read'
            ? "AND client_request_id NOT GLOB 'cancel:*'"
            : ''
      return context.run(() => {
        scope.whereThread(readerThreadId)
        const row = db
          .query<
            Omit<ExpertQueryTurn, 'acceptedSeq' | 'expectedVersion'> & {
              acceptedSeq: bigint
              expectedVersion: bigint
            },
            [string, string]
          >(
            `SELECT turn_id AS turnId, client_request_id AS clientRequestId, accepted_seq AS acceptedSeq,
               COALESCE((SELECT previous.accepted_seq FROM harness_turns previous
                  WHERE previous.profile_id=t.profile_id AND previous.thread_id=t.thread_id
                    AND previous.accepted_seq<t.accepted_seq
                  ORDER BY previous.accepted_seq DESC LIMIT 1),0) AS expectedVersion
           FROM harness_turns t WHERE profile_id=? AND thread_id=? ${kind} ${completed ? "AND status='completed'" : ''}
           ORDER BY accepted_seq DESC LIMIT 1`,
          )
          .get(profileId, readerThreadId)
        return row
          ? {
              ...row,
              acceptedSeq: Number(row.acceptedSeq),
              expectedVersion: Number(row.expectedVersion),
            }
          : null
      })
    },
    async findByInvocation(threadId, turnId, invocationId) {
      const row = await context.run(() => {
        scope.whereThread(threadId)
        const { profileId, subjectId } = scope.scope.principal
        return db
          .query<{ task_id: string }, [string, string, string, string, string]>(
            `SELECT task_id FROM harness_expert_tasks WHERE profile_id=? AND subject_id=? AND thread_id=? AND turn_id=? AND invocation_id=?`,
          )
          .get(profileId, subjectId, threadId, turnId, invocationId)
      })
      if (!row) return null
      const binding = await reader.find(threadId, row.task_id)
      if (
        !binding ||
        binding.turnId !== turnId ||
        binding.invocationId !== invocationId
      )
        throw new Error('远端任务与原调用索引不一致')
      return binding
    },
  }
  return reader
}

export function createSqliteExpertTaskRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): RemoteTaskRepository {
  const reader = createSqliteExpertTaskReader(db, scope, context)
  function assertOwner(binding: RemoteTaskBinding) {
    scope.assertThreadWrite(binding.profileId, binding.threadId)
    if (binding.subjectId !== scope.scope.principal.subjectId)
      throw new Error('远端任务主体不匹配')
  }
  return {
    async linkReader(
      binding,
      readerThreadId,
      revision,
      agent = EXPERT_TASK_READ_AGENT,
    ) {
      const current = await reader.find(binding.threadId, binding.taskId)
      return context.run(() => {
        assertOwner(binding)
        scope.assertThreadWrite(binding.profileId, readerThreadId)
        if (
          !isDeepStrictEqual(current, binding) ||
          binding.readerThreadId !== undefined ||
          binding.observation?.type !== 'task' ||
          !readerThreadId ||
          (agent !== EXPERT_TASK_READ_AGENT &&
            agent !== EXPERT_TASK_CONTROL_AGENT) ||
          !revision ||
          binding.revision === revision
        )
          return false
        return (
          db
            .query(
              `UPDATE harness_expert_tasks SET revision = ?,binding_json = ?
           WHERE profile_id=? AND subject_id=? AND thread_id=? AND task_id=? AND revision=?
             AND EXISTS (SELECT 1 FROM harness_threads WHERE profile_id=? AND thread_id=?
               AND archived=0 AND origin_kind='root' AND active_turn_id IS NULL
               AND json_extract(thread_json,'$.agentDefinitionId')=?
               AND json_extract(thread_json,'$.driver')='tool-task')
             AND NOT EXISTS (SELECT 1 FROM harness_turns WHERE profile_id=? AND thread_id=?)`,
            )
            .run(
              revision,
              JSON.stringify({ ...binding, readerThreadId, revision }),
              binding.profileId,
              binding.subjectId,
              binding.threadId,
              binding.taskId,
              binding.revision,
              binding.profileId,
              readerThreadId,
              agent,
              binding.profileId,
              readerThreadId,
            ).changes === 1
        )
      })
    },
    reserve: (binding) =>
      context.run(() => {
        assertOwner(binding)
        if (
          binding.observation !== null ||
          binding.readerThreadId !== undefined
        )
          return false
        const snapshot = readSqliteToolInvocation(
          db,
          scope,
          binding.invocationId,
        )
        if (
          readSqliteClaimedRevision(db, scope, binding.invocationId) !==
            binding.claimRevision ||
          snapshot?.status !== 'authorized' ||
          snapshot.origin.source !== 'model' ||
          snapshot.tool.toolName !== EXPERT_TASK_TOOL_NAME.send ||
          snapshot.origin.turn.threadId !== binding.threadId ||
          snapshot.origin.turn.turnId !== binding.turnId ||
          snapshot.origin.turn.agentInstanceId !== binding.agentInstanceId ||
          snapshot.origin.itemId !== binding.itemId ||
          !snapshot.intent.resources.some(
            ({ namespace, resourceId }) =>
              namespace === EXPERT_RESOURCE_NAMESPACE &&
              resourceId ===
                `${binding.route.expertId}:${binding.route.expertRevision}`,
          ) ||
          !snapshot.intent.context.resources.references.some(
            ({ namespace, resourceId }) =>
              namespace === EXPERT_TASK_NAMESPACE &&
              resourceId === binding.managerResourceId,
          )
        )
          return false
        return (
          db
            .query(
              `INSERT INTO harness_expert_tasks
           (profile_id, subject_id, thread_id, turn_id, invocation_id, task_id, revision, binding_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
            )
            .run(
              binding.profileId,
              binding.subjectId,
              binding.threadId,
              binding.turnId,
              binding.invocationId,
              binding.taskId,
              binding.revision,
              JSON.stringify(binding),
            ).changes === 1
        )
      }),
    async observe(binding, observation, revision) {
      const current = await reader.find(binding.threadId, binding.taskId)
      return context.run(() => {
        assertOwner(binding)
        if (
          !isDeepStrictEqual(current, binding) ||
          binding.readerThreadId !== undefined ||
          revision === binding.revision
        )
          return false
        const previous = binding.observation
        if (previous?.type === 'message') return false
        if (
          previous?.type === 'task' &&
          (observation.type !== 'task' ||
            observation.remoteTaskId !== previous.remoteTaskId ||
            observation.contextId !== previous.contextId ||
            (isTerminalExpertTask(previous.state) &&
              observation.state !== previous.state))
        )
          return false
        return (
          db
            .query(
              `UPDATE harness_expert_tasks SET revision = ?, binding_json = ?
           WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND task_id = ? AND revision = ?`,
            )
            .run(
              revision,
              JSON.stringify({ ...binding, observation, revision }),
              binding.profileId,
              binding.subjectId,
              binding.threadId,
              binding.taskId,
              binding.revision,
            ).changes === 1
        )
      })
    },
  }
}
