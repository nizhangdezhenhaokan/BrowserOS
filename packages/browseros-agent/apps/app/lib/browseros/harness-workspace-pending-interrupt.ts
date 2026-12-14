import {
  isTerminalTurnStatus,
  type TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
import {
  type RecentHarnessWorkspaceReceipt,
  recentHarnessWorkspaceReceiptSchema,
  watchWorkspaceSessionRecords,
  withWorkspaceSessionLock,
} from './harness-workspace-receipt'

const pendingKey = 'session:harness.workspace.pending-interrupt'
const pendingSchema = z.strictObject({
  attemptId: z.uuid(),
  target: recentHarnessWorkspaceReceiptSchema,
  hiddenFromList: z.literal(true).optional(),
})
const pendingRegistrySchema = z.strictObject({ entries: z.array(z.unknown()) })

export type PendingHarnessWorkspaceInterrupt = z.infer<typeof pendingSchema>

function targetKey({
  hostEpoch,
  profileId,
  subjectId,
  receipt,
}: RecentHarnessWorkspaceReceipt) {
  return JSON.stringify([
    hostEpoch,
    profileId,
    subjectId,
    receipt.threadId,
    receipt.turnId,
    receipt.acceptedSeq,
  ])
}

async function readStoredInterrupts() {
  const raw = await storage.getItem<unknown>(pendingKey)
  const registry = pendingRegistrySchema.safeParse(raw)
  // 旧会话槽是一条记录。按最近登记顺序保留有效项，坏项不影响其他 Turn。
  const candidates = registry.success ? registry.data.entries : [raw]
  const byTarget = new Map<string, PendingHarnessWorkspaceInterrupt>()
  const attemptIds = new Set<string>()
  for (const value of candidates) {
    const parsed = pendingSchema.safeParse(value)
    if (!parsed.success || attemptIds.has(parsed.data.attemptId)) continue
    const pending = parsed.data
    const key = targetKey(pending.target)
    if (byTarget.has(key)) continue
    byTarget.set(key, pending)
    attemptIds.add(pending.attemptId)
  }
  return [...byTarget.values()]
}

/** 锁只覆盖同一槽的比较与登记。占用时交还原尝试，管道请求始终在锁外。 */
export function reservePendingHarnessWorkspaceInterrupt(
  candidate: PendingHarnessWorkspaceInterrupt,
  checkedAttemptId: string | undefined,
  signal: AbortSignal,
) {
  return withWorkspaceSessionLock(pendingKey, async () => {
    const entries = await readStoredInterrupts()
    signal.throwIfAborted()
    const previous = entries.find((pending) =>
      matchesHarnessWorkspaceInterrupt(pending, candidate.target),
    )
    if (previous && previous.attemptId !== checkedAttemptId) return previous
    await storage.setItem(pendingKey, {
      entries: [
        pendingSchema.parse(candidate),
        ...entries.filter((pending) => pending !== previous),
      ],
    })
    return null
  })
}

export async function readPendingHarnessWorkspaceInterrupts(): Promise<
  readonly PendingHarnessWorkspaceInterrupt[]
> {
  try {
    return await readStoredInterrupts()
  } catch {
    return []
  }
}

export function watchPendingHarnessWorkspaceInterrupts(
  onChange: (entries: readonly PendingHarnessWorkspaceInterrupt[]) => void,
) {
  return watchWorkspaceSessionRecords(
    pendingKey,
    // 保留上一次有效观测，存储读失败不能当成其他页已清理尝试。
    () => readStoredInterrupts().catch(() => undefined),
    (entries) => {
      if (entries !== undefined) onChange(entries)
    },
  )
}

export function matchesHarnessWorkspaceInterrupt(
  { target }: PendingHarnessWorkspaceInterrupt,
  saved: RecentHarnessWorkspaceReceipt,
) {
  return targetKey(target) === targetKey(saved)
}

function matchesPendingHarnessWorkspaceInterrupt(
  stored: PendingHarnessWorkspaceInterrupt,
  selected: PendingHarnessWorkspaceInterrupt,
) {
  return (
    stored.attemptId === selected.attemptId &&
    matchesHarnessWorkspaceInterrupt(stored, selected.target)
  )
}

/** 在原登记位置切换显示状态，保留尝试的防重和只读核对能力。 */
export function setPendingHarnessWorkspaceInterruptHidden(
  selected: PendingHarnessWorkspaceInterrupt,
  hidden: boolean,
) {
  return withWorkspaceSessionLock(pendingKey, async () => {
    const entries = await readStoredInterrupts()
    const pending = entries.find((stored) =>
      matchesPendingHarnessWorkspaceInterrupt(stored, selected),
    )
    if (!pending) return false
    const { hiddenFromList, ...entry } = pending
    if (Boolean(hiddenFromList) === hidden) return true
    const updated = hidden ? { ...entry, hiddenFromList: true } : entry
    await storage.setItem(pendingKey, {
      entries: entries.map((stored) => (stored === pending ? updated : stored)),
    })
    return true
  })
}

/** 同一 Turn 的后续点击也有独立 ID，旧连接只能清理自己的记录。 */
export function clearPendingHarnessWorkspaceInterrupt(
  pending: PendingHarnessWorkspaceInterrupt,
  signal: AbortSignal,
) {
  return withWorkspaceSessionLock(pendingKey, async () => {
    const entries = await readStoredInterrupts()
    if (signal.aborted) return
    const remaining = entries.filter(
      (stored) => !matchesPendingHarnessWorkspaceInterrupt(stored, pending),
    )
    if (remaining.length === entries.length) return
    if (remaining.length === 0) await storage.removeItem(pendingKey)
    else await storage.setItem(pendingKey, { entries: remaining })
  })
}

export function isWorkspaceInterruptSettled(status: TurnStatus) {
  return status === 'cancelling' || isTerminalTurnStatus(status)
}
