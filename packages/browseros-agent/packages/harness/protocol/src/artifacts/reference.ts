import { z } from 'zod'
import { JsonValueSchema } from '../rpc/schema'

/** Host 生成的不透明标识，仅用于定位已授权的下载。 */
export const ArtifactIdSchema = z.uuidv4()
export const DIAGNOSTICS_ARTIFACT_MEDIA_TYPE = 'application/json'
export const ROLLOUT_ARTIFACT_MEDIA_TYPE = 'application/jsonl'

const reference = {
  artifactId: ArtifactIdSchema,
  byteLength: z.int().positive(),
  expiresAt: z.int().nonnegative(),
}
const diagnostics = z.strictObject({
  ...reference,
  kind: z.literal('thread-diagnostics'),
  mediaType: z.literal(DIAGNOSTICS_ARTIFACT_MEDIA_TYPE),
})
const rollout = z.strictObject({
  ...reference,
  kind: z.literal('thread-rollout'),
  mediaType: z.literal(ROLLOUT_ARTIFACT_MEDIA_TYPE),
})
export const DiagnosticsArtifactRefSchema = JsonValueSchema.pipe(diagnostics)
export const RolloutArtifactRefSchema = JsonValueSchema.pipe(rollout)
export const ArtifactRefSchema = JsonValueSchema.pipe(
  z.discriminatedUnion('kind', [diagnostics, rollout]),
)
export type DiagnosticsArtifactRef = z.infer<
  typeof DiagnosticsArtifactRefSchema
>
export type RolloutArtifactRef = z.infer<typeof RolloutArtifactRefSchema>
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>
