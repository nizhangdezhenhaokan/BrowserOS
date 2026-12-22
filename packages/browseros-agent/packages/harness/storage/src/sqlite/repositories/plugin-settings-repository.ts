import { createHash } from 'node:crypto'
import type {
  PluginSettingsReader,
  PluginSettingsWriter,
} from '@browseros/harness-core-api/ports/plugin-settings'
import {
  PluginConfigRevisionSchema,
  type PluginMutation,
  PluginMutationSchema,
  PluginReceiptSchema,
} from '@browseros/harness-protocol/app/plugins'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'

function identity(scope: SqliteAccessScope): [string, string] {
  if (scope.threadAccess.type !== 'plugin-settings')
    throw new Error('插件设置范围无效')
  const { profileId, subjectId } = scope.scope.principal
  return [profileId, sqliteIdentity(subjectId)]
}
function key(request: PluginMutation) {
  if ('slot' in request) return `binding/${request.expertId}/${request.slot}`
  return `${request.side}/${request.pluginId}`
}
function digest(payload: string) {
  return createHash('sha256').update(payload).digest('hex')
}
interface Row {
  revision: bigint
  config_revision: string
  setting_key: string
  request_id: string
  request_digest: string
  command: string
}
function decode(row: Row) {
  const receipt = PluginReceiptSchema.parse({
    request: JSON.parse(row.command),
    revision: Number(row.revision),
  })
  const { request } = receipt
  if (
    request.configRevision !== row.config_revision ||
    key(request) !== row.setting_key ||
    request.clientRequestId !== row.request_id ||
    row.request_digest !== digest(JSON.stringify(request))
  )
    throw new Error('插件持久设置与原命令不符')
  return receipt
}
export function pluginSettingsReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): PluginSettingsReader {
  const who = identity(scope)
  return {
    latest: (config) =>
      context.run(() => {
        const revision = PluginConfigRevisionSchema.parse(config)
        const rows = db
          .query<Row, [string, string, string, string, string, string]>(`
       SELECT * FROM harness_plugin_settings
       WHERE profile_id=? AND subject_id=? AND config_revision=? AND revision IN (
         SELECT MAX(revision) FROM harness_plugin_settings
         WHERE profile_id=? AND subject_id=? AND config_revision=? GROUP BY setting_key
       ) ORDER BY revision
     `)
          .all(...who, revision, ...who, revision)
        return rows.map(decode)
      }),
    receipt: (id) =>
      context.run(() => {
        const row = db
          .query<
            Row,
            [string, string, string]
          >(`SELECT * FROM harness_plugin_settings
       WHERE profile_id=? AND subject_id=? AND request_id=?`)
          .get(...who, id)
        return row ? decode(row) : null
      }),
  }
}
export function pluginSettingsWriter(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): PluginSettingsWriter {
  const who = identity(scope)
  return {
    apply: (target) =>
      context.run(() => {
        if (scope.scope.access !== 'write')
          throw new Error('未授权修改插件设置')
        const request = PluginMutationSchema.parse(target)
        const { configRevision, clientRequestId, expectedRevision } = request
        const receipt = PluginReceiptSchema.parse({
          request,
          revision: expectedRevision + 1,
        })
        const body = JSON.stringify(request)
        const result = db
          .query(`
     INSERT INTO harness_plugin_settings (profile_id,subject_id,config_revision,revision,setting_key,request_id,request_digest,command)
     SELECT ?,?,?,?,?,?,?,? WHERE ?=COALESCE((SELECT MAX(revision) FROM harness_plugin_settings
      WHERE profile_id=? AND subject_id=? AND config_revision=?),0)
     ON CONFLICT DO NOTHING
   `)
          .run(
            ...who,
            configRevision,
            receipt.revision,
            key(request),
            clientRequestId,
            digest(body),
            body,
            expectedRevision,
            ...who,
            configRevision,
          )
        return result.changes === 1 ? receipt : null
      }),
  }
}
