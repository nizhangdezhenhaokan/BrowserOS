import { isDeepStrictEqual } from 'node:util'
import {
  EXPERT_RESOURCE_NAMESPACE,
  EXPERT_TASK_NAMESPACE,
  EXPERT_TASK_TOOL_NAME,
  isTerminalExpertTask,
  type RemoteTaskBinding,
  type RemoteTaskReader,
  type RemoteTaskRepository,
} from '@browseros/harness-core-api/ports/expert-task'
import type { SqliteAccessScope } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'
import { readSqliteToolInvocation } from './tool-invocation-repository'

export function createSqliteExpertTaskReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): RemoteTaskReader {
  return {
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
  }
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
    reserve: (binding) =>
      context.run(() => {
        assertOwner(binding)
        if (binding.observation !== null) return false
        const snapshot = readSqliteToolInvocation(
          db,
          scope,
          binding.invocationId,
        )
        const claim = db
          .query<{ claimed_revision: string | null }, [string, string, string]>(
            `SELECT claimed_revision FROM harness_tool_invocations
           WHERE profile_id = ? AND subject_id = ? AND invocation_id = ? AND dispatch_claimed = 1`,
          )
          .get(binding.profileId, binding.subjectId, binding.invocationId)
        if (
          claim?.claimed_revision !== binding.claimRevision ||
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
