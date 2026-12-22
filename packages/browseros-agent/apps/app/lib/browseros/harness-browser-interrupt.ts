import {
  acceptsTaskSnapshot,
  type createTurnInterrupt,
  type ReadBrowserTurn,
  type TaskSnapshot,
} from '@browseros/harness-client-ui/browser-progress'
import { TurnInterruptResultSchema } from '@browseros/harness-protocol/app/turn'
import {
  browserInterrupts,
  type PendingBrowserInterrupt,
} from './harness-browser-pending-interrupt'
import type { BrowserTurnTarget } from './harness-browser-receipt'
import {
  type BrowserTurnClient,
  readHarnessBrowserTurnStatus,
  withOriginalBrowserConnection,
} from './harness-browser-turn'
import {
  interruptTargetKey,
  isDefinitivelyRejectedInterrupt,
  isInterruptSettled,
} from './harness-session-interrupt'
import { sameHarnessReceiptBinding } from './harness-session-receipt'

export type BrowserInterrupts = ReturnType<typeof createTurnInterrupt>
type OnActive = NonNullable<Awaited<ReturnType<ReadBrowserTurn>>['onActive']>
type Settle = Parameters<OnActive>[1]

// 进度可借 Browser 观察连接，历史只能借当前面板本代已认证的连接。
export type InterruptConnection = <T>(
  saved: BrowserTurnTarget,
  lifetime: AbortSignal,
  request: (
    client: Pick<BrowserTurnClient, 'interrupt'>,
    signal: AbortSignal,
    eligible?: AbortSignal,
  ) => Promise<T>,
) => Promise<T>

function browserInterruptTarget({ receipt, purpose }: BrowserTurnTarget) {
  const { threadId, turnId, acceptedSeq } = receipt
  return {
    key: JSON.stringify([threadId, turnId, acceptedSeq]),
    turnId,
    ...(purpose && { purpose }),
  }
}

/** 只在原连接身份复核后登记。已送出的请求丢失回复时，保留本次尝试。 */
async function submit(
  attempt: PendingBrowserInterrupt,
  checkedAttemptId: string | undefined,
  lifetime: AbortSignal,
  settle: Settle,
  borrow: InterruptConnection,
) {
  const { target: saved, throughSeq } = attempt
  const { receipt } = saved
  let reserved = false
  let sent = false
  try {
    const outcome = await borrow(
      saved,
      lifetime,
      async (client, signal, eligible) => {
        // 等待会话锁时也可能换轮。发送前复查按钮资格，发送后只受连接和视图寿命约束。
        const beforeSend = eligible
          ? AbortSignal.any([signal, eligible])
          : signal
        const existing = await browserInterrupts.reserve(
          attempt,
          checkedAttemptId,
          beforeSend,
        )
        if (existing === undefined || existing === 'settled')
          return 'unregistered' as const
        if (existing) return 'unconfirmed' as const
        reserved = true
        beforeSend.throwIfAborted()
        sent = true
        const result = TurnInterruptResultSchema.parse(
          await client.interrupt(receipt, signal),
        )
        if (
          result.threadId !== receipt.threadId ||
          result.turnId !== receipt.turnId ||
          result.throughSeq <= throughSeq
        )
          throw new Error('Unexpected Browser interrupt result')
        return result
      },
    )
    if (typeof outcome === 'string') return outcome
    await browserInterrupts.clear(attempt, lifetime)
    if (!lifetime.aborted)
      settle({ status: outcome.status, throughSeq: outcome.throughSeq })
    return 'accepted' as const
  } catch (error) {
    if (sent && !isDefinitivelyRejectedInterrupt(error))
      return 'unconfirmed' as const
    if (reserved && (sent || !checkedAttemptId))
      await browserInterrupts.clear(attempt)
    return sent ? ('denied' as const) : ('unavailable' as const)
  }
}

/** 同一原根任务正在发送时，另一页即使刚核对到运行中也不能排队重发。
 * 此锁按原任务即时试取，独立于会话存储的短锁。不同任务和只读核对不等待它。 */
async function submitBrowserInterrupt(
  attempt: PendingBrowserInterrupt,
  checkedAttemptId: string | undefined,
  signal: AbortSignal,
  settle: Settle,
  borrow: InterruptConnection = withOriginalBrowserConnection,
) {
  const key = `harness.browser.interrupt:${interruptTargetKey(attempt.target)}`
  try {
    return await navigator.locks.request(
      key,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return 'unconfirmed' as const
        return submit(attempt, checkedAttemptId, signal, settle, borrow)
      },
    )
  } catch {
    return 'unregistered' as const
  }
}

