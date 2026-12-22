import type {
  ExpertSettingKey,
  ExpertSettingsReader,
  ExpertSettingsWriter,
} from '@browseros/harness-core-api/ports/expert-settings'
import {
  AgentExpertSettingSchema,
  EXPERT_CONFIG_REVISION,
  EXPERT_ID,
} from '@browseros/harness-protocol/app/agent'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'

function keyOf(
  scope: SqliteAccessScope,
  target: ExpertSettingKey,
): [string, string, string, string] {
  const { profileId, subjectId } = scope.scope.principal
  const { expertId, configRevision } = target
  if (
    scope.threadAccess.type !== 'expert-settings' ||
    typeof expertId !== 'string' ||
    !EXPERT_ID.test(expertId) ||
    typeof configRevision !== 'string' ||
    !EXPERT_CONFIG_REVISION.test(configRevision)
  )
    throw new Error('专家设置范围或配置引用无效')
  return [profileId, sqliteIdentity(subjectId), expertId, configRevision]
}

export function createSqliteExpertSettingsReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): ExpertSettingsReader {
  return {
    read: (target) =>
      context.run(() => {
        const key = keyOf(scope, target)
        const row = db
          .query<{ enabled: bigint; revision: bigint }, typeof key>(`
        SELECT enabled, revision FROM harness_expert_settings
        WHERE profile_id = ? AND subject_id = ? AND expert_id = ? AND config_revision = ?
      `)
          .get(...key)
        if (
          row &&
          ((row.enabled !== 0n && row.enabled !== 1n) || row.revision <= 0n)
        )
          throw new Error('专家设置记录无效')
        return AgentExpertSettingSchema.parse({
          expertId: key[2],
          configRevision: key[3],
          enabled: row ? row.enabled === 1n : true,
          revision: row ? Number(row.revision) : 0,
        })
      }),
  }
}

export function createSqliteExpertSettingsWriter(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): ExpertSettingsWriter {
  return {
    set: (original, enabled) =>
      context.run(() => {
        const previous = AgentExpertSettingSchema.parse(original)
        const key = keyOf(scope, previous)
        if (scope.scope.access !== 'write' || previous.enabled === enabled)
          throw new Error('专家启停必须改变原状态')
        const next = AgentExpertSettingSchema.parse({
          ...previous,
          enabled,
          revision: previous.revision + 1,
        })
        // 版本零只允许首次禁用，不能借旧版本覆盖已恢复的配置。
        const result =
          previous.revision === 0
            ? db
                .query(`
          INSERT INTO harness_expert_settings
            (profile_id, subject_id, expert_id, config_revision, enabled, revision)
          VALUES (?, ?, ?, ?, 0, 1) ON CONFLICT DO NOTHING
        `)
                .run(...key)
            : db
                .query(`
          UPDATE harness_expert_settings SET enabled = ?, revision = revision + 1
          WHERE profile_id = ? AND subject_id = ? AND expert_id = ? AND config_revision = ?
            AND revision = ? AND enabled = ?
        `)
                .run(
                  Number(enabled),
                  ...key,
                  previous.revision,
                  Number(previous.enabled),
                )
        return result.changes === 1 ? next : null
      }),
  }
}
