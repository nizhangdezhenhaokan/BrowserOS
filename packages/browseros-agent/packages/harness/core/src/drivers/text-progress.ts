import type {
  DriverEvent,
  DriverExecutionTarget,
  DriverResult,
  DriverRun,
} from '@browseros/harness-core-api/execution-driver'
import {
  captureExecution,
  capturePrincipal,
  identity,
} from '../access/execution-data'

/** 当前实例的取消键覆盖 Host、主体及完整实际执行。 */
export function executionKey(target: DriverExecutionTarget): string {
  const { profileId, subjectId } = capturePrincipal(target.principal)
  const { threadId, turnId, agentInstanceId } = captureExecution(
    target.execution,
  )
  return JSON.stringify([
    identity(target.hostEpoch),
    profileId,
    subjectId,
    threadId,
    turnId,
    agentInstanceId,
  ])
}

/** 每次最多缓冲一批助手进展及终态。下一次拉取确认上一事件已处理。 */
export function driverEvents(signal: AbortSignal, abandon: () => void) {
  type Read = IteratorResult<DriverEvent>
  const eof = { done: true, value: undefined } as const
  const queued: DriverEvent[] = []
  let waiter: ReturnType<typeof Promise.withResolvers<Read>> | undefined
  let accepted: ReturnType<typeof Promise.withResolvers<void>> | undefined
  let iterated = false
  let closed = false

  function flush() {
    if (!waiter) return
    const event = queued.shift()
    if (!event && !closed) return
    const read = waiter
    waiter = undefined
    read.resolve(event ? { done: false, value: event } : eof)
  }

  const events: DriverRun['events'] = Object.freeze({
    [Symbol.asyncIterator](): AsyncIterator<DriverEvent> {
      if (iterated) throw new Error('本轮 Driver 事件只允许一个消费者')
      iterated = true
      return {
        async next() {
          if (waiter) throw new Error('本轮 Driver 已有待读取项')
          if (queued.length === 0) accepted?.resolve()
          const event = queued.shift()
          if (event) return { done: false, value: event }
          if (closed) return eof
          waiter = Promise.withResolvers<Read>()
          return waiter.promise
        },
        async return() {
          if (!closed) abandon()
          closed = true
          queued.length = 0
          accepted?.resolve()
          flush()
          return eof
        },
      }
    },
  })
  return {
    events,
    async publish(batch: readonly DriverEvent[]) {
      if (closed || signal.aborted) return
      const receipt = Promise.withResolvers<void>()
      accepted = receipt
      // 只解除进展背压。正在运行的模型和工具仍由原监督句柄等待。
      const onAbort = () => receipt.resolve()
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        queued.push(...batch)
        flush()
        await receipt.promise
      } finally {
        signal.removeEventListener('abort', onAbort)
        accepted = undefined
      }
    },
    settle(result: DriverResult) {
      if (closed) return
      queued.push({ type: 'settled', result })
      closed = true
      flush()
    },
  }
}

/** 每个模型步骤共享一张助手卡，避免把工具参数或推理片段发布为正文。 */
export function assistantProgress(
  publish: ReturnType<typeof driverEvents>['publish'],
  nextItemId: () => string,
  signal: AbortSignal,
) {
  let itemId: string | undefined
  async function append(text: string) {
    if (!text || signal.aborted) return
    if (itemId === undefined) {
      itemId = identity(nextItemId())
      await publish([{ type: 'assistant/started', itemId }])
    }
    // 限制单条持久增量；已配对的 UTF-16 代理项保留在同一段。
    for (let start = 0; start < text.length && !signal.aborted; ) {
      let end = Math.min(start + 2048, text.length)
      if (
        end < text.length &&
        /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) &&
        /[\uDC00-\uDFFF]/.test(text.charAt(end))
      )
        end--
      const delta = text.slice(start, end)
      await publish([{ type: 'assistant/text-delta', itemId, delta }])
      start = end
    }
  }
  return {
    append,
    async complete(text: string) {
      // Core 将最终正文与已经提交到这张卡的增量逐字核对。
      if (itemId !== undefined && !signal.aborted)
        await publish([
          {
            type: 'assistant/settled',
            itemId,
            message: { type: 'assistant_message', status: 'completed', text },
          },
        ])
    },
  }
}