export function watchBrowserInterrupts(
  controls: BrowserInterrupts,
  identity: BrowserTurnTarget,
  select: (pending: PendingBrowserInterrupt) => Promise<void>,
  // 目录和历史每次只展开一个已核验的原执行，绝不显示同一主体的其他任务。
  original?: InterruptConnection,
) {
  let current: { key: string; snapshot: TaskSnapshot } | undefined
  let shown: { key: string; clearHint: () => void } | undefined
  const records = browserInterrupts.watch((entries) => {
    const matching = entries.filter((item) =>
      original
        ? browserInterrupts.matches(item, identity)
        : sameHarnessReceiptBinding(identity, item.target),
    )
    if (
      shown &&
      matching.some(
        (item) => browserInterruptTarget(item.target).key === shown?.key,
      )
    )
      shown.clearHint()
    controls.restore(
      matching.map((entry) => ({
        ...browserInterruptTarget(entry.target),
        attemptId: entry.attemptId,
        hidden: false,
        check: () => select(entry),
      })),
    )
  })

  function bind(
    saved: BrowserTurnTarget,
    snapshot: TaskSnapshot,
    checkedAttemptId?: string,
  ): OnActive {
    const task = browserInterruptTarget(saved)
    return (signal, settle, clearHint, view = signal) => {
      if (signal.aborted) return
      shown = { key: task.key, clearHint }
      signal.addEventListener(
        'abort',
        () => {
          if (shown?.clearHint === clearHint) shown = undefined
        },
        { once: true },
      )
      controls.present(
        {
          ...task,
          checkedAttemptId,
          async stop() {
            // 同页先撤下旧审批按钮，换票期间的迟到点击不能同时答复。
            clearHint()
            const pending = {
              attemptId: crypto.randomUUID(),
              target: saved,
              throughSeq: snapshot.throughSeq,
            }
            const result = await submitBrowserInterrupt(
              pending,
              checkedAttemptId,
              view,
              (next) => {
                if (
                  current?.key === task.key &&
                  !acceptsTaskSnapshot(current.snapshot, next)
                )
                  return
                current = { key: task.key, snapshot: next }
                settle(next)
              },
              original,
            )
            await records.refresh()
            return result
          },
        },
        signal,
        view,
      )
    }
  }

  return {
    bind,
    minimum(saved: BrowserTurnTarget) {
      return current?.key === browserInterruptTarget(saved).key
        ? current.snapshot.throughSeq
        : saved.receipt.acceptedSeq
    },
    remember(saved: BrowserTurnTarget, snapshot: TaskSnapshot) {
      const { key } = browserInterruptTarget(saved)
      if (
        current?.key === key &&
        !acceptsTaskSnapshot(current.snapshot, snapshot)
      )
        throw new Error('Stale Browser Turn status')
      current = { key, snapshot }
    },
    refresh: records.refresh,
    unwatch() {
      records.unwatch()
      controls.reset()
    },
  }
}

export type BrowserInterruptWatch = ReturnType<typeof watchBrowserInterrupts>

async function pendingFor(saved: BrowserTurnTarget) {
  const entries = await browserInterrupts.readStoredInterrupts()
  return entries.find((item) => browserInterrupts.matches(item, saved))
}

export async function readPendingInterrupt(
  saved: BrowserTurnTarget,
  selected?: PendingBrowserInterrupt,
) {
  const pending = await pendingFor(saved).catch(() => undefined)
  if (
    selected &&
    (!pending || !browserInterrupts.matchesAttempt(pending, selected))
  )
    throw new Error('Browser interrupt attempt changed')
  return pending
}

/** 点击水位上的“运行中”仍可能在等待取消。只有更晚的持久状态才能结清。 */
export function checkInterruptWatermark(
  pending: PendingBrowserInterrupt | undefined,
  { status, throughSeq }: TaskSnapshot,
) {
  const settled = isInterruptSettled(status)
  if (
    pending &&
    (throughSeq < pending.throughSeq ||
      (settled && throughSeq === pending.throughSeq))
  )
    throw new Error('Stale Browser interrupt check')
  return settled
}

/** 普通刷新不解锁再次取消。核对只消费点击时的尝试，不清理新尝试或改查最近任务。 */
export async function readBrowserProgress(
  client: Pick<BrowserTurnClient, 'readApproval'>,
  saved: BrowserTurnTarget,
  lifetime: AbortSignal,
  watch?: BrowserInterruptWatch,
  initial?: { selected?: PendingBrowserInterrupt },
) {
  const selected = initial?.selected
  const pending = watch && (await readPendingInterrupt(saved, selected))
  lifetime.throwIfAborted()
  const result = await readHarnessBrowserTurnStatus(client, saved, lifetime)
  const {
    turn: { status },
    throughSeq,
  } = result.snapshot
  const snapshot = { status, throughSeq }
  const settled = checkInterruptWatermark(pending, snapshot)
  lifetime.throwIfAborted()
  watch?.remember(saved, snapshot)
  // 只在用户主动查看或核对时结清原尝试。自动终态不能抢先移除在途回执。
  if (initial && pending && settled) {
    await browserInterrupts.clear(pending, lifetime)
    await watch?.refresh()
  }
  if (!watch || settled) return { ...result, onActive: undefined }
  const latest = await pendingFor(saved).catch(() => undefined)
  lifetime.throwIfAborted()
  if (throughSeq < watch.minimum(saved))
    throw new Error('Stale Browser Turn status')
  const checked =
    selected && latest && browserInterrupts.matchesAttempt(latest, selected)
  const changed = pending?.attemptId !== latest?.attemptId
  return {
    snapshot: result.snapshot,
    pendingApproval: pending || latest ? null : result.pendingApproval,
    onActive:
      changed || (latest && !checked)
        ? undefined
        : watch.bind(saved, snapshot, selected?.attemptId),
  }
}
