import type { TurnStartResult } from '@browseros/harness-protocol/app/turn'
import {
  type WorkspaceReadStartParams,
  WorkspaceReadStartParamsSchema,
} from '@browseros/harness-protocol/app/workspace-read'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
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

function requestIdentity({
  hostEpoch,
  profileId,
  subjectId,
  request: { threadId, clientRequestId },
}: z.infer<typeof pendingSchema>) {
  return JSON.stringify([
    hostEpoch,
    profileId,
    subjectId,
    threadId,
    clientRequestId,
  ])
}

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
  // 逐项校验，新格式中一个损坏项不能让其他原请求消失。
  const valid = registry.data.entries.flatMap((value) => {
    const parsed = pendingEntrySchema.safeParse(value)
    return parsed.success ? [parsed.data] : []
  })
  const seen = new Set<string>()
  const entries = valid
    .sort((left, right) => right.admissionOrder - left.admissionOrder)
    .filter((entry) => {
      const identity = requestIdentity(entry)
      if (seen.has(identity)) return false
      seen.add(identity)
      return true
    })
  return {
    entries,
    lastAdmissionOrder: Math.max(
      registry.data.lastAdmissionOrder ?? 0,
      entries[0]?.admissionOrder ?? 0,
    ),
  }
}

/** 待核对记录仅提供线索，使用者须先核对当前签名连接。 */
export async function readPendingHarnessWorkspaceAdmissions(): Promise<
  readonly PendingHarnessWorkspaceAdmission[]
> {
  try {
    return (await readPending()).entries
  } catch {
    return []
  }
}

export function watchPendingHarnessWorkspaceAdmissions(
  onChange: (entries: readonly PendingHarnessWorkspaceAdmission[]) => void,
) {
  // 接纳列表由原 storage 通知驱动，调用方只需释放监听。
  return watchWorkspaceSessionRecords(
    pendingKey,
    readPendingHarnessWorkspaceAdmissions,
    onChange,
  ).unwatch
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
  const entries = await readPendingHarnessWorkspaceAdmissions()
  return entries.find(
    (entry) =>
      (selectedOrder === undefined || entry.admissionOrder === selectedOrder) &&
      isSamePending(entry, binding, request),
  )
}

/** 只移除用户选中的会话记录，空列表仍保留已分配序号。 */
export async function dismissPendingHarnessWorkspaceAdmission(
  selection: PendingHarnessWorkspaceAdmission,
) {
  return withWorkspaceSessionLock(pendingKey, async () => {
    const { entries, lastAdmissionOrder } = await readPending()
    const pending = entries.find((entry) =>
      matchesPendingWorkspaceAdmission(entry, selection),
    )
    if (!pending) return false
    await storage.setItem(pendingKey, {
      entries: entries.filter((entry) => entry !== pending),
      lastAdmissionOrder,
    })
    return true
  })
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
    if (!pending || signal?.aborted) return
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
  })
}
