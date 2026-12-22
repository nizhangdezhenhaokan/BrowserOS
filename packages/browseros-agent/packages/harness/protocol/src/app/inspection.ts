import { z } from 'zod'
import { ArtifactIdSchema } from '../artifacts/reference'
import {
  InspectionExecutionSchema as execution,
  DiagnosticIdentitySchema as id,
} from './diagnostics'
import { serviceRequest, serviceResponse } from './service-catalog'

const seq = z.int().positive()
const count = z.int().nonnegative()
const target = z.strictObject({
  threadId: id,
  throughSeq: seq.exactOptional(),
  execution: execution.exactOptional(),
})
export const InspectionTargetSchema = target.refine((p) =>
  p.throughSeq === undefined
    ? !!p.execution
    : !p.execution || p.execution.acceptedSeq <= p.throughSeq,
)
export type InspectionTarget = z.infer<typeof InspectionTargetSchema>
const selected = target.extend({ throughSeq: seq })
const access = selected
  .extend({
    diagnostics: z.boolean(),
    context: z.boolean(),
    diagnosticsExport: z.boolean(),
    rolloutExport: z.boolean(),
    download: z.boolean(),
  })
  .refine(
    (r) =>
      (!r.execution ||
        (r.execution.acceptedSeq <= r.throughSeq && !r.rolloutExport)) &&
      (!r.download || r.diagnosticsExport || r.rolloutExport),
  )
export type InspectionAccess = z.infer<typeof access>

export const ContextCategorySchema = z.enum([
  'events',
  'model-response',
  'tool-invocation',
  'platform-instruction',
  'agent-definition',
  'skill',
  'resource',
  'runtime-fact',
  'tool-definition',
  'compaction',
])
export type ContextCategory = z.infer<typeof ContextCategorySchema>
/** 只保存来源种类与计量。没有模型输入、文件名、凭据、历史单元标识或摘要正文。 */
export const ContextEvidenceSchema = z
  .strictObject({
    version: z.literal(1),
    throughSeq: seq,
    projectorVersion: seq,
    sources: z
      .array(z.strictObject({ type: ContextCategorySchema, count: seq }))
      .max(ContextCategorySchema.options.length),
    inputBytes: count,
    estimatedTokens: count.nullable(),
    upperBoundTokens: count,
  })
  .refine(
    (v) => new Set(v.sources.map((s) => s.type)).size === v.sources.length,
  )
export type ContextEvidence = z.infer<typeof ContextEvidenceSchema>
const attempt = execution
  .extend({
    modelRequestId: id,
    attempt: seq,
    recordedAt: count,
    evidence: ContextEvidenceSchema.nullable(),
    upperBoundTokens: count.nullable(),
    usage: z
      .strictObject({
        inputTokens: count.nullable(),
        outputTokens: count.nullable(),
      })
      .nullable(),
  })
  .refine(
    (a) => !a.evidence || a.evidence.upperBoundTokens === a.upperBoundTokens,
  )
const compact = z
  .strictObject({
    itemId: id,
    seq,
    fromSeq: seq,
    throughSeq: seq,
    projectorVersion: seq,
    summary: z.string().max(1024).nullable(),
  })
  .refine(
    (item) => item.fromSeq <= item.throughSeq && item.throughSeq < item.seq,
  )
const context = selected
  .extend({
    latestThroughSeq: seq,
    latestAttempt: attempt.nullable(),
    compactions: z.array(compact).max(4),
    // 内部检查点仅显示会话级来源水位，不把它当作覆盖首尾或公开摘要。
    checkpoints: z
      .array(z.strictObject({ sourceThroughSeq: seq, projectorVersion: seq }))
      .max(4),
    hasEarlier: z.boolean(),
  })
  .refine((v) => {
    const a = v.latestAttempt
    return (
      v.throughSeq <= v.latestThroughSeq &&
      (!v.execution || v.execution.acceptedSeq <= v.throughSeq) &&
      (!a ||
        (a.acceptedSeq <= v.throughSeq &&
          (!v.execution ||
            (v.execution.turnId === a.turnId &&
              v.execution.acceptedSeq === a.acceptedSeq)) &&
          (!a.evidence || a.evidence.throughSeq <= v.throughSeq))) &&
      v.checkpoints.every(
        (c) => !v.execution && c.sourceThroughSeq <= v.throughSeq,
      ) &&
      v.compactions.every(
        (item, index) =>
          item.seq <= v.throughSeq &&
          (!index || item.seq < (v.compactions[index - 1]?.seq ?? 0)),
      )
    )
  })
export type ContextReadResult = z.infer<typeof context>
export type ContextAttempt = z.infer<typeof attempt>
export type PublicCompaction = z.infer<typeof compact>
export const ARTIFACT_CHUNK_BYTES = 4096
export const MAX_MANAGED_BYTES = 512 * 1024
const size = z.int().min(1).max(MAX_MANAGED_BYTES)
const chunk = z.strictObject({
  threadId: id,
  artifactId: ArtifactIdSchema,
  offset: count.max(MAX_MANAGED_BYTES - 1),
})
const release = chunk.omit({ offset: true })
const part = chunk
  .extend({
    byteLength: size,
    data: z.base64().max(4 * Math.ceil(ARTIFACT_CHUNK_BYTES / 3)),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .nullable(),
  })
  .refine((v) => {
    const length =
      (v.data.length / 4) * 3 -
      (v.data.endsWith('==') ? 2 : v.data.endsWith('=') ? 1 : 0)
    return (
      length > 0 &&
      length === Math.min(ARTIFACT_CHUNK_BYTES, v.byteLength - v.offset) &&
      (v.sha256 !== null) === (v.offset + length === v.byteLength)
    )
  })
export type ArtifactChunk = z.infer<typeof part>
export const inspectionParams = {
  'diagnostics/access': InspectionTargetSchema,
  'context/read': InspectionTargetSchema,
  'artifact/read': chunk,
  'artifact/release': release,
} as const
export const inspectionResults = {
  'diagnostics/access': access,
  'context/read': context,
  'artifact/read': part,
  'artifact/release': release.extend({ released: z.literal(true) }),
} as const
export type InspectionMethod = keyof typeof inspectionParams
export type InspectionMap = {
  [M in InspectionMethod]: {
    params: z.infer<(typeof inspectionParams)[M]>
    result: z.infer<(typeof inspectionResults)[M]>
  }
}
export const inspectionRequests = {
  'diagnostics/access': serviceRequest(
    'diagnostics/access',
    inspectionParams['diagnostics/access'],
  ),
  'context/read': serviceRequest(
    'context/read',
    inspectionParams['context/read'],
  ),
  'artifact/release': serviceRequest(
    'artifact/release',
    inspectionParams['artifact/release'],
  ),
  'artifact/read': serviceRequest(
    'artifact/read',
    inspectionParams['artifact/read'],
  ),
}
export const inspectionResponses = {
  'diagnostics/access': serviceResponse(
    inspectionResults['diagnostics/access'],
  ),
  'context/read': serviceResponse(inspectionResults['context/read']),
  'artifact/release': serviceResponse(inspectionResults['artifact/release']),
  'artifact/read': serviceResponse(inspectionResults['artifact/read']),
}
