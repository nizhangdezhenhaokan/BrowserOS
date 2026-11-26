import { isDeepStrictEqual } from 'node:util'
import type { createToolExecutionLedger } from '@browseros/harness-core/persistence/tool-execution-ledger'
import {
  captureApprovalDecision,
  type ToolExecutorDependencies,
} from '@browseros/harness-core/tools/tool-executor'
import {
  ApprovalRespondParamsSchema,
  type PendingApproval,
  PendingApprovalSchema,
} from '@browseros/harness-protocol/app/approval'

export type ToolApprovalLedger = Pick<
  ReturnType<typeof createToolExecutionLedger>,
  'readApproval' | 'respondApproval'
>

/** 可信 Host 按已认证的 Profile 和 Thread 路由，回调同步完成通知入队。 */
export type NotifyToolApproval = (
  pending: Readonly<PendingApproval>,
) => undefined

type ApprovalTarget = Pick<
  PendingApproval,
  'approvalId' | 'threadId' | 'turnId' | 'invocationId'
>

function matches(pending: ApprovalTarget, target: ApprovalTarget) {
  return (
    pending.approvalId === target.approvalId &&
    pending.threadId === target.threadId &&
    pending.turnId === target.turnId &&
    pending.invocationId === target.invocationId
  )
}

/** 等待表只持有唤醒句柄。所有决定仍经 SQLite 鉴权读取。 */
export function createToolApprovalWaiter(
  ledger: ToolApprovalLedger,
  now: () => number,
  notify: NotifyToolApproval,
) {
  const waiters = new Map<
    string,
    {
      readonly pending: Readonly<PendingApproval>
      wake: ReturnType<typeof Promise.withResolvers<void>>
    }
  >()
  const readApproval = ledger.readApproval.bind(ledger)
  const respond = ledger.respondApproval.bind(ledger)

  const waitForApproval: ToolExecutorDependencies['waitForApproval'] = async (
    input,
    signal,
    caller,
  ) => {
    const pending = Object.freeze(PendingApprovalSchema.parse(input))
    const { invocationId } = pending
    if (
      signal.aborted ||
      caller.principal.profileId !== pending.profileId ||
      waiters.has(invocationId)
    )
      return null

    const waiter = { pending, wake: Promise.withResolvers<void>() }
    const onAbort = () => waiter.wake.resolve()
    waiters.set(invocationId, waiter)
    signal.addEventListener('abort', onAbort, { once: true })
    let published = false
    try {
      while (!signal.aborted && now() < pending.expiresAt) {
        const record = await readApproval({ caller, invocationId, signal })
        const at = now()
        if (
          signal.aborted ||
          !Number.isSafeInteger(at) ||
          at >= pending.expiresAt ||
          !record ||
          record.closed !== null ||
          record.consumption !== null ||
          !isDeepStrictEqual(record.request, pending)
        )
          return null
        if (record.decision !== null)
          return captureApprovalDecision(record.decision, pending, at) ?? null
        if (!published) {
          published = true
          const publication: unknown = notify(pending)
          if (publication !== undefined) {
            // 观察误传的 Promise，等待表无需持有通知端的异步任务。
            try {
              Promise.prototype.then.call(publication, undefined, () => {})
            } catch {
              // 普通值和 thenable 同样违反同步入队契约。
            }
            return null
          }
        }
        await waiter.wake.promise
        // 在开始下一次读取前更换唤醒句柄，读取期间提交的答复不会丢失。
        waiter.wake = Promise.withResolvers<void>()
      }
      return null
    } catch {
      return null
    } finally {
      signal.removeEventListener('abort', onAbort)
      waiters.delete(invocationId)
    }
  }

  const respondApproval: ToolApprovalLedger['respondApproval'] = async (
    caller,
    input,
    signal,
    onRejected,
  ) => {
    const params = ApprovalRespondParamsSchema.parse(input)
    const profileId =
      caller.type === 'internal'
        ? caller.principal.profileId
        : caller.session.profileId
    const result = await respond(caller, params, signal, onRejected)
    const waiter = waiters.get(params.invocationId)
    if (
      waiter &&
      waiter.pending.profileId === profileId &&
      matches(waiter.pending, params) &&
      (result.status === 'indeterminate' ||
        (result.value && matches(waiter.pending, result.value)))
    ) {
      // 提交确认丢失也只唤醒原查询。账本结果及已提交批次原样返回。
      waiter.wake.resolve()
    }
    return result
  }

  return Object.freeze({
    waitForApproval,
    approvals: Object.freeze({ readApproval, respondApproval }),
  })
}
