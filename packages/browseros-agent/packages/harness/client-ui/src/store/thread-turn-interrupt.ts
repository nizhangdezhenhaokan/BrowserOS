import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import {
  isTerminalTurnStatus,
  matchesThreadTurn,
  type ThreadTurnView,
  type TurnInterruptResult,
} from '@browseros/harness-protocol/app/turn'
import type { BrowserApprovalSource } from './browser-turn-approval'
import type { ThreadExpertTask } from './thread-expert-task'
import type { ThreadTurnDelegation } from './thread-turn-delegation'
import type { ThreadSummaryReader } from './thread-turn-summary'
import type { ThreadWorkspace } from './thread-workspace'
import type { TurnInterruptSource } from './turn-interrupt'

export type InterruptReply = Pick<TurnInterruptResult, 'status' | 'throughSeq'>

/** 响应给出再次核验的最低水位。只有原执行读取才能确定实际状态与时间。 */
export function confirmsInterrupt(reply: InterruptReply, view: ThreadTurnView) {
  if (view.throughSeq < reply.throughSeq) return false
  if (view.status === reply.status) return true
  return (
    reply.status === 'cancelling' &&
    view.throughSeq > reply.throughSeq &&
    (view.status === 'cancelled' || view.status === 'interrupted')
  )
}

type Control = {
  readonly source?: TurnInterruptSource
  readonly expert?: ThreadExpertTask
  readonly workspace?: ThreadWorkspace
  readonly approval?: BrowserApprovalSource
  readonly delegation?: ThreadTurnDelegation
  readonly summary?: ThreadSummaryReader
  update(turn: ThreadTurnView | undefined): void
}

/** Shell 仅把原执行的动作交给展开行，Item 和业务 Slot 拿不到观察连接。 */
export type BindThreadInterrupt = (options: {
  snapshot: ThreadSnapshot
  turn: ThreadTurnView
  signal: AbortSignal
  recheck(signal: AbortSignal): Promise<ThreadTurnView>
  confirmReply(reply: InterruptReply): void
}) => Control | undefined

type Open = { turnId: string; throughSeq: number }
type Entry = { value?: ThreadTurnView; loading: boolean }

/** 审批与停止共用同一个展开目标和连接代。刷新与结算期间保留核对入口，换轮立即撤下旧操作。 */
export function createThreadTurnControls(
  confirmReply: (id: string, reply: InterruptReply) => void,
  recheck: (id: string, signal: AbortSignal) => Promise<ThreadTurnView>,
) {
  let current:
    | {
        turnId: string
        acceptedSeq: number
        owner: AbortController
        control: Control
      }
    | undefined

  function reset() {
    current?.owner.abort()
    current = undefined
  }

  function sync(
    session:
      | { signal: AbortSignal; bindInterrupt?: BindThreadInterrupt }
      | undefined,
    snapshot: ThreadSnapshot | undefined,
    open: Open | undefined,
    entry: Entry | undefined,
  ) {
    if (
      !session?.bindInterrupt ||
      session.signal.aborted ||
      !snapshot ||
      !open ||
      !entry ||
      snapshot.thread.archived
    )
      return reset()
    const { turnId } = open
    if (current?.turnId !== turnId) reset()
    const turn = entry.value
    if (!turn && entry.loading) {
      current?.control.update(undefined)
      return current?.control
    }
    if (
      !turn ||
      !matchesThreadTurn(
        { threadId: snapshot.thread.threadId, ...open },
        turn,
      ) ||
      (current && current.acceptedSeq !== turn.acceptedSeq) ||
      (turnId !== snapshot.activeTurnId && !isTerminalTurnStatus(turn.status))
    )
      return reset()
    if (current) {
      current.control.update(turn)
      return current.control
    }
    const owner = new AbortController()
    const signal = AbortSignal.any([owner.signal, session.signal])
    const control = session.bindInterrupt({
      snapshot,
      turn,
      signal,
      recheck: (request) => recheck(turnId, AbortSignal.any([signal, request])),
      confirmReply(reply) {
        if (!signal.aborted) confirmReply(turnId, reply)
      },
    })
    if (!control) {
      owner.abort()
      return
    }
    current = { owner, control, turnId, acceptedSeq: turn.acceptedSeq }
    return control
  }
  return { reset, sync }
}
