import { z } from 'zod'
import { DiagnosticsArtifactRefSchema } from '../artifacts/reference'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'

export const MAX_DIAGNOSTIC_ENTRIES = 64
export const DEFAULT_DIAGNOSTIC_ENTRIES = 32

/** 固定原观察操作名，供本地记录和公开投影共用。 */
export const DiagnosticOperationSchema = z.enum([
  'host/start',
  'host/shutdown',
  'turn/admit',
  'turn/execute',
  'turn/cancel',
  'turn/commit',
  'context/assemble',
  'context/compact',
  'model/prepare',
  'model/request',
  'tool/prepare',
  'tool/policy',
  'tool/approval',
  'tool/dispatch',
  'tool/commit',
  'native/request',
  'remote/wait',
  'events/deliver',
  'persistence/read',
  'persistence/write',
  'observer/export',
])
export type DiagnosticOperation = z.infer<typeof DiagnosticOperationSchema>

export const DiagnosticLevelSchema = z.enum(['debug', 'info', 'warn', 'error'])
export const DiagnosticStateSchema = z.enum([
  'created',
  'running',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'requested',
  'faulted',
  'dispatched',
  'succeeded',
  'denied',
  'indeterminate',
  'unconfirmed',
])
export const DiagnosticIdentitySchema = z
  .string()
  .max(160)
  .regex(/^[A-Za-z0-9_.:@-]+$/)

export const FailureCategorySchema = z.enum([
  'permission',
  'capacity',
  'deadline',
  'uncertain',
  'execution',
])
export type FailureCategory = z.infer<typeof FailureCategorySchema>

/** 只允许封闭分类，不回送原错误代码、详情或任意上游内容。 */
export function classifyFailure(code: unknown): FailureCategory {
  switch (code) {
    case 'PERMISSION_DENIED':
      return 'permission'
    case 'RESOURCE_EXHAUSTED':
      return 'capacity'
    case 'DEADLINE_EXCEEDED':
      return 'deadline'
    case 'RESULT_INDETERMINATE':
      return 'uncertain'
    default:
      return 'execution'
  }
}
export const DiagnosticEntrySchema = z
  .strictObject({
    observedAt: z.int().nonnegative(),
    level: DiagnosticLevelSchema,
    operation: DiagnosticOperationSchema,
    state: DiagnosticStateSchema.nullable(),
    failed: z.boolean(),
    failure: FailureCategorySchema.exactOptional(),
    turnId: DiagnosticIdentitySchema.exactOptional(),
    event: z
      .strictObject({
        eventId: DiagnosticIdentitySchema,
        seq: z.int().positive(),
      })
      .exactOptional(),
    model: z
      .strictObject({
        modelRequestId: DiagnosticIdentitySchema,
        attempt: z.int().positive(),
      })
      .exactOptional(),
    invocationId: DiagnosticIdentitySchema.exactOptional(),
  })
  .refine((e) => e.failed || !e.failure)
export type DiagnosticEntry = z.infer<typeof DiagnosticEntrySchema>

/** 只限原 Turn 与持久接纳，不能随当前活动槽换绑。 */
export const InspectionExecutionSchema = z.strictObject({
  turnId: DiagnosticIdentitySchema,
  acceptedSeq: z.int().positive(),
})
/** 主体取自认证 Caller，按需收窄到原执行。 */
export const DiagnosticsReadParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    threadId: z.string().min(1),
    limit: z.int().min(1).max(MAX_DIAGNOSTIC_ENTRIES).exactOptional(),
    execution: InspectionExecutionSchema.exactOptional(),
  }),
)
export type DiagnosticsReadParams = z.infer<typeof DiagnosticsReadParamsSchema>

export const DiagnosticsReadResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    threadId: z.string().min(1),
    /** 返回当前保留窗口，丢失的历史不推导为零。 */
    coverage: z.literal('retained-window'),
    omittedInWindow: z.int().nonnegative(),
    /** 只有持有确切淘汰证据或原 Host 身份时才说明空窗口原因。 */
    unavailable: z
      .enum(['expired', 'not-retained', 'previous-host'])
      .exactOptional(),
    entries: z.array(DiagnosticEntrySchema).max(MAX_DIAGNOSTIC_ENTRIES),
  }),
).refine(({ omittedInWindow, entries, unavailable }) =>
  entries.length > 0 ? !unavailable : omittedInWindow === 0,
)
export type DiagnosticsReadResult = z.infer<typeof DiagnosticsReadResultSchema>

export const DiagnosticsReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal('diagnostics/read'),
    params: DiagnosticsReadParamsSchema,
  }),
)
export const DiagnosticsReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: DiagnosticsReadResultSchema,
  }),
)

/** 导出包有独立格式版本，正文复用现有诊断白名单。 */
export const DIAGNOSTICS_PACKAGE_VERSION = 1
export const DiagnosticsExportPackageSchema = JsonValueSchema.pipe(
  z.strictObject({
    manifest: z.strictObject({
      version: z.literal(DIAGNOSTICS_PACKAGE_VERSION),
      kind: z.literal('thread-diagnostics'),
      createdAt: z.int().nonnegative(),
    }),
    diagnostics: DiagnosticsReadResultSchema,
  }),
)

export const DiagnosticsExportParamsSchema = DiagnosticsReadParamsSchema
export type DiagnosticsExportParams = z.infer<
  typeof DiagnosticsExportParamsSchema
>
export const DiagnosticsExportResultSchema = JsonValueSchema.pipe(
  z.strictObject({ artifact: DiagnosticsArtifactRefSchema }),
)
export type DiagnosticsExportResult = z.infer<
  typeof DiagnosticsExportResultSchema
>

export const DiagnosticsExportRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal('diagnostics/export'),
    params: DiagnosticsExportParamsSchema,
  }),
)
export const DiagnosticsExportSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: DiagnosticsExportResultSchema,
  }),
)
