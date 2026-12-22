import type {
  ExpertConfigChange,
  ExpertConfigChangeReader,
  ExpertConfigChangeWriter,
  ExpertConfigVersion,
} from '@browseros/harness-core-api/ports/expert-config-change'
import {
  AgentExpertConfigChangeReceiptSchema,
  MAX_TURN_EXPERTS,
} from '@browseros/harness-protocol/app/agent'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'

type RegistrationKey = readonly [string, string, string, string]
type Version = ExpertConfigVersion

export function expertConfigDigest(value: string) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value))
    throw new Error('专家注册配置摘要无效')
  return value
}

function principal(scope: SqliteAccessScope): [string, string] {
  if (scope.threadAccess.type !== 'expert-config-change')
    throw new Error('专家配置换版范围无效')
  const { profileId, subjectId } = scope.scope.principal
  return [profileId, sqliteIdentity(subjectId)]
}

// 仅供注册恢复、移除和换版事务使用。原注册表和移除归档都保留首次注册时的回执。
export function expertConfigChain(
  db: LeasedDatabase,
  key: RegistrationKey,
  root: Version,
) {
  const rows = db
    .query<
      Version & { targetConfigRevision: string; targetDigest: string },
      [string, string, string, string]
    >(`
    SELECT config_revision AS configRevision,config_digest AS configDigest,
      target_config_revision AS targetConfigRevision,target_digest AS targetDigest
    FROM harness_expert_config_changes
    WHERE profile_id=? AND subject_id=? AND expert_id=? AND registration_id=?
    ORDER BY change_seq LIMIT ${MAX_TURN_EXPERTS + 1}`)
    .all(...key)
  const chain = [root]
  for (const row of rows) {
    const previous = chain.at(-1)
    if (
      previous?.configRevision !== row.configRevision ||
      previous.configDigest !== row.configDigest ||
      chain.length > MAX_TURN_EXPERTS ||
      chain.some((entry) => entry.configRevision === row.targetConfigRevision)
    )
      throw new Error('专家换版记录与原注册不符')
    chain.push({
      configRevision: row.targetConfigRevision,
      configDigest: expertConfigDigest(row.targetDigest),
    })
  }
  return chain
}

export function activeExpertConfig(db: LeasedDatabase, key: RegistrationKey) {
  const roots = db
    .query<Version, [string, string, string, string]>(`
    SELECT config_revision AS configRevision,config_digest AS configDigest FROM harness_expert_registrations
    WHERE profile_id=? AND subject_id=? AND expert_id=? AND discovery_id=? LIMIT 2`)
    .all(...key)
  const [root] = roots
  if (!root || roots.length !== 1) return undefined
  const chain = expertConfigChain(db, key, root)
  return { root, chain, current: chain.at(-1) ?? root }
}

export function createSqliteExpertConfigChangeReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): ExpertConfigChangeReader {
  return {
    findRequest: (requestId) =>
      context.run(() => {
        type Row = Omit<ExpertConfigChange['receipt'], 'expectedRevision'> & {
          expectedRevision: bigint
          configDigest: string
          targetDigest: string
        }
        const row = db
          .query<Row, [string, string, string]>(`
        SELECT expert_id AS expertId,registration_id AS registrationId,config_revision AS configRevision,
          target_config_revision AS targetConfigRevision,config_digest AS configDigest,target_digest AS targetDigest,
          expected_revision AS expectedRevision,request_id AS requestId,previous_discovery_id AS previousDiscoveryId,
          discovery_id AS discoveryId
        FROM harness_expert_config_changes WHERE profile_id=? AND subject_id=? AND request_id=?`)
          .get(...principal(scope), sqliteIdentity(requestId))
        if (!row) return null
        const { configDigest, targetDigest, expectedRevision, ...receipt } = row
        return {
          configDigest: expertConfigDigest(configDigest),
          targetDigest: expertConfigDigest(targetDigest),
          receipt: AgentExpertConfigChangeReceiptSchema.parse({
            ...receipt,
            expectedRevision: Number(expectedRevision),
          }),
        }
      }),
  }
}

export function createSqliteExpertConfigChangeWriter(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): ExpertConfigChangeWriter {
  return {
    change: (value) =>
      context.run(() => {
        if (scope.scope.access !== 'write')
          throw new Error('专家配置换版需要写权限')
        const row = AgentExpertConfigChangeReceiptSchema.parse(value.receipt)
        const key = [...principal(scope), row.expertId] as const
        const active = activeExpertConfig(db, [...key, row.registrationId])
        if (
          !active ||
          active.current.configRevision !== row.configRevision ||
          active.current.configDigest !==
            expertConfigDigest(value.configDigest) ||
          active.chain.length > MAX_TURN_EXPERTS ||
          active.chain.some(
            (item) => item.configRevision === row.targetConfigRevision,
          )
        )
          return false
        // 启停版本零表示默认启用。禁止覆盖目标配置已有的设置或借换版解除禁用。
        const inserted = db
          .query(`
        INSERT INTO harness_expert_config_changes
          (profile_id,subject_id,expert_id,registration_id,config_revision,config_digest,target_config_revision,
           target_digest,expected_revision,request_id,previous_discovery_id,discovery_id)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?
        WHERE coalesce((SELECT revision FROM harness_expert_settings
          WHERE profile_id=? AND subject_id=? AND expert_id=? AND config_revision=?),0)=?
          AND NOT EXISTS (SELECT 1 FROM harness_expert_settings WHERE profile_id=? AND subject_id=? AND expert_id=?
            AND (config_revision=? OR (config_revision=? AND enabled=0)))
        ON CONFLICT DO NOTHING`)
          .run(
            ...key,
            row.registrationId,
            row.configRevision,
            value.configDigest,
            row.targetConfigRevision,
            expertConfigDigest(value.targetDigest),
            row.expectedRevision,
            row.requestId,
            row.previousDiscoveryId,
            row.discoveryId,
            ...key,
            row.configRevision,
            row.expectedRevision,
            ...key,
            row.targetConfigRevision,
            row.configRevision,
          )
        if (inserted.changes !== 1) return false
        if (row.expectedRevision > 0) {
          const moved = db
            .query(`UPDATE harness_expert_settings SET config_revision=?
          WHERE profile_id=? AND subject_id=? AND expert_id=? AND config_revision=? AND enabled=1 AND revision=?`)
            .run(
              row.targetConfigRevision,
              ...key,
              row.configRevision,
              row.expectedRevision,
            )
          if (moved.changes !== 1) throw new Error('原注册启停设置迁移失败')
        }
        return true
      }),
  }
}
