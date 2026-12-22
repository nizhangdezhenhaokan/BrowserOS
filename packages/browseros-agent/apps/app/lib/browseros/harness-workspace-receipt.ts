import {
  type TurnStartResult,
  TurnStartResultSchema,
} from '@browseros/harness-protocol/app/turn'
import { NativeWorkspaceGrantReceiptSchema } from '@browseros/harness-protocol/native/workspace-grant'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
import {
  type HarnessReceiptBinding as HarnessWorkspaceReceiptBinding,
  harnessReceiptBindingSchema as harnessWorkspaceReceiptBindingSchema,
  watchSessionRecords as watchWorkspaceSessionRecords,
} from './harness-session-receipt'

export {
  captureHarnessReceiptBinding as captureHarnessWorkspaceReceiptBinding,
  matchesHarnessReceiptBinding as matchesHarnessWorkspaceReceiptBinding,
  withSessionLock as withWorkspaceSessionLock,
} from './harness-session-receipt'
export {
  type HarnessWorkspaceReceiptBinding,
  harnessWorkspaceReceiptBindingSchema,
  watchWorkspaceSessionRecords,
}

const receiptKey = 'session:harness.workspace.recent-receipt'

export const recentHarnessWorkspaceReceiptSchema =
  harnessWorkspaceReceiptBindingSchema.extend({
    receipt: TurnStartResultSchema,
    // 已有回执仍可恢复状态。预览需要能定位原授予的新回执。
    workspaceId: NativeWorkspaceGrantReceiptSchema.shape.workspaceId.optional(),
  })
const storedReceiptSchema = recentHarnessWorkspaceReceiptSchema.extend({
  admissionOrder: z.int().nonnegative().optional(),
})

export type RecentHarnessWorkspaceReceipt = z.infer<
  typeof recentHarnessWorkspaceReceiptSchema
>

/** 会话存储只保存最近一条已确认回执，当前任务仍以 Host 为准。 */
export async function rememberHarnessWorkspaceReceipt(
  binding: HarnessWorkspaceReceiptBinding,
  receipt: TurnStartResult,
  workspaceId: string,
  admissionOrder?: number,
): Promise<boolean> {
  try {
    await storage.setItem(
      receiptKey,
      storedReceiptSchema.parse({
        ...binding,
        receipt,
        workspaceId,
        ...(admissionOrder ? { admissionOrder } : {}),
      }),
    )
    return true
  } catch {
    // 可选记忆失败只影响重开接续，不能将已接纳的任务当作提交失败。
    return false
  }
}

/** 只在原接纳锁内使用登记序号。读失败时不应推进或覆盖最近回执。 */
export async function readWorkspaceReceiptAdmissionOrder() {
  return (await readStoredWorkspaceReceipt())?.admissionOrder ?? 0
}

async function readStoredWorkspaceReceipt() {
  const parsed = storedReceiptSchema.safeParse(
    await storage.getItem<unknown>(receiptKey),
  )
  return parsed.success ? parsed.data : null
}

/** 会话存储中的值只是定位线索，每次读取都重新校验结构。 */
export async function readRecentHarnessWorkspaceReceipt() {
  try {
    const stored = await readStoredWorkspaceReceipt()
    if (!stored) return null
    const { admissionOrder: _order, ...saved } = stored
    return saved
  } catch {
    return null
  }
}

/** 只发布重新校验过的接纳凭据，存储变更本身不能证明执行状态。 */
export function watchRecentHarnessWorkspaceReceipt(
  onChange: (recent: RecentHarnessWorkspaceReceipt | null) => void,
) {
  return watchWorkspaceSessionRecords(
    receiptKey,
    readRecentHarnessWorkspaceReceipt,
    onChange,
  )
}
