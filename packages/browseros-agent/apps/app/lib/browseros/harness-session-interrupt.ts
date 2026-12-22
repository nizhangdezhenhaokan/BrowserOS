import { JsonRpcResponseError } from '@browseros/harness-client/client'
import {
  isTerminalTurnStatus,
  type TurnStartResult,
  type TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
import {
  type HarnessReceiptBinding,
  watchSessionRecords,
  withSessionLock,
} from './harness-session-receipt'

type Target = HarnessReceiptBinding & {
  receipt: Pick<TurnStartResult, 'threadId' | 'turnId' | 'acceptedSeq'>
}
type Attempt = { attemptId: string; target: Target }
const pendingRegistrySchema = z.strictObject({ entries: z.array(z.unknown()) })

export function interruptTargetKey({
  hostEpoch,
  profileId,
  subjectId,
  receipt,
}: Target) {
  return JSON.stringify([
    hostEpoch,
    profileId,
    subjectId,
    receipt.threadId,
    receipt.turnId,
    receipt.acceptedSeq,
  ])
}

export function isInterruptSettled(status: TurnStatus) {
  return status === 'cancelling' || isTerminalTurnStatus(status)
}

/** 只有明确拒绝时，才可在未取得 Turn 快照的情况下确认取消未被接受。 */
export function isDefinitivelyRejectedInterrupt(error: unknown) {
  const data = error instanceof JsonRpcResponseError ? error.data : undefined
  return (
    data !== null &&
    typeof data === 'object' &&
    'code' in data &&
    (data.code === HARNESS_ERROR_CODES.STALE_RESOURCE ||
      data.code === HARNESS_ERROR_CODES.PERMISSION_DENIED)
  )
}

/** 一类任务一个会话槽，共用按原接纳登记、精确替换和清理的规则。 */
export function createSessionInterruptRegistry<T extends Attempt>(
  pendingKey: `session:${string}`,
  pendingSchema: z.ZodType<T>,
) {
  async function readStoredInterrupts() {
    const raw = await storage.getItem<unknown>(pendingKey)
    const registry = pendingRegistrySchema.safeParse(raw)
    // 旧会话槽是一条记录。按最近登记顺序保留有效项，坏项不影响其他 Turn。
    const candidates = registry.success ? registry.data.entries : [raw]
    const byTarget = new Map<string, T>()
    const attemptIds = new Set<string>()
    for (const value of candidates) {
      const parsed = pendingSchema.safeParse(value)
      if (!parsed.success || attemptIds.has(parsed.data.attemptId)) continue
      const pending = parsed.data
      const key = interruptTargetKey(pending.target)
      if (byTarget.has(key)) continue
      byTarget.set(key, pending)
      attemptIds.add(pending.attemptId)
    }
    return [...byTarget.values()]
  }

  /** 锁只覆盖同一槽的比较与登记。占用时交还原尝试，管道请求始终在锁外。 */
  function reserve(
    candidate: T,
    checkedAttemptId: string | undefined,
    signal: AbortSignal,
  ) {
    // 视图退出时撤销排队，及时释放本次发送持有的原任务锁。已取得锁后再查一次信号。
    return withSessionLock(
      pendingKey,
      async () => {
        const entries = await readStoredInterrupts()
        signal.throwIfAborted()
        const previous = entries.find((pending) =>
          matches(pending, candidate.target),
        )
        // 再次取消只替换核对过的原尝试。另一页已结清时，旧点击不能成为初次取消。
        if (checkedAttemptId && !previous) return 'settled' as const
        if (previous && previous.attemptId !== checkedAttemptId) return previous
        await storage.setItem(pendingKey, {
          entries: [
            pendingSchema.parse(candidate),
            ...entries.filter((pending) => pending !== previous),
          ],
        })
        return null
      },
      signal,
    )
  }

  async function read(): Promise<readonly T[]> {
    try {
      return await readStoredInterrupts()
    } catch {
      return []
    }
  }

  function watch(onChange: (entries: readonly T[]) => void) {
    return watchSessionRecords(
      pendingKey,
      // 保留上一次有效观测，存储读失败不能当成其他页已清理尝试。
      () => readStoredInterrupts().catch(() => undefined),
      (entries) => {
        if (entries !== undefined) onChange(entries)
      },
    )
  }

  function matches({ target }: T, saved: Target) {
    return interruptTargetKey(target) === interruptTargetKey(saved)
  }

  function matchesAttempt(stored: T, selected: T) {
    return (
      stored.attemptId === selected.attemptId &&
      matches(stored, selected.target)
    )
  }

  /** 同一 Turn 的后续点击也有独立 ID，旧连接只能清理自己的记录。 */
  function clear(pending: T, signal?: AbortSignal) {
    return withSessionLock(
      pendingKey,
      async () => {
        const entries = await readStoredInterrupts()
        if (signal?.aborted) return
        const remaining = entries.filter(
          (stored) => !matchesAttempt(stored, pending),
        )
        if (remaining.length === entries.length) return
        if (remaining.length === 0) await storage.removeItem(pendingKey)
        else await storage.setItem(pendingKey, { entries: remaining })
      },
      signal,
    )
  }

  return {
    read,
    readStoredInterrupts,
    reserve,
    watch,
    matches,
    matchesAttempt,
    clear,
  }
}
