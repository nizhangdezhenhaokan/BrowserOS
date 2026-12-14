import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  RuntimeEventStream,
  RuntimeFacade,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  THREAD_EVENT_METHOD,
  type ThreadEventNotification,
  ThreadEventNotificationSchema,
  type ThreadSubscribeParams,
  type ThreadSubscribeResult,
  type ThreadUnsubscribeParams,
  type ThreadUnsubscribeResult,
} from '@browseros/harness-protocol/app/event-stream'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'

interface Binding {
  readonly id: string
  readonly stream: RuntimeEventStream
  task?: Promise<void>
}

interface SubscriptionOptions {
  readonly caller: Extract<CallerContext, { type: 'connection' }>
  readonly signal: AbortSignal
  readonly limit: () => number
  readonly open: RuntimeFacade['openThreadEvents']
  readonly send: (message: ThreadEventNotification) => Promise<boolean>
  readonly failConnection: () => void
}

/** 仅持有当前连接的订阅身份，持久游标与授权由 Core 提供。 */
export function createThreadSubscriptions({
  caller,
  signal,
  limit,
  open,
  send,
  failConnection,
}: SubscriptionOptions) {
  const bindings = new Map<string, Binding>()
  const pending = new Set<string>()
  const retiring = new Map<string, Promise<void>>()

  function occupied() {
    return new Set([...bindings.keys(), ...pending, ...retiring.keys()])
  }

  function retire(threadId: string, binding: Binding) {
    if (bindings.get(threadId) === binding) bindings.delete(threadId)
    // dispose 唤醒迭代，等待传送任务确认退出；不把原任务留在后台。
    const cleanup = Promise.resolve()
      .then(() => binding.stream.dispose())
      .then(() => binding.task)
    const done = Promise.all([retiring.get(threadId), cleanup]).then(() => {})
    retiring.set(threadId, done)
    void done.then(() => {
      if (retiring.get(threadId) === done) retiring.delete(threadId)
    }, failConnection)
    return done
  }

  async function deliver(threadId: string, binding: Binding) {
    const { boundary } = binding.stream
    let afterSeq = boundary.afterSeq
    let failed = true
    try {
      for await (const entry of binding.stream.events) {
        if (signal.aborted || bindings.get(threadId) !== binding) return
        if (!entry.ok) break
        const notification = ThreadEventNotificationSchema.parse({
          jsonrpc: JSON_RPC_VERSION,
          method: THREAD_EVENT_METHOD,
          params: { ...entry.value, subscriptionId: binding.id },
        })
        const { event } = notification.params
        if (
          event.threadId !== threadId ||
          event.profileId !== boundary.profileId ||
          notification.params.afterSeq !== afterSeq
        )
          throw new Error('事件投递超出订阅绑定或接续边界')
        if (!(await send(notification))) return
        afterSeq = event.seq
      }
    } catch {
      // 流失败与游标恢复走连接关闭，协议通知只发布真实事实。
    } finally {
      if (bindings.get(threadId) !== binding || signal.aborted) failed = false
      if (failed) failConnection()
    }
  }

  return {
    occupiedCount: () => occupied().size,
    async subscribe(
      params: ThreadSubscribeParams,
      reply: (result: RuntimeResult<ThreadSubscribeResult>) => Promise<boolean>,
    ) {
      const { threadId, afterSeq } = params
      const existing = occupied()
      if (
        pending.has(threadId) ||
        retiring.has(threadId) ||
        (!existing.has(threadId) && existing.size >= limit())
      ) {
        await reply({
          ok: false,
          error: {
            message: 'Subscription capacity exhausted',
            data: {
              code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
              retryable: true,
              threadId,
            },
          },
        })
        return
      }
      pending.add(threadId)
      let prepared: RuntimeEventStream | undefined
      try {
        const result = await open(caller, params, { signal })
        if (result.ok) prepared = result.value
        if (signal.aborted) return
        if (!result.ok) {
          await reply(result)
          return
        }
        const stream = result.value
        const { boundary } = stream
        if (
          stream.hostEpoch !== caller.hostEpoch ||
          boundary.profileId !== caller.session.profileId ||
          boundary.threadId !== threadId ||
          boundary.afterSeq !== afterSeq
        )
          throw new Error('事件源返回了不匹配的订阅绑定')

        const binding: Binding = { id: crypto.randomUUID(), stream }
        const previous = bindings.get(threadId)
        if (previous) void retire(threadId, previous)
        // 成功响应先进入同一发送序列，然后才移交新绑定并启动通知。
        if (
          !(await reply({
            ok: true,
            value: {
              ...boundary,
              status: 'subscribed',
              subscriptionId: binding.id,
            },
          })) ||
          signal.aborted
        )
          return
        bindings.set(threadId, binding)
        prepared = undefined
        binding.task = deliver(threadId, binding)
      } finally {
        try {
          await prepared?.dispose()
        } finally {
          pending.delete(threadId)
        }
      }
    },

    async unsubscribe({
      threadId,
      subscriptionId,
    }: ThreadUnsubscribeParams): Promise<ThreadUnsubscribeResult> {
      const binding = bindings.get(threadId)
      const matched = binding?.id === subscriptionId
      if (matched) await retire(threadId, binding)
      return {
        threadId,
        subscriptionId,
        status: matched ? 'unsubscribed' : 'not_found',
      }
    },

    async close() {
      for (const [threadId, binding] of bindings) retire(threadId, binding)
      await Promise.all(retiring.values())
    },
  }
}
