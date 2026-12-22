import type { TurnStartResult } from '@browseros/harness-protocol/app/turn'
import {
  type WorkspaceReadStartParams,
  WorkspaceReadStartParamsSchema,
} from '@browseros/harness-protocol/app/workspace-read'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
import {
  dismissSessionAdmission,
  parsePendingAdmissions,
  pendingAdmissionIdentity as requestIdentity,
} from './harness-session-receipt'
import {
  type HarnessWorkspaceReceiptBinding,
  harnessWorkspaceReceiptBindingSchema,
  readWorkspaceReceiptAdmissionOrder,
  rememberHarnessWorkspaceReceipt,
  watchWorkspaceSessionRecords,
  withWorkspaceSessionLock,
} from './harness-workspace-receipt'

const pendingKey = 'session:harness.workspace.pending-admission'
const pendingSchema = harnessWorkspaceReceiptBindingSchema.extend({
  request: WorkspaceReadStartParamsSchema,
})
const pendingEntrySchema = pendingSchema.extend({
  admissionOrder: z.int().nonnegative(),
})
const pendingEntriesSchema = z.strictObject({
  entries: z.array(z.unknown()),
  lastAdmissionOrder: z.int().nonnegative().optional(),
})

export type PendingHarnessWorkspaceAdmission = z.infer<
  typeof pendingEntrySchema
>

async function readPending() {
  const raw = await storage.getItem<unknown>(pendingKey)
  const registry = pendingEntriesSchema.safeParse(raw)
  if (!registry.success) {
    const legacy = pendingSchema.safeParse(raw)
    return {
      entries: legacy.success ? [{ ...legacy.data, admissionOrder: 0 }] : [],
      lastAdmissionOrder: 0,
    }
  }
  const entries = parsePendingAdmissions(
    registry.data.entries,
    pendingEntrySchema,
  )
  return {
    entries,
    lastAdmissionOrder: Math.max(
      registry.data.lastAdmissionOrder ?? 0,
      entries[0]?.admissionOrder ?? 0,
    ),
  }
}

/** 存储读取失败不代表其他页面已经移除了登记。 */
async function readSnapshot() {
  try {
    return (await readPending()).entries
  } catch {
    return undefined
  }
}

/** 待核对记录仅提供线索，使用者须先核对当前签名连接。 */
export async function readPendingHarnessWorkspaceAdmissions(): Promise<
  readonly PendingHarnessWorkspaceAdmission[]
> {
  return (await readSnapshot()) ?? []
}

export function watchPendingHarnessWorkspaceAdmissions(
  onChange: (
    entries: readonly PendingHarnessWorkspaceAdmission[] | undefined,
  ) => void,
) {
  return watchWorkspaceSessionRecords(pendingKey, readSnapshot, onChange)
}

export function rememberPendingHarnessWorkspaceAdmission(
  binding: HarnessWorkspaceReceiptBinding,
  request: Readonly<WorkspaceReadStartParams>,
) {
  return withWorkspaceSessionLock(pendingKey, async () => {
    const target = pendingSchema.parse({ ...binding, request })
    const identity = requestIdentity(target)
    const { entries, lastAdmissionOrder } = await readPending()
    // 同一请求键重试保留首次输入和顺序。改动原输入仍由 Host 判为冲突。
    const previous = entries.find(
      (entry) => requestIdentity(entry) === identity,
    )
    if (previous)
      return isSamePending(previous, binding, request)
        ? previous.admissionOrder
        : undefined
    const recentOrder = await readWorkspaceReceiptAdmissionOrder()
    const admissionOrder = Math.max(lastAdmissionOrder, recentOrder) + 1
    await storage.setItem(pendingKey, {
      entries: [{ ...target, admissionOrder }, ...entries],
      lastAdmissionOrder: admissionOrder,
    })
    return admissionOrder
  })
}

function isSamePending(
  saved: PendingHarnessWorkspaceAdmission,
  binding: HarnessWorkspaceReceiptBinding,
  request: Readonly<WorkspaceReadStartParams>,
) {
  return (
    requestIdentity(saved) === requestIdentity({ ...binding, request }) &&
    saved.request.workspaceId === request.workspaceId &&
    saved.request.path === request.path
  )
}

export function matchesPendingWorkspaceAdmission(
  entry: PendingHarnessWorkspaceAdmission,
  selected: PendingHarnessWorkspaceAdmission,
) {
  return (
    entry.admissionOrder === selected.admissionOrder &&
    isSamePending(entry, selected, selected.request)
  )
}

/** 锁定本次查询开始时所核对的登记。 */
export async function findPendingWorkspaceAdmission(
  binding: HarnessWorkspaceReceiptBinding,
  request: Readonly<WorkspaceReadStartParams>,
  selectedOrder?: number,
) {
  // 旧调用方可以仅凭原请求查接纳。已经选中登记时，读取出错不能当作已移除。
  const entries =
    selectedOrder === undefined
      ? await readPendingHarnessWorkspaceAdmissions()
      : (await readPending()).entries
  return entries.find(
    (entry) =>
      (selectedOrder === undefined || entry.admissionOrder === selectedOrder) &&
      isSamePending(entry, binding, request),
  )
}

/** 只移除用户选中的会话记录，空列表仍保留已分配序号。 */
export async function dismissPendingHarnessWorkspaceAdmission(
  selection: PendingHarnessWorkspaceAdmission,
  signal?: AbortSignal,
) {
  return dismissSessionAdmission(
    pendingKey,
    readPending,
    (entry) => matchesPendingWorkspaceAdmission(entry, selection),
    signal,
  )
}

/** 只结清原请求。较早回执仍可恢复原 Turn，最近回执按登记顺序保留。 */
export function confirmPendingHarnessWorkspaceAdmission(
  binding: HarnessWorkspaceReceiptBinding,
  request: Readonly<WorkspaceReadStartParams>,
  receipt: TurnStartResult,
  selectedOrder: number,
  signal?: AbortSignal,
) {
  return withWorkspaceSessionLock(pendingKey, async () => {
    if (receipt.threadId !== request.threadId) return
    const { entries, lastAdmissionOrder } = await readPending()
    const pending = entries.find(
      (entry) =>
        entry.admissionOrder === selectedOrder &&
        isSamePending(entry, binding, request),
    )
    if (signal?.aborted) return
    if (!pending) return 'changed' as const
    const currentOrder = await readWorkspaceReceiptAdmissionOrder()
    if (signal?.aborted) return
    if (
      pending.admissionOrder >= currentOrder &&
      !(await rememberHarnessWorkspaceReceipt(
        binding,
        receipt,
        pending.request.workspaceId,
        pending.admissionOrder,
      ))
    )
      return
    const remaining = entries.filter((entry) => entry !== pending)
    // 最近回执已保留最大序号时，空会话槽可以安全清理。
    if (
      remaining.length === 0 &&
      lastAdmissionOrder <= Math.max(currentOrder, pending.admissionOrder)
    )
      await storage.removeItem(pendingKey)
    else
      await storage.setItem(pendingKey, {
        entries: remaining,
        lastAdmissionOrder,
      })
    return 'confirmed' as const
  })
}
