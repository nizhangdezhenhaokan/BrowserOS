import {
  type InitializeResult,
  InitializeResultSchema,
  InitializeSessionSchema,
} from '@browseros/harness-protocol/app/initialize'
import {
  type TurnStartResult,
  TurnStartResultSchema,
} from '@browseros/harness-protocol/app/turn'
import { NativeWorkspaceGrantReceiptSchema } from '@browseros/harness-protocol/native/workspace-grant'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'

type ConnectionIdentity = Pick<InitializeResult, 'hostEpoch' | 'session'>
const receiptKey = 'session:harness.workspace.recent-receipt'

export const harnessWorkspaceReceiptBindingSchema = z.strictObject({
  hostEpoch: InitializeResultSchema.out.shape.hostEpoch,
  ...InitializeSessionSchema.out.pick({ profileId: true, subjectId: true })
    .shape,
})
export const recentHarnessWorkspaceReceiptSchema =
  harnessWorkspaceReceiptBindingSchema.extend({
    receipt: TurnStartResultSchema,
    // 已有回执仍可恢复状态。预览需要能定位原授予的新回执。
    workspaceId: NativeWorkspaceGrantReceiptSchema.shape.workspaceId.optional(),
  })
const storedReceiptSchema = recentHarnessWorkspaceReceiptSchema.extend({
  admissionOrder: z.int().nonnegative().optional(),
})

export type HarnessWorkspaceReceiptBinding = z.infer<
  typeof harnessWorkspaceReceiptBindingSchema
>
export type RecentHarnessWorkspaceReceipt = z.infer<
  typeof recentHarnessWorkspaceReceiptSchema
>

/** 同源设置页只在读写会话存储时持锁。 */
export async function withWorkspaceSessionLock<T>(
  key: string,
  update: () => Promise<T>,
) {
  try {
    return await globalThis.navigator?.locks?.request(key, update)
  } catch {
    // 会话存储不可用时，保留当前页的跟踪能力。
  }
}

/** 变更只触发本地重读，迟到读取和已卸载页面都不能更新入口。 */
export function watchWorkspaceSessionRecords<T>(
  key: `session:${string}`,
  read: () => Promise<T>,
  onChange: (records: T) => void,
) {
  let generation = 0
  let disposed = false
  // 浏览器通知和主动重读共用读取代次，避免迟到快照覆盖最新状态。
  async function refresh() {
    if (disposed) return
    const requested = ++generation
    const records = await read()
    if (!disposed && requested === generation) onChange(records)
  }

  let stopWatching = () => {}
  try {
    // 先监听再读取，覆盖其他设置页在初始化期间的写入。
    stopWatching = storage.watch(key, () => {
      void refresh()
    })
  } catch {
    // 无法监听时仍加载一次会话记录。
  }
  void refresh()
  return {
    refresh,
    unwatch() {
      disposed = true
      stopWatching()
    },
  }
}

/** 只从已握手的连接提取可跨连接核对的身份。 */
export function captureHarnessWorkspaceReceiptBinding({
  hostEpoch,
  session: { profileId, subjectId },
}: ConnectionIdentity): HarnessWorkspaceReceiptBinding {
  return { hostEpoch, profileId, subjectId }
}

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

/** 换票可改变连接 ID；原 Profile、主体和 Host 代仍须相同。 */
export function matchesHarnessWorkspaceReceiptBinding(
  saved: HarnessWorkspaceReceiptBinding,
  connection: ConnectionIdentity | undefined,
) {
  return (
    connection !== undefined &&
    saved.hostEpoch === connection.hostEpoch &&
    saved.profileId === connection.session.profileId &&
    saved.subjectId === connection.session.subjectId
  )
}
