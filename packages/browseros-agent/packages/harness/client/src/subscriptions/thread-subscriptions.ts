import {
  THREAD_SUBSCRIBE_METHOD,
  THREAD_UNSUBSCRIBE_METHOD,
  type ThreadEventParams,
  type ThreadSubscribeParams,
  ThreadSubscribeParamsSchema,
  type ThreadSubscribeResult,
  type ThreadUnsubscribeParams,
} from '@browseros/harness-protocol/app/event-stream'
import type { HistoryReadResult } from '@browseros/harness-protocol/app/history'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import type { HarnessLifecycleEvent } from '@browseros/harness-protocol/events/lifecycle'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
} from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { type createRpcRequests, JsonRpcResponseError } from '../rpc/requests'
import { createThreadReads } from '../services/thread-reads'
import { createEventCursor } from './event-cursor'

export interface ThreadEventConsumer {
  /** 成功返回表示视图已应用该事实。 */
  readonly applyEvent: (event: HarnessLifecycleEvent) => void | Promise<void>
  /** 可选的恢复入口，须先完整安装已读取的历史视图。 */
  readonly installHistory?: (history: HistoryReadResult) => void | Promise<void>
}

interface SubscriptionConnection {
  readonly initialization: InitializeResult
  readonly rpc: ReturnType<typeof createRpcRequests>
  readonly signal: AbortSignal
}

interface Subscription {
  readonly threadId: string
  readonly owner: InitializeResult['session']
  readonly consumer: ThreadEventConsumer
  readonly retirement: AbortController
  cursor: ReturnType<typeof createEventCursor>
  binding?: Binding
  restoreError?: JsonRpcResponseError
}

interface Binding {
  readonly subscription: Subscription
  readonly connection: SubscriptionConnection
  readonly result: ThreadSubscribeResult
  readonly queue: ThreadEventParams[]
}

function expiredBoundary(reason: unknown): number | undefined {
  if (
    !(reason instanceof JsonRpcResponseError) ||
    reason.code !== HARNESS_RPC_ERROR_CODE
  )
    return
  const data = HarnessErrorDataSchema.safeParse(reason.data)
  if (data.success && data.data.code === HARNESS_ERROR_CODES.CURSOR_EXPIRED)
    return data.data.snapshotThroughSeq
}

