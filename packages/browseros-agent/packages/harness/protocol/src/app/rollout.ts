import { z } from 'zod'
import { RolloutArtifactRefSchema } from '../artifacts/reference'
import {
  HARNESS_EVENT_SCHEMA_VERSION,
  ThreadEventCursorSchema,
  ThreadEventSeqSchema,
} from '../events/envelope'
import type { HarnessLifecycleEvent } from '../events/lifecycle'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { isChatThread } from './chat-turn'

export const ROLLOUT_MANIFEST_VERSION = 1

/** JSONL 首行描述公开事件前缀和所公开的配置版本。 */
export const RolloutManifestSchema = JsonValueSchema.pipe(
  z.strictObject({
    type: z.literal('rollout-manifest'),
    version: z.literal(ROLLOUT_MANIFEST_VERSION),
    eventSchemaVersion: z.literal(HARNESS_EVENT_SCHEMA_VERSION),
    projectorVersion: z.int().positive(),
    profileId: z.string().min(1),
    threadId: z.string().min(1),
    throughSeq: ThreadEventCursorSchema,
    content: z.literal('public-events'),
    attachments: z.literal('references-only'),
    configurationVersions: z.array(
      z.strictObject({
        turnId: z.string().min(1),
        acceptedSeq: ThreadEventSeqSchema,
        configurationRevision: z.string().min(1),
        agentRevision: z.string().min(1),
      }),
    ),
  }),
).refine(({ throughSeq, configurationVersions }) => {
  let previous = 1
  for (const { acceptedSeq } of configurationVersions) {
    if (acceptedSeq <= previous || acceptedSeq > throughSeq) return false
    previous = acceptedSeq
  }
  return true
})
export type RolloutManifest = z.infer<typeof RolloutManifestSchema>

export const RolloutExportParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    threadId: z.string().min(1),
    throughSeq: ThreadEventCursorSchema.exactOptional(),
  }),
)
export type RolloutExportParams = z.infer<typeof RolloutExportParamsSchema>

export const RolloutExportResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    artifact: RolloutArtifactRefSchema,
    throughSeq: ThreadEventCursorSchema,
  }),
)
export type RolloutExportResult = z.infer<typeof RolloutExportResultSchema>

export const RolloutExportRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal('rollout/export'),
    params: RolloutExportParamsSchema,
  }),
)
export const RolloutExportSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: RolloutExportResultSchema,
  }),
)

/** 签名下载只接受普通文本对话的完整公开前缀。未知关联、工具、委派、审批、错误详情整包拒绝。 */
export function isPublicChatEvent(event: HarnessLifecycleEvent): boolean {
  switch (event.type) {
    case 'thread/created':
      return isChatThread(event.payload.thread)
    case 'turn/created':
    case 'turn/started':
    case 'turn/status_changed':
    case 'turn/settled':
      return (
        event.payload.turn.driver === 'native-loop' &&
        event.payload.turn.error === null
      )
    case 'item/created':
    case 'item/updated':
    case 'item/completed': {
      const { payload } = event.payload.item
      return (
        payload.type === 'user_message' ||
        payload.type === 'assistant_message' ||
        payload.type === 'context_compaction' ||
        payload.type === 'artifact_reference'
      )
    }
    case 'item/text_delta':
      return true
    default:
      return false
  }
}
