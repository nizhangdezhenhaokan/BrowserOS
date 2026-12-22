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
import { BrowserReadSelectionSchema, validOutlineText } from './browser-read'

export {
  BROWSER_OUTLINE_BYTES,
  type BrowserReadSelection,
  BrowserReadSelectionSchema,
  validOutlineText,
} from './browser-read'

import { ToolInvocationStatusSchema } from './item'
import {
  isTerminalTurnStatus,
  TurnInterruptParamsSchema,
  TurnReadParamsSchema,
  TurnReadResultSchema,
  TurnStartParamsSchema,
  TurnStartResultSchema,
  TurnStatusSchema,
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
  .extend({
    grantId: NativeBrowserGrantSchema.shape.grantId,
    extraction: BrowserReadSelectionSchema.exactOptional(),
  })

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

/** 与接纳账本一致，按 UTF-8 编码前缀和原 grantId 后取 SHA-256。 */
export const BROWSER_GRANT_FINGERPRINT_PREFIX = 'browseros-browser-grant:v1\n'

/** 指纹仅供核对既有请求，不传原授予，也不能用来派发。 */
export const BrowserTurnAdmissionParamsSchema =
  BrowserTurnStartParamsSchema.omit({ grantId: true }).extend({
    browserGrantFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  })

export type BrowserTurnAdmissionParams = z.infer<
  typeof BrowserTurnAdmissionParamsSchema
>

export const BrowserTurnAdmissionRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/admission'),
    params: BrowserTurnAdmissionParamsSchema,
  }),
)

/** null 只表示本次读视图未见接纳，不证明原提交失败。 */
const BrowserTurnAdmissionResultSchema = z.strictObject({
  receipt: TurnStartResultSchema.nullable(),
})

export type BrowserTurnAdmissionResult = z.infer<
  typeof BrowserTurnAdmissionResultSchema
>

export const BrowserTurnAdmissionSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    result: BrowserTurnAdmissionResultSchema,
  }),
)

/** 只接受已核对的原根接纳。当前 Tab、授予或活动 Turn 不能替换这个目标。 */
const originalBrowserTurn = TurnInterruptParamsSchema.out.extend({
  acceptedSeq: ThreadEventSeqSchema,
})
export const BrowserTurnInterruptParamsSchema = originalBrowserTurn

export type BrowserTurnInterruptParams = z.infer<
  typeof BrowserTurnInterruptParamsSchema
>

export const BrowserTurnInterruptRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/interrupt'),
    params: BrowserTurnInterruptParamsSchema,
  }),
)

/** 委派关系由 Host 从原根任务解析。请求不接受子执行或工具标识。 */
export const BrowserTurnDelegationReadParamsSchema = originalBrowserTurn
export type BrowserTurnDelegationReadParams = z.infer<
  typeof BrowserTurnDelegationReadParamsSchema
>

export const BrowserTurnDelegationReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/delegation/read'),
    params: BrowserTurnDelegationReadParamsSchema,
  }),
)

/** 每条签名连接只能观察一个原根接纳。子目标始终由 Host 确认。 */
const delegationWatch = originalBrowserTurn
  .extend({
    releasable: z.literal(true).exactOptional(),
    observeResult: z.literal(true).exactOptional(),
  })
  .refine((v) => !v.observeResult || v.releasable === true)
export type BrowserTurnDelegationWatchParams = z.infer<typeof delegationWatch>
export const BrowserTurnDelegationWatchRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/delegation/watch'),
    params: delegationWatch,
  }),
)

/** ended 只表示不再发送提示；无论何种状态都要回读原委派投影。 */
const BrowserTurnDelegationWatchResultSchema = z.strictObject({
  status: z.enum(['watching', 'ended']),
  watchId: z.uuidv4().exactOptional(),
})
export type BrowserTurnDelegationWatchResult = z.infer<
  typeof BrowserTurnDelegationWatchResultSchema
>
export const BrowserTurnDelegationWatchSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...requestEnvelope,
      result: BrowserTurnDelegationWatchResultSchema,
    }),
  )

/** 只归还本连接的指定观察，不能借此读取目标或取消执行。 */
const delegationUnwatch = originalBrowserTurn.extend({ watchId: z.uuidv4() })
export type BrowserTurnDelegationUnwatchParams = z.infer<
  typeof delegationUnwatch
