import {
  type EventsReadResult,
  EventsReadResultSchema,
  type ThreadEventParams,
} from '@browseros/harness-protocol/app/event-stream'
import {
  type ThreadEventCursor,
  ThreadEventCursorSchema,
} from '@browseros/harness-protocol/events/envelope'
import {
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'

interface EventCursorOptions {
  readonly profileId: string
  readonly threadId: string
  /** 调用方已安装的视图边界。 */
  readonly afterSeq: ThreadEventCursor
  readonly applyEvent: (event: HarnessLifecycleEvent) => void | Promise<void>
}

async function digestEvent(event: HarnessLifecycleEvent): Promise<Uint8Array> {
  // 对象键顺序不影响事实内容，数组元素顺序仍参与比较。
  const json = JSON.stringify(event, (_, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
      return value
    const entries = Object.entries(value)
    entries.sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )
    return Object.fromEntries(entries)
  })
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(json),
  )
  return new Uint8Array(digest)
}

/** 为一个已认证 Thread 记录成功应用的事实和已应用游标。 */
export function createEventCursor({
  profileId,
  threadId,
  afterSeq,
  applyEvent,
}: EventCursorOptions) {
  let appliedSeq = ThreadEventCursorSchema.parse(afterSeq)
  let applying = false
  const facts = new Map<number, { eventId: string; digest: Uint8Array }>()
  const sequences = new Map<string, number>()

  function checkScope(
    actual: Pick<HarnessLifecycleEvent, 'profileId' | 'threadId'>,
  ) {
    if (actual.profileId !== profileId || actual.threadId !== threadId)
      throw new Error('Harness 事件与游标的 Profile 或 Thread 不匹配')
  }

  async function serial<T>(work: () => Promise<T>): Promise<T> {
    // 订阅层负责排队，本层最多持有一个正在应用的操作。
    if (applying) throw new Error('Harness 游标已有正在应用的事件')
    applying = true
    try {
      return await work()
    } finally {
      applying = false
    }
  }

  async function applyFact(
    previous: ThreadEventCursor,
    event: HarnessLifecycleEvent,
    canApply?: () => boolean,
  ): Promise<'applied' | 'duplicate' | 'skipped'> {
    checkScope(event)
    const { seq, eventId } = event
    if (seq <= previous) throw new Error('Harness 事件必须晚于投递边界')

    const fact = facts.get(seq)
    const knownSeq = sequences.get(eventId)
    if (fact || knownSeq !== undefined) {
      // 重投的上一投递边界可以早于当前游标，先核对已应用事实。
      if (fact?.eventId !== eventId || knownSeq !== seq)
        throw new Error('Harness 事件 seq 与 eventId 身份冲突')
      const digest = await digestEvent(event)
      if (!fact.digest.every((byte, index) => byte === digest[index]))
        throw new Error('Harness 同一事件身份的内容冲突')
      return 'duplicate'
    }

    if (seq <= appliedSeq)
      throw new Error('Harness 已覆盖的事件缺少可核对的事实记录')
    if (previous !== appliedSeq)
      throw new Error('Harness 事件投递边界与已应用游标不接续')

    // 应用前保存事实摘要，避免消费者对事件对象的修改改变去重结果。
    const digest = await digestEvent(event)
    // 摘要等待期间绑定可能失效，在首次调用消费者前核对。
    if (canApply && !canApply()) return 'skipped'
    await applyEvent(event)
    facts.set(seq, { eventId, digest })
    sequences.set(eventId, seq)
    appliedSeq = seq
    return 'applied'
  }

  function apply(
    input: Pick<ThreadEventParams, 'afterSeq' | 'event'>,
    canApply?: () => boolean,
  ) {
    return serial(() =>
      applyFact(
        ThreadEventCursorSchema.parse(input.afterSeq),
        HarnessLifecycleEventSchema.parse(input.event),
        canApply,
      ),
    )
  }

  /** 回放读完末页的固定事件窗口，和实时投递共用事实应用。 */
  function applyWindow(input: EventsReadResult & { nextAfterSeq: null }) {
    return serial(async () => {
      const window = EventsReadResultSchema.parse(input)
      checkScope(window)
      if (window.nextAfterSeq !== null)
        throw new Error('Harness 事件窗口必须读取到末页后才能回放')
      if (window.afterSeq > appliedSeq)
        throw new Error('Harness 事件窗口起点超出已应用游标')

      for (const event of window.events) {
        // 已校验完整窗口的顺序和范围。新事实从当前游标接续，旧事实仍须核对。
        const previous = event.seq > appliedSeq ? appliedSeq : window.afterSeq
        await applyFact(previous, event)
      }
      // 完成窗口可能以空区间结束，全部应用成功后才确认上界。
      appliedSeq = Math.max(appliedSeq, window.throughSeq)
    })
  }

  return {
    get appliedSeq(): ThreadEventCursor {
      return appliedSeq
    },
    apply,
    applyWindow,
  }
}
