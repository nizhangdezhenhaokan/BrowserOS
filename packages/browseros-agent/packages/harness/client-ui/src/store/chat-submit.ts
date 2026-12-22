import {
  type ChatTurnAdmissionParams,
  type ChatTurnStartParams,
  matchesChatReceipt,
  sameChatRequest,
} from '@browseros/harness-protocol/app/chat-turn'
import { SignedTurnTextSchema } from '@browseros/harness-protocol/app/common'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type { TurnStartResult } from '@browseros/harness-protocol/app/turn'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import { createModelPreset, type PresetReads } from './model-preset'

type Refusal = 'denied' | 'unsupported' | 'conflict'
export type ChatCreateResult = ThreadSnapshot | Refusal | 'unknown'
export type ChatRecord = Readonly<{
  request: ChatTurnAdmissionParams
  receipt: TurnStartResult | null
}>
export type ChatSubmitResult =
  | ChatRecord
  | Refusal
  | 'busy'
  | 'unavailable'
  | 'changed'
  | 'pending'
  | 'not-found'
  | 'dismissed'
export interface ChatSubmitChannel extends PresetReads {
  readonly id: string
  watch(notify: (record: ChatRecord | null | 'unavailable') => void): () => void
  submit(
    params: Omit<ChatTurnStartParams, 'threadId'>,
  ): Promise<ChatSubmitResult>
  verify(request: ChatTurnAdmissionParams): Promise<ChatSubmitResult>
  dismiss(request: ChatTurnAdmissionParams): Promise<ChatSubmitResult>
}
type Block = 'offline' | 'loading' | 'active' | 'updated' | 'more'
type Operation = 'submit' | 'verify' | 'dismiss'
type Notice = Exclude<ChatSubmitResult, ChatRecord> | 'accepted' | null
type View = {
  draft: string
  busy: Operation | null
  pending: ChatTurnAdmissionParams | null
  block: Block | null
  ready: boolean
  notice: Notice
  confirmedSeq: number
}
const initial: View = {
  draft: '',
  busy: null,
  pending: null,
  block: 'offline',
  ready: false,
  notice: null,
  confirmedSeq: 0,
}