>
export const BrowserTurnDelegationUnwatchRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/delegation/unwatch'),
    params: delegationUnwatch,
  }),
)
const released = z.strictObject({
  status: z.enum(['unsubscribed', 'not_found']),
})
export type BrowserTurnDelegationUnwatchResult = z.infer<typeof released>
export const BrowserTurnDelegationUnwatchSuccessResponseSchema =
  JsonValueSchema.pipe(z.strictObject({ ...requestEnvelope, result: released }))

/** 只传监听状态，不携带 Thread 事件、子执行身份、审批或 AX 数据。 */
export const BROWSER_TURN_DELEGATION_CHANGED = 'browser/turn/delegation/changed'
export const BrowserTurnDelegationChangedNotificationSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      jsonrpc: z.literal(JSON_RPC_VERSION),
      method: z.literal(BROWSER_TURN_DELEGATION_CHANGED),
      params: BrowserTurnDelegationWatchResultSchema,
    }),
  )

// 父工具、子执行和 AX 是三个独立事实。子水位只能在子流内比较。
const delegation = z
  .strictObject({
    approval: z.enum([
      'pending',
      'approve_once',
      'reject',
      'expired',
      'cancelled',
    ]),
    status: ToolInvocationStatusSchema,
    child: z
      .strictObject({
        status: TurnStatusSchema,
        throughSeq: ThreadEventSeqSchema.min(2),
        // 子 Turn 可能已经退出，但父流还没有提交 delegation/settled。
        settled: z.boolean(),
        axStatus: ToolInvocationStatusSchema.nullable(),
      })
      .refine(
        ({ status, throughSeq, settled, axStatus }) => {
          if (isTerminalTurnStatus(status) ? throughSeq < 3 : settled)
            return false
          return (
            status !== 'completed' ||
            (axStatus !== 'prepared' &&
              axStatus !== 'authorized' &&
              axStatus !== 'dispatched')
          )
        },
        { error: '子执行终态、结算和 AX 调用阶段必须一致' },
      )
      .nullable(),
  })
  .refine(
    ({ approval, status, child }) => {
      if (child && status === 'prepared') return false
      if (approval === 'pending' && status !== 'prepared') return false
      if (
        approval !== 'approve_once' &&
        (child || status === 'authorized' || status === 'dispatched')
      )
        return false
      if (status === 'succeeded')
        return !!child?.settled && child.status === 'completed'
      return true
    },
    { error: '委派派发、子执行和原审批必须一致' },
  )

/** 空值仅表示当前没有可展示的委派。只交付枚举和序号，不转发子正文或原生输出。 */
export const BrowserTurnDelegationReadResultSchema = JsonValueSchema.pipe(
  originalBrowserTurn.extend({
    throughSeq: ThreadEventSeqSchema,
    delegation: delegation.nullable(),
    purpose: z.literal('page_outline').exactOptional(),
  }),
).refine(
  ({ throughSeq, acceptedSeq, delegation }) =>
    throughSeq > acceptedSeq || (!delegation && throughSeq === acceptedSeq),
  { path: ['throughSeq'], error: '委派必须位于原接纳之后' },
)

export type BrowserTurnDelegationReadResult = z.infer<
  typeof BrowserTurnDelegationReadResultSchema
>

export const BrowserTurnDelegationReadSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...requestEnvelope,
      result: BrowserTurnDelegationReadResultSchema,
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

/** 原接纳对应的提纲。公开工具候选读取另行授权，仅在持久父、子和工具全部结算后交付。 */
export const BrowserTurnOutlineReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('browser/turn/outline/read'),
    params: originalBrowserTurn,
  }),
)
export const BrowserTurnOutlineSchema = originalBrowserTurn
  .extend({
    throughSeq: ThreadEventSeqSchema,
    childThroughSeq: ThreadEventSeqSchema,
    settledSeq: ThreadEventSeqSchema,
    schemaVersion: z.literal(1),
    purpose: z.literal('page_outline'),
    text: z.string().max(2600).refine(validOutlineText),
    truncated: z.boolean(),
  })
  .refine((v) => v.acceptedSeq < v.settledSeq && v.settledSeq < v.throughSeq)
export type BrowserTurnOutline = z.infer<typeof BrowserTurnOutlineSchema>
export const BrowserTurnOutlineReadResultSchema = z.strictObject({
  outline: BrowserTurnOutlineSchema.nullable(),
})
export const BrowserTurnOutlineReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    result: BrowserTurnOutlineReadResultSchema,
  }),
)
