import { BrowserTurnInterruptParamsSchema } from '@browseros/harness-protocol/app/browser-turn'
import { z } from 'zod'
import { recentHarnessBrowserReceiptSchema } from './harness-browser-receipt'
import { createSessionInterruptRegistry } from './harness-session-interrupt'

// 兼容进度页保存的完整接纳。历史仅写入 Host 已核验的三项原定位。
const interruptTarget = recentHarnessBrowserReceiptSchema.extend({
  receipt: z.union([
    recentHarnessBrowserReceiptSchema.shape.receipt,
    BrowserTurnInterruptParamsSchema,
  ]),
})

// 只保存原接纳、尝试标识和点击时已观察的水位。没有 Tab、授予、审批内容或结果。
const pendingSchema = z
  .strictObject({
    attemptId: z.uuid(),
    target: interruptTarget,
    throughSeq: z.int().positive(),
  })
  .refine(({ target, throughSeq }) => throughSeq >= target.receipt.acceptedSeq)

export type PendingBrowserInterrupt = z.infer<typeof pendingSchema>
export const browserInterrupts = createSessionInterruptRegistry(
  'session:harness.browser.pending-interrupt',
  pendingSchema,
)