async function waitForApplication(
  task: Promise<void> | undefined,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  if (!task) return
  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    await Promise.race([task, aborted])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

/** 分开维护调用方希望继续观察的 Thread 与每条连接上的订阅绑定。 */
export function createThreadSubscriptions(
  readyConnection: () => SubscriptionConnection,
  failConnection: (connection: SubscriptionConnection, reason: unknown) => void,
  maxQueuedEvents: number,
) {
  const desired = new Map<string, Subscription>()
  const bindings = new Map<string, Binding>()
  const seenIds = new WeakMap<SubscriptionConnection, Set<string>>()
  const changing = new Map<
    string,
    { connection: SubscriptionConnection; settled: Promise<void> }
  >()
  const applying = new Map<string, Promise<void>>()

  function detach(binding: Binding) {
    if (bindings.get(binding.result.subscriptionId) === binding)
      bindings.delete(binding.result.subscriptionId)
    if (binding.subscription.binding === binding)
      delete binding.subscription.binding
    binding.queue.length = 0
  }

  function trackApplication(threadId: string, task: Promise<void>) {
    const settled = task
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        applying.delete(threadId)
        const next = desired.get(threadId)?.binding
        if (next?.queue.length) pump(next)
      })
    applying.set(threadId, settled)
  }

  function pump(binding: Binding) {
    const { subscription, connection, queue } = binding
    const { threadId } = subscription
    if (applying.has(threadId)) return
    const isCurrent = () =>
      subscription.binding === binding && !connection.signal.aborted
    // 每个 Thread 一个应用任务，跨绑定也不会同时修改同一视图。
    const task = Promise.resolve()
      .then(async () => {
        while (isCurrent()) {
          const delivery = queue.shift()
          if (!delivery) return
          await subscription.cursor.apply(delivery, isCurrent)
        }
      })
      .catch((reason: unknown) => {
        // 回调等待期间可能已退订或换绑，只有当前绑定能因应用失败断开连接。
        if (isCurrent()) failConnection(connection, reason)
      })
    trackApplication(threadId, task)
  }

  function receive(
    connection: SubscriptionConnection,
    delivery: ThreadEventParams,
  ) {
    const binding = bindings.get(delivery.subscriptionId)
    if (
      !binding ||
      binding.connection !== connection ||
      connection.signal.aborted
    )
      return
    const { event } = delivery
    if (
      event.threadId !== binding.result.threadId ||
      event.profileId !== binding.result.profileId
    )
      throw new Error('Harness 订阅事件的 Profile 或 Thread 不匹配')
    if (binding.queue.length >= maxQueuedEvents)
      throw new Error('Harness 订阅待应用队列已满')
    binding.queue.push(delivery)
    pump(binding)
  }

  async function change<T>(
    connection: SubscriptionConnection,
    threadId: string,
    work: () => Promise<T>,
    { afterPending = false } = {},
  ): Promise<T> {
    const pending = changing.get(threadId)
    if (pending && !pending.connection.signal.aborted && !afterPending)
      throw new Error('Harness Thread 已有正在处理的订阅变更')
    const { promise: settled, resolve } = Promise.withResolvers<void>()
    const operation = { connection, settled }
    changing.set(threadId, operation)
    try {
      // 已取得绑定的退订跟在同代变更之后，保持服务端操作次序。
      if (pending?.connection === connection) await pending.settled
      return await work()
    } finally {
      if (changing.get(threadId) === operation) changing.delete(threadId)
      resolve()
    }
  }

  async function releaseBinding(
    connection: SubscriptionConnection,
    { threadId, subscriptionId }: ThreadUnsubscribeParams,
  ) {
    try {
      const result = await connection.rpc.request(THREAD_UNSUBSCRIBE_METHOD, {
        threadId,
        subscriptionId,
      })
      if (
        result.threadId !== threadId ||
        result.subscriptionId !== subscriptionId
      )
        throw new Error('Harness 退订响应与目标绑定不匹配')
    } catch (reason) {
      failConnection(connection, reason)
      throw reason
    }
  }

  async function attach(
    connection: SubscriptionConnection,
    subscription: Subscription,
  ) {
    const { threadId, owner, cursor, retirement } = subscription
    const afterSeq = cursor.appliedSeq
    let discarded = false
    const result = await connection.rpc.request(
      THREAD_SUBSCRIBE_METHOD,
      { threadId, afterSeq },
      {
        onResult(result) {
          let ids = seenIds.get(connection)
          if (!ids) {
            ids = new Set()
            seenIds.set(connection, ids)
          }
          if (
            result.threadId !== threadId ||
            result.profileId !== owner.profileId ||
            result.afterSeq !== afterSeq ||
            ids.has(result.subscriptionId)
          )
            throw new Error('Harness 订阅响应与当前连接或请求边界不匹配')
          connection.signal.throwIfAborted()
          ids.add(result.subscriptionId)
          // 在途订阅仍须接收回包以释放服务端分配的 ID，退订后跳过本地安装。
          if (retirement.signal.aborted) {
            discarded = true
            return
          }
          // 必须在处理下一条通知前安装新绑定。失败响应保留原绑定。
          const previous = desired.get(threadId)?.binding
          if (previous) detach(previous)
          const binding: Binding = {
            subscription,
            connection,
            result,
            queue: [],
          }
          bindings.set(result.subscriptionId, binding)
          subscription.binding = binding
          delete subscription.restoreError
          desired.set(threadId, subscription)
        },
      },
    )
    if (discarded) await releaseBinding(connection, result)
  }

  function cursorFor(
    subscription: Pick<Subscription, 'owner' | 'threadId' | 'consumer'>,
    afterSeq: number,
  ) {
    return createEventCursor({
      profileId: subscription.owner.profileId,
      threadId: subscription.threadId,
      afterSeq,
      applyEvent: subscription.consumer.applyEvent,
    })
  }

  async function subscribeThread(
    input: ThreadSubscribeParams,
    consumer: ThreadEventConsumer,
  ) {
    const connection = readyConnection()
    const { threadId, afterSeq } = ThreadSubscribeParamsSchema.parse(input)
    const owner = connection.initialization.session
    const options = { threadId, owner, consumer }
    const previous = desired.get(threadId)
    // 同一视图换绑时保留事实记录，让旧回调成功后提交到新绑定共用的游标。
    const cursor =
      previous &&
      previous.owner.profileId === owner.profileId &&
      previous.owner.subjectId === owner.subjectId &&
      previous.consumer.applyEvent === consumer.applyEvent &&
      afterSeq <= previous.cursor.appliedSeq
        ? previous.cursor
        : cursorFor(options, afterSeq)
    const subscription: Subscription = {
      ...options,
      cursor,
      retirement: new AbortController(),
    }
    await change(connection, threadId, () => attach(connection, subscription))
    return {
      get binding(): ThreadSubscribeResult | undefined {
        const result = subscription.binding?.result
        return result && { ...result }
      },
      get appliedSeq() {
        return subscription.cursor.appliedSeq
      },
      /** 最近一次订阅恢复的 RPC 错误，换绑成功后清除。 */
      get restoreError() {
        return subscription.restoreError
      },
      unsubscribe: () => unsubscribe(subscription),
    }
  }

  async function unsubscribe(subscription: Subscription) {
    const { threadId, binding, retirement } = subscription
    if (desired.get(threadId) !== subscription) return
    // 先撤销本地恢复意图，服务端清理按当前或迟到的精确绑定执行。
    desired.delete(threadId)
    retirement.abort()
    if (!binding) return
    detach(binding)
    const { connection, result } = binding
    await change(
      connection,
      threadId,
      () => releaseBinding(connection, result),
      {
        afterPending: true,
      },
    )
  }

  async function restoreOne(
    connection: SubscriptionConnection,
    subscription: Subscription,
  ) {
    const { threadId, consumer, retirement } = subscription
    const signal = AbortSignal.any([connection.signal, retirement.signal])
    await waitForApplication(applying.get(threadId), signal)
    signal.throwIfAborted()
    if (desired.get(threadId) !== subscription || subscription.binding) return
    try {
      await attach(connection, subscription)
      return
    } catch (reason) {
      signal.throwIfAborted()
      const throughSeq = expiredBoundary(reason)
      const { installHistory } = consumer
      if (throughSeq === undefined || !installHistory) throw reason
      if (throughSeq < subscription.cursor.appliedSeq)
        throw new Error('Harness 恢复快照早于已应用游标', { cause: reason })
      const reads = createThreadReads(() => connection)
      const history = await reads.readHistory(
        { threadId, throughSeq },
        { signal: retirement.signal },
      )
      const installing = Promise.resolve().then(async () => {
        signal.throwIfAborted()
        await installHistory(history)
        subscription.cursor = cursorFor(subscription, throughSeq)
      })
      trackApplication(threadId, installing)
      await waitForApplication(installing, signal)
      signal.throwIfAborted()
      await attach(connection, subscription)
    }
  }

  async function restore(connection: SubscriptionConnection) {
    const { profileId, subjectId } = connection.initialization.session
    for (const subscription of [...desired.values()]) {
      connection.signal.throwIfAborted()
      const { threadId, owner } = subscription
      if (desired.get(threadId) !== subscription) continue
      if (owner.profileId !== profileId || owner.subjectId !== subjectId) {
        desired.delete(threadId)
        continue
      }
      if (subscription.binding?.connection === connection) continue
      try {
        await change(connection, threadId, () =>
          restoreOne(connection, subscription),
        )
      } catch (reason) {
        connection.signal.throwIfAborted()
        const { signal } = subscription.retirement
        if (signal.aborted && reason === signal.reason) continue
        if (!(reason instanceof JsonRpcResponseError)) throw reason
        if (desired.get(threadId) !== subscription) continue
        // 服务端的请求错误留在对应句柄，继续恢复其他 Thread。
        subscription.restoreError = reason
      }
    }
  }

  return {
    receive,
    subscribeThread,
    restore,
    disconnect(connection: SubscriptionConnection) {
      for (const binding of bindings.values()) {
        if (binding.connection === connection) detach(binding)
      }
    },
    close() {
      for (const binding of bindings.values()) detach(binding)
      desired.clear()
    },
  }
}
