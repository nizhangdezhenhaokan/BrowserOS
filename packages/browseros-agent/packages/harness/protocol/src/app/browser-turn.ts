import { z } from 'zod'
import { ThreadEventSeqSchema } from '../events/envelope'
import { NativeBrowserGrantSchema } from '../native/browser-gateway'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import {
  ApprovalRespondResultSchema,
  ApprovalTargetSchema,
  PendingApprovalSchema,
} from './approval'
import {
  TurnReadParamsSchema,
  TurnReadResultSchema,
  TurnStartParamsSchema,
} from './turn'

const requestEnvelope = {
  jsonrpc: z.literal(JSON_RPC_VERSION),
  id: JsonRpcIdSchema,
}

/** 签名连接创建固定 Orchestrator 根 Thread，省略 params。 */
export const BrowserTurnThreadCreateRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/thread/create'),
  }),
)

/** 原 Tab 授予、请求键和原文共同定位本次接纳。 */
export const BrowserTurnStartParamsSchema = TurnStartParamsSchema.out
  .pick({ threadId: true, clientRequestId: true, input: true })
  .extend({ grantId: NativeBrowserGrantSchema.shape.grantId })

export type BrowserTurnStartParams = z.infer<
  typeof BrowserTurnStartParamsSchema
>

export const BrowserTurnStartRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/start'),
    params: BrowserTurnStartParamsSchema,
  }),
)

/** 已确认接纳的原 Turn 提供审批读取目标。 */
export const BrowserTurnApprovalReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/approval/read'),
    params: TurnReadParamsSchema,
  }),
)

/** 原 Turn 快照和仍待决的审批来自同一读取边界。 */
export const BrowserTurnApprovalReadResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    snapshot: TurnReadResultSchema,
    pendingApproval: PendingApprovalSchema.nullable(),
  }),
).refine(
  ({ snapshot, pendingApproval }) =>
    pendingApproval === null ||
    (pendingApproval.threadId === snapshot.turn.threadId &&
      pendingApproval.turnId === snapshot.turn.turnId),
  { path: ['pendingApproval'], error: '审批必须属于原 Browser Turn' },
)

export type BrowserTurnApprovalReadResult = z.infer<
  typeof BrowserTurnApprovalReadResultSchema
>

export const BrowserTurnApprovalReadSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...requestEnvelope,
      result: BrowserTurnApprovalReadResultSchema,
    }),
  )

/** 核对已分配的原审批身份，结果只交付同一账本中的决定。 */
export const BrowserTurnApprovalReceiptReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/approval/receipt/read'),
    params: ApprovalTargetSchema,
  }),
)

export const BrowserTurnApprovalReceiptReadResultSchema = JsonValueSchema.pipe(
  z.strictObject({ receipt: ApprovalRespondResultSchema.nullable() }),
)

export type BrowserTurnApprovalReceiptReadResult = z.infer<
  typeof BrowserTurnApprovalReceiptReadResultSchema
>

export const BrowserTurnApprovalReceiptReadSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...requestEnvelope,
      result: BrowserTurnApprovalReceiptReadResultSchema,
    }),
  )

/** 正式 Browser 模型的流容量上限内交付完整公开文本。 */
export const BROWSER_TURN_SUMMARY_MAX_BYTES = 65_536
const summaryEncoder = new TextEncoder()

export const BrowserTurnResultReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/result/read'),
    params: TurnReadParamsSchema,
  }),
)

/** 根接纳、最终助手 Item 与读取水位都随正文返回。 */
const BrowserTurnSummarySchema = z
  .strictObject({
    ...TurnReadParamsSchema.out.shape,
    acceptedSeq: ThreadEventSeqSchema,
    itemId: z.string().min(1),
    itemSeq: ThreadEventSeqSchema,
    throughSeq: ThreadEventSeqSchema,
    text: z.string().min(1).max(BROWSER_TURN_SUMMARY_MAX_BYTES),
  })
  .refine(
    ({ acceptedSeq, itemSeq, throughSeq }) =>
      acceptedSeq < itemSeq && itemSeq <= throughSeq,
    { path: ['itemSeq'], error: '正文必须属于原接纳之后的读取边界' },
  )
  .refine(
    ({ text }) =>
      text.trim() !== '' &&
      summaryEncoder.encode(text).length <= BROWSER_TURN_SUMMARY_MAX_BYTES,
    { path: ['text'], error: '正文必须是容量内的非空文本' },
  )

export const BrowserTurnResultReadResultSchema = JsonValueSchema.pipe(
  z.strictObject({ summary: BrowserTurnSummarySchema.nullable() }),
)

export type BrowserTurnResultReadResult = z.infer<
  typeof BrowserTurnResultReadResultSchema
>

export const BrowserTurnResultReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    result: BrowserTurnResultReadResultSchema,
  }),
)
