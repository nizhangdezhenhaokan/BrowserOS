import type {
  ExpertRegistration,
  ExpertRegistrationReader,
  ExpertRegistrationWriter,
  ExpertUnregistration,
  ExpertUnregistrationReader,
  ExpertUnregistrationWriter,
} from '@browseros/harness-core-api/ports/expert-registration'
import {
  AgentExpertRegistrationReceiptSchema,
  AgentExpertUnregistrationReceiptSchema,
  EXPERT_CONFIG_REVISION,
  EXPERT_ID,
} from '@browseros/harness-protocol/app/agent'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'
import {
  activeExpertConfig,
  expertConfigDigest as digest,
  expertConfigChain,
} from './expert-config-change-repository'

const registrationFields = `
  SELECT expert_id AS expertId, config_revision AS configRevision,
    config_digest AS configDigest, request_id AS requestId,
    previous_discovery_id AS previousDiscoveryId, discovery_id AS discoveryId
`
const selectRegistration = `${registrationFields} FROM harness_expert_registrations WHERE profile_id = ? AND subject_id = ?`

type Row = ExpertRegistration['receipt'] &
  Pick<ExpertRegistration, 'configDigest'>

function principal(
  scope: SqliteAccessScope,
  kind: 'expert-registration' | 'expert-unregistration' = 'expert-registration',
): [string, string] {
  if (scope.threadAccess.type !== kind) throw new Error('专家注册范围无效')
  const { profileId, subjectId } = scope.scope.principal
  return [profileId, sqliteIdentity(subjectId)]
}

function record(row: Row | null): ExpertRegistration | null {
  if (!row) return null
  const { configDigest, ...receipt } = row
  return {
    configDigest: digest(configDigest),
    receipt: AgentExpertRegistrationReceiptSchema.parse(receipt),
  }
}

export function createSqliteExpertRegistrationReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): ExpertRegistrationReader {
  return {
    read: (target) =>
      context.run(() => {
        const { expertId, configRevision } = target
        if (
          typeof expertId !== 'string' ||
          !EXPERT_ID.test(expertId) ||
          typeof configRevision !== 'string' ||
          !EXPERT_CONFIG_REVISION.test(configRevision)
        )
          throw new Error('专家注册引用无效')
        const root = record(
          db
            .query<Row, [string, string, string, string]>(
              `${selectRegistration} AND expert_id = ? AND config_revision = ?`,
            )
            .get(...principal(scope), expertId, configRevision),
        )
        if (!root) return null
        const successors = expertConfigChain(
          db,
          [...principal(scope), expertId, root.receipt.discoveryId],
          {
            configRevision,
            configDigest: root.configDigest,
          },
        ).slice(1)
        return successors.length ? { ...root, successors } : root
      }),
    findRequest: (requestId) =>
      context.run(() => {
        // 已移除的原注册仍可只读核对，但不会进入按配置恢复的活动集合。
        const key = [...principal(scope), sqliteIdentity(requestId)] as const
        return record(
          db
            .query<Row, [string, string, string]>(
              `${selectRegistration} AND request_id = ?`,
            )
            .get(...key) ??
            db
              .query<Row, [string, string, string]>(
                `${registrationFields} FROM harness_expert_unregistrations WHERE profile_id = ? AND subject_id = ? AND request_id = ?`,
              )
              .get(...key),
        )
      }),
  }
}

export function createSqliteExpertRegistrationWriter(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): ExpertRegistrationWriter {
  return {
    insert: (value) =>
      context.run(() => {
        if (scope.scope.access !== 'write') throw new Error('注册需要写权限')
        const row = AgentExpertRegistrationReceiptSchema.parse(value.receipt)
        // 活动行归档后仍占用原请求、原前驱及原注册身份。
        if (
          db
            .query(`SELECT 1 FROM harness_expert_unregistrations WHERE profile_id = ? AND subject_id = ?
          AND (request_id = ? OR previous_discovery_id = ? OR discovery_id = ?)`)
            .get(
              ...principal(scope),
              row.requestId,
              row.previousDiscoveryId,
              row.discoveryId,
            )
        )
          return false
        const result = db
          .query(`
        INSERT INTO harness_expert_registrations
          (profile_id, subject_id, expert_id, config_revision, config_digest, request_id, previous_discovery_id, discovery_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
      `)
          .run(
            ...principal(scope),
            row.expertId,
            row.configRevision,
            digest(value.configDigest),
            row.requestId,
            row.previousDiscoveryId,
            row.discoveryId,
          )
        return result.changes === 1
      }),
  }
}

export function createSqliteExpertUnregistrationReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): ExpertUnregistrationReader {
  return {
    findRequest: (requestId) =>
      context.run(() => {
        type RemovalRow = Omit<
          ExpertUnregistration['receipt'],
          'expectedRevision'
        > & { expectedRevision: bigint; configDigest: string }
        const row = db
          .query<RemovalRow, [string, string, string]>(`
      SELECT expert_id AS expertId, config_revision AS configRevision, config_digest AS configDigest,
        discovery_id AS registrationId, expected_revision AS expectedRevision,
        removal_request_id AS requestId, removal_previous_id AS previousDiscoveryId,
        removal_discovery_id AS discoveryId
      FROM harness_expert_unregistrations WHERE profile_id=? AND subject_id=? AND removal_request_id=?`)
          .get(
            ...principal(scope, 'expert-unregistration'),
            sqliteIdentity(requestId),
          )
        if (!row) return null
        const { configDigest, expectedRevision, ...receipt } = row
        const root = {
          configRevision: row.configRevision,
          configDigest: digest(configDigest),
        }
        const current =
          expertConfigChain(
            db,
            [
              ...principal(scope, 'expert-unregistration'),
              row.expertId,
              row.registrationId,
            ],
            root,
          ).at(-1) ?? root
        return {
          configDigest: current.configDigest,
          receipt: AgentExpertUnregistrationReceiptSchema.parse({
            ...receipt,
            configRevision: current.configRevision,
            expectedRevision: Number(expectedRevision),
          }),
        }
      }),
  }
}

export function createSqliteExpertUnregistrationWriter(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): ExpertUnregistrationWriter {
  return {
    remove: (value) =>
      context.run(() => {
        if (scope.scope.access !== 'write')
          throw new Error('移除注册需要写权限')
        const row = AgentExpertUnregistrationReceiptSchema.parse(value.receipt)
        const identity = [
          ...principal(scope, 'expert-unregistration'),
          row.expertId,
        ] as const
        const active = activeExpertConfig(db, [...identity, row.registrationId])
        if (
          !active ||
          active.current.configRevision !== row.configRevision ||
          active.current.configDigest !== digest(value.configDigest)
        )
          return false
        const key = [...identity, active.root.configRevision] as const
        // 主体、配置摘要、原注册和设置版本必须在同一个 SQLite 写事务中仍然匹配。
        const archived = db
          .query(`
      INSERT INTO harness_expert_unregistrations
        (profile_id,subject_id,expert_id,config_revision,config_digest,request_id,
         previous_discovery_id,discovery_id,expected_revision,removal_request_id,
         removal_previous_id,removal_discovery_id)
      SELECT r.profile_id,r.subject_id,r.expert_id,r.config_revision,r.config_digest,
        r.request_id,r.previous_discovery_id,r.discovery_id,coalesce(s.revision,0),?,?,?
      FROM harness_expert_registrations AS r
      LEFT JOIN harness_expert_settings AS s ON s.profile_id=r.profile_id AND s.subject_id=r.subject_id
        AND s.expert_id=r.expert_id AND s.config_revision=?
      WHERE r.profile_id=? AND r.subject_id=? AND r.expert_id=? AND r.config_revision=?
        AND r.discovery_id=? AND r.config_digest=? AND coalesce(s.revision,0)=?
      ON CONFLICT DO NOTHING`)
          .run(
            row.requestId,
            row.previousDiscoveryId,
            row.discoveryId,
            row.configRevision,
            ...key,
            row.registrationId,
            active.root.configDigest,
            row.expectedRevision,
          )
        if (archived.changes !== 1) return false
        const removed = db
          .query(`DELETE FROM harness_expert_registrations
      WHERE profile_id=? AND subject_id=? AND expert_id=? AND config_revision=? AND discovery_id=?`)
          .run(...key, row.registrationId)
        if (removed.changes !== 1) throw new Error('原注册移除失败')
        if (row.expectedRevision > 0) {
          const cleared = db
            .query(`DELETE FROM harness_expert_settings
        WHERE profile_id=? AND subject_id=? AND expert_id=? AND config_revision=? AND revision=?`)
            .run(...identity, row.configRevision, row.expectedRevision)
          if (cleared.changes !== 1) throw new Error('原注册设置清理失败')
        }
        return true
      }),
  }
}
