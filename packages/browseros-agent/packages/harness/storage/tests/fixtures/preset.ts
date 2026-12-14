import { Database } from 'bun:sqlite'
import type { ModelSelectionReference } from '@browseros/harness-core-api/configuration'
import type { ModelRequestSnapshot } from '@browseros/harness-core-api/ports/model'
import type { PersistedTurnAdmission } from '@browseros/harness-core-api/ports/persistence'
import { createModelCatalog } from '@browseros/harness-models/catalog/registry'
import { browserDefinition } from '@browseros/harness-preset/agents/browser'
import { orchestratorDefinition } from '@browseros/harness-preset/agents/orchestrator'

/** 编译验收与源码联调都从独立连接读取已提交事实。 */
export function readPresetTurn(path: string, turnId: string) {
  using db = new Database(path, { readonly: true })
  const row = db
    .query<{ admission_json: string }, [string]>(`
      SELECT admission_json FROM harness_admissions
      WHERE json_extract(admission_json, '$.receipt.turnId') = ?
    `)
    .get(turnId)
  if (!row) throw new Error('缺少已提交的 Preset Turn 接纳')
  const admission = JSON.parse(row.admission_json) as PersistedTurnAdmission
  const requests = db
    .query<{ request_json: string }, [string]>(`
      SELECT request_json FROM harness_model_attempts WHERE turn_id = ?
      ORDER BY json_extract(request_json, '$.call.purpose.step'), attempt
    `)
    .all(turnId)
    .map(({ request_json }) => JSON.parse(request_json) as ModelRequestSnapshot)
  const dispatches = db
    .query<{ tool: string }, [string]>(`
      SELECT json_extract(snapshot_json, '$.tool.toolName') AS tool
      FROM harness_tool_invocations WHERE turn_id = ? AND dispatch_claimed = 1
    `)
    .all(turnId)
    .map(({ tool }) => tool)
  return { admission, requests, dispatches }
}

/** 从独立 SQLite 连接取得终态验收所需的公开 Item 和水位。 */
export function readPresetSummary(
  path: string,
  threadId: string,
  turnId: string,
) {
  using db = new Database(path, { readonly: true })
  return db
    .query<
      {
        threadId: string
        turnId: string
        acceptedSeq: number
        itemId: string
        itemSeq: number
        throughSeq: number
        text: string
      },
      [string, string]
    >(`
      SELECT i.thread_id AS threadId, i.turn_id AS turnId, u.accepted_seq AS acceptedSeq,
        i.item_id AS itemId, i.last_seq AS itemSeq, t.through_seq AS throughSeq,
        json_extract(i.item_json, '$.payload.text') AS text
      FROM harness_items i
      JOIN harness_turns u USING(profile_id, thread_id, turn_id)
      JOIN harness_threads t USING(profile_id, thread_id)
      WHERE i.thread_id = ? AND i.turn_id = ? AND u.status = 'completed'
        AND json_extract(i.item_json, '$.payload.type') = 'assistant_message'
        AND json_extract(i.item_json, '$.payload.status') = 'completed'
      ORDER BY i.created_seq DESC LIMIT 1
    `)
    .get(threadId, turnId)
}

export const rootPreset = {
  presetId: 'orchestrator',
  revision: 'preset-1',
  agent: orchestratorDefinition,
}

export const browserPreset = {
  presetId: 'browser',
  revision: 'preset-1',
  agent: browserDefinition,
}

export const fixtureModel = {
  providerId: 'provider-1',
  providerRevision: 'provider-v1',
  modelId: 'model-1',
} satisfies ModelSelectionReference

/** 可控模型夹具仍从真实目录取得接纳版本，真实 HTTP 另由 SSE 联调覆盖。 */
export function fixtureModelCatalog(
  hostEpoch: string,
  owner: PersistedTurnAdmission['context']['principal'],
) {
  const catalog = createModelCatalog({
    hostEpoch,
    isAllowed: ({ profileId, subjectId }) =>
      profileId === owner.profileId && subjectId === owner.subjectId,
    resolveCredential: async () => null,
  })
  catalog.publish(
    owner.profileId,
    1,
    [
      {
        providerId: fixtureModel.providerId,
        providerRevision: fixtureModel.providerRevision,
        baseURL: 'http://127.0.0.1:1',
        adapterRevision: '1',
        maxRequestBytes: 16384,
        maxStreamBytes: 32768,
        maxParts: 16,
        idleTimeoutMs: 3000,
        models: [
          {
            modelId: fixtureModel.modelId,
            displayName: 'Fixture model',
            contextWindowTokens: 4096,
            maxOutputTokens: 256,
          },
        ],
      },
    ],
    fixtureModel,
  )
  return catalog
}
