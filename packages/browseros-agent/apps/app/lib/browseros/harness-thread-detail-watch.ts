import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import { JSON_RPC_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { createBrowserOSHarnessClient } from './harness-connection'
import { unsupportedHarnessCapability } from './harness-subscription'

type Message = HarnessServerNotification
type Release = (watchId: string, signal: AbortSignal) => Promise<unknown>

type DetailWatch<T extends { watchId?: string }> = {
  open(signal: AbortSignal): Promise<T>
  release: Release
  ready(receipt: T | undefined): void
  changed(message: Message, watchId: string): void
}

/** 观察连接的第二个名额。先排空旧实例，后换绑；收起时仍等候在途的启用回执以精确归还。 */
export function createThreadDetailSlot(
  connected: AbortSignal,
  reconnect: () => void,
) {
  let tail = Promise.resolve()
  let notify: ((message: Message) => void) | undefined
  const deadline = () =>
    AbortSignal.any([connected, AbortSignal.timeout(10_000)])
  async function open<T extends { watchId?: string }>(watch: DetailWatch<T>) {
    try {
      return await watch.open(deadline())
    } catch (error) {
      if (connected.aborted) return
      // 旧 Host 拒绝可释放参数，不能退回到只能靠断开才能释放的旧订阅。
      if (
        unsupportedHarnessCapability(error) ||
        (error instanceof JsonRpcResponseError &&
          error.code === JSON_RPC_ERROR_CODES.INVALID_PARAMS)
      )
        return
      if (!(error instanceof JsonRpcResponseError)) reconnect()
      throw error
    }
  }

  async function hold<T extends { watchId?: string }>(
    lifetime: AbortSignal,
    watch: DetailWatch<T>,
  ) {
    const signal = AbortSignal.any([connected, lifetime])
    if (signal.aborted) return
    let receipt: T | undefined
    let early: Message | undefined
    notify = (message) => {
      if (signal.aborted) return
      if (!receipt) early = message
      else if (receipt.watchId) watch.changed(message, receipt.watchId)
    }
    try {
      receipt = await open(watch)
      if (signal.aborted) return
      watch.ready(receipt)
      if (!receipt?.watchId || signal.aborted) return
      if (early) watch.changed(early, receipt.watchId)
      if (!signal.aborted)
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        )
    } finally {
      notify = undefined
      if (receipt?.watchId && !connected.aborted) {
        try {
          await watch.release(receipt.watchId, deadline())
        } catch {
          // 无法证明名额已经归还，只能废弃本连接，禁止在不确定的名额上再次订阅。
          if (!connected.aborted) reconnect()
        }
      }
    }
  }
  return {
    notify(message: Message) {
      notify?.(message)
    },
    reconnect,
    run<T extends { watchId?: string }>(
      lifetime: AbortSignal,
      watch: DetailWatch<T>,
    ) {
      const next = tail.then(() => hold(lifetime, watch))
      tail = next.catch(() => {})
      return next
    },
  }
}
export type ThreadDetailSlot = ReturnType<typeof createThreadDetailSlot>

export type ThreadDetailConnection = {
  slot: ThreadDetailSlot
  client: Pick<ReturnType<typeof createBrowserOSHarnessClient>, 'request'>
}
