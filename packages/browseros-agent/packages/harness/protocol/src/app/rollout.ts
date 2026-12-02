import { z } from 'zod'
import { RolloutArtifactRefSchema } from '../artifacts/reference'
import {
  HARNESS_EVENT_SCHEMA_VERSION,
  ThreadEventCursorSchema,
  ThreadEventSeqSchema,
} from '../events/envelope'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'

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
