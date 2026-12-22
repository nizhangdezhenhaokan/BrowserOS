import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  createChangeDelivery,
  subscriptionCapacityExhausted,
} from './change-delivery'

export type RootWatch<Params, Hint> = (
  params: Params,
  changed: (hint: Hint) => void,
  fail: () => void,
  options: RuntimeReadOptions,
) => Promise<RuntimeResult<{ close(): Promise<void> } | null>>

/** 从 Browser 原根委派观察提取。每类每连接只允许一个在途或已启用的绑定。 */
export function createRootSubscription<Params, Hint extends object, Receipt>(
  signal: AbortSignal,
  failConnection: () => void,
  send: (hint: Hint, watchId?: string) => Promise<boolean>,
  receipt: (watching: boolean, watchId?: string) => Receipt,
  terminal: (hint: Hint) => boolean,
) {
  let active:
    | {
        params: Params
        watchId: string | undefined
        close(): Promise<void>
      }
    | undefined

  return {
    get occupied() {
      return !!active
    },
    async subscribe(
      open: RootWatch<Params, Hint>,
      params: Params,
      hasCapacity: boolean,
      reply: (result: RuntimeResult<Receipt>) => Promise<boolean>,
      releasable = false,
    ) {
      if (signal.aborted) return
      if (active || !hasCapacity) {
        await reply(subscriptionCapacityExhausted)
        return
      }

      let handle: { close(): Promise<void> } | undefined
      let releasing: Promise<void> | undefined
      function release() {
        if (handle) {
          releasing = handle.close()
          handle = undefined
        }
        return releasing
      }
      const delivery = createChangeDelivery<Hint>(
        signal,
        async (hint) => {
          const sent = await send(hint, binding.watchId)
          if (terminal(hint)) {
            await release()
            if (active === binding) active = undefined
          }
          return sent
        },
        failConnection,
      )
      const binding = {
        params,
        watchId: undefined as string | undefined,
        async close() {
          await Promise.all([delivery.close(), release()])
        },
      }
      active = binding
      let armed = false
      let ended = false
      function changed(hint: Hint) {
        if (active !== binding || ended || signal.aborted) return
        ended = terminal(hint)
        delivery.changed(hint)
      }
      function failed() {
        if (active === binding && !ended) failConnection()
      }
      try {
        const result = await open(params, changed, failed, {
          signal,
        })
        if (result.ok && result.value) handle = result.value
        if (signal.aborted) return
        if (!result.ok) {
          await reply(result)
          return
        }
        if (handle && releasable) binding.watchId = crypto.randomUUID()
        const value = receipt(!!handle, binding.watchId)
        if (
          !(await reply({ ok: true, value })) ||
          signal.aborted ||
          !handle ||
          active !== binding
        )
          return
        armed = true
        delivery.arm()
      } finally {
        // 断开时刚准备完的句柄也在本次请求排空前归还。
        if (!armed) {
          await binding.close()
          if (active === binding) active = undefined
        }
      }
    },
    /** 等本实例的最后一次写出和 Host 监听都已退出，才允许下一次绑定。 */
    async unwatch(watchId: string, matches: (params: Params) => boolean) {
      const binding = active
      if (!binding || binding.watchId !== watchId || !matches(binding.params))
        return { status: 'not_found' } as const
      binding.watchId = undefined
      await binding.close()
      if (active === binding) active = undefined
      return { status: 'unsubscribed' } as const
    },
    async close() {
      await active?.close()
      active = undefined
    },
  }
}