/** 每份状态源只随一个原生正文视图生存。重连只重读本地登记，不会执行上一次动作。 */
export function createChatSubmit(threadId: string, changed: () => void) {
  const preset = createModelPreset()
  let view = initial
  const notifier = new Notifier(() => {})
  let channel: ChatSubmitChannel | undefined
  let identity: string | undefined
  let version = 0
  let reason: Block | null = 'offline'
  let unwatch: (() => void) | undefined
  let own: string | undefined
  let generation = 0
  function currentBlock() {
    return channel
      ? (reason ?? (version < view.confirmedSeq ? 'updated' : null))
      : 'offline'
  }
  function publish(patch: Partial<View>) {
    view = { ...view, ...patch }
    view.block = currentBlock()
    notifier.markDirty()
  }
  function receive(
    record: ChatRecord | null | 'unavailable',
    from: 'session' | 'operation',
  ) {
    if (
      record === 'unavailable' ||
      (record &&
        (record.request.threadId !== threadId ||
          (record.receipt &&
            !matchesChatReceipt(record.request, record.receipt))))
    ) {
      publish({ ready: false, notice: 'unavailable' })
      return
    }
    const recovered = view.notice === 'unavailable'
    if (!record) {
      publish({
        ready: true,
        pending: null,
        ...((view.pending || recovered) && { notice: null }),
      })
      return
    }
    const { request, receipt } = record
    if (!receipt) {
      if (request.expectedThroughSeq < view.confirmedSeq) return
      publish({
        ready: true,
        pending: request,
        ...((recovered ||
          !view.pending ||
          !sameChatRequest(request, view.pending)) && {
          notice: 'pending' as const,
        }),
      })
      return
    }
    const mine = own === request.clientRequestId
    if (mine) own = undefined
    // 会话监听可能已读到后继登记。迟到的操作回执只能结清本页原输入。
    if (
      receipt.acceptedSeq < view.confirmedSeq ||
      (from === 'operation' &&
        view.pending &&
        !sameChatRequest(request, view.pending))
    ) {
      if (mine) {
        preset.choose()
        publish({ draft: '' })
      }
      return
    }
    preset.confirm(record, mine)
    publish({
      ready: true,
      pending: null,
      confirmedSeq: receipt.acceptedSeq,
      ...(mine && { draft: '' }),
      ...(recovered && { notice: null }),
      ...((mine || !!view.pending) && { notice: 'accepted' as const }),
    })
  }

  function stopListening() {
    generation++
    unwatch?.()
    unwatch = undefined
  }

  function connect(next: ChatSubmitChannel | undefined) {
    stopListening()
    if (next && identity !== next.id) {
      preset.reset()
      identity = next.id
      own = undefined
      view = initial
    }
    channel = next
    preset.connect(next)
    publish({
      ready: false,
      busy: null,
      ...(view.notice === 'not-found' && { notice: 'pending' as const }),
    })
    if (!next) return
    const captured = generation
    unwatch = next.watch((value) => {
      if (captured === generation) receive(value, 'session')
    })
  }

  async function perform(
    operation: Operation,
    run: () => Promise<ChatSubmitResult>,
  ) {
    const captured = generation
    const original = view.pending
    const requestId = original?.clientRequestId ?? own
    publish({ busy: operation, notice: null })
    let result: ChatSubmitResult
    try {
      result = await run()
    } catch {
      result = 'unavailable'
    }
    if (captured !== generation) return
    publish({ busy: null })
    if (typeof result !== 'string') {
      receive(result, 'operation')
      if (
        result.receipt &&
        view.ready &&
        result.receipt.acceptedSeq === view.confirmedSeq &&
        !view.pending
      ) {
        publish({ notice: 'accepted' })
        changed()
      }
      return
    }
    // 旧核对或拒绝不能改变另一面板刚写入的登记。
    if (
      view.pending &&
      (view.pending.clientRequestId !== requestId ||
        (original && !sameChatRequest(original, view.pending)))
    )
      return
    if (operation === 'verify' && !view.pending) return
    if (
      operation === 'submit' &&
      preset.getSnapshot().staged &&
      (result === 'conflict' || result === 'denied' || result === 'unsupported')
    )
      preset.invalidate()
    if (result === 'dismissed') {
      own = undefined
      publish({ pending: null })
    }
    if (result === 'unavailable') {
      // 本地锁或登记不可用时，必须先重读，不能落回可发送状态。
      stopListening()
      publish({ ready: false, notice: result })
      return
    }
    if (result === 'changed' || result === 'busy' || result === 'pending') {
      // 未知结果需重新核对本地登记。无法读取登记时保持禁止发送。
      connect(channel)
    }
    publish({ notice: result })
  }

  return {
    preset,
    subscribe: (notify: () => void) => notifier.subscribe(notify),
    getSnapshot: () => view,
    sync(
      next: ChatSubmitChannel | undefined,
      throughSeq: number,
      block: Block | null,
    ) {
      if (next !== channel) connect(next)
      version = throughSeq
      reason = block
      if (view.block !== currentBlock()) publish({})
    },
    reset() {
      preset.reset()
      stopListening()
      channel = undefined
      identity = undefined
      own = undefined
      version = 0
      reason = 'offline'
      view = initial
      notifier.markDirty()
    },
    edit(draft: string) {
      if (view.busy || view.pending || !view.ready) return
      own = undefined
      // 受控输入需同步通知，避免 React 用旧值回写输入框和光标。
      view = { ...view, draft, notice: null }
      notifier.notifyNow()
    },
    submit() {
      const { staged, blocked } = preset.getSnapshot()
      if (blocked) return
      const target = channel
      if (
        !target ||
        view.busy ||
        view.pending ||
        view.block ||
        !view.ready ||
        !version ||
        version < view.confirmedSeq ||
        !SignedTurnTextSchema.safeParse(view.draft).success
      )
        return
      const params = {
        clientRequestId: crypto.randomUUID(),
        expectedThroughSeq: version,
        ...(staged && { selection: staged }),
        text: view.draft,
      }
      own = params.clientRequestId
      return perform('submit', () => target.submit(params))
    },
    verify() {
      const target = channel
      const request = view.pending
      if (
        !target ||
        view.busy ||
        !view.ready ||
        !request ||
        view.block === 'offline'
      )
        return
      return perform('verify', () => target.verify(request))
    },
    dismiss(clientRequestId: string) {
      const target = channel
      const request = view.pending
      if (
        !target ||
        view.busy ||
        !view.ready ||
        view.block === 'offline' ||
        !request ||
        view.notice !== 'not-found' ||
        request.clientRequestId !== clientRequestId
      )
        return
      return perform('dismiss', () => target.dismiss(request))
    },
    reload() {
      if (channel && !view.busy) connect(channel)
    },
  }
}

export type ChatSubmit = ReturnType<typeof createChatSubmit>
