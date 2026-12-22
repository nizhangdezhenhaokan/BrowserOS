import type { BrowserTurnInterruptParams } from '@browseros/harness-protocol/app/browser-turn'
import {
  type TurnStartResult,
  TurnStartResultSchema,
} from '@browseros/harness-protocol/app/turn'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
import {
  type HarnessReceiptBinding,
  harnessReceiptBindingSchema,
  sameHarnessReceiptBinding,
  watchSessionRecords,
  withSessionLock,
} from './harness-session-receipt'

const receiptKey = 'session:harness.browser.recent-receipt'
const orderKey = 'session:harness.browser.admission-order'
const orderSchema = z.int().positive()
export const recentHarnessBrowserReceiptSchema =
  harnessReceiptBindingSchema.extend({
    receipt: TurnStartResultSchema,
    purpose: z.literal('page_outline').exactOptional(),
  })
const storedReceiptSchema = recentHarnessBrowserReceiptSchema.extend({
  admissionOrder: orderSchema,
})

/** 已核验的原接纳定位。历史无需持有或合成完整的提交回执。 */
export type BrowserTurnTarget = HarnessReceiptBinding & {
  purpose?: 'page_outline'
  receipt: BrowserTurnInterruptParams
}

export type RecentHarnessBrowserReceipt = z.infer<
  typeof recentHarnessBrowserReceiptSchema
>

async function readStoredReceipt() {
  const parsed = storedReceiptSchema.safeParse(
    await storage.getItem<unknown>(receiptKey),
  )
  return parsed.success ? parsed.data : null
}

/** 提交前只分配次序。不同 Thread 的 acceptedSeq 不能用来比较先后。 */
export function reserveBrowserAdmissionOrder(
  pendingOrder = 0,
  signal?: AbortSignal,
) {
  return withSessionLock(
    receiptKey,
    async () => {
      const last = orderSchema.nullish().parse(await storage.getItem(orderKey))
      const recent = await readStoredReceipt()
      if (signal?.aborted) return
      const next = orderSchema.parse(
        Math.max(last ?? 0, recent?.admissionOrder ?? 0, pendingOrder) + 1,
      )
      await storage.setItem(orderKey, next)
      return next
    },
    signal,
  )
}

/** 可选缓存独立于提交结果。迟到的旧回执不能替换已确认的新任务。 */
export async function rememberHarnessBrowserReceipt(
  binding: HarnessReceiptBinding & { purpose?: 'page_outline' },
  receipt: TurnStartResult,
  order: number | Promise<number | undefined>,
  signal?: AbortSignal,
) {
  const admissionOrder = await order
  if (admissionOrder === undefined) return
  return withSessionLock(
    receiptKey,
    async () => {
      const saved = storedReceiptSchema.parse({
        ...binding,
        receipt,
        admissionOrder,
      })
      const previous = await readStoredReceipt()
      if (signal?.aborted) return
      // 已写最近回执、未删待核对项时，重查仍是同一笔发布。
      if (previous?.admissionOrder === admissionOrder) {
        if (
          previous.purpose === saved.purpose &&
          sameHarnessReceiptBinding(previous, saved) &&
          previous.receipt.threadId === saved.receipt.threadId &&
          previous.receipt.turnId === saved.receipt.turnId &&
          previous.receipt.acceptedSeq === saved.receipt.acceptedSeq
        )
          return 'published' as const
        return
      }
      if (previous && previous.admissionOrder > admissionOrder)
        return 'superseded' as const
      await storage.setItem(receiptKey, saved)
      return 'published' as const
    },
    signal,
  )
}

export async function readRecentHarnessBrowserReceipt(): Promise<RecentHarnessBrowserReceipt | null> {
  try {
    const stored = await readStoredReceipt()
    if (!stored) return null
    const { admissionOrder: _order, ...saved } = stored
    return saved
  } catch {
    return null
  }
}

export function watchRecentHarnessBrowserReceipt(
  onChange: (recent: RecentHarnessBrowserReceipt | null) => void,
) {
  return watchSessionRecords(
    receiptKey,
    readRecentHarnessBrowserReceipt,
    onChange,
  )
}
