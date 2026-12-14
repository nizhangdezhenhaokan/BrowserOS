import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  WORKSPACE_READ_GRANT_CHANGED,
  WorkspaceReadGrantChangedNotificationSchema,
  type WorkspaceReadGrantWatchResult,
} from '@browseros/harness-protocol/app/workspace-read'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'

const changed = WorkspaceReadGrantChangedNotificationSchema.parse({
  jsonrpc: JSON_RPC_VERSION,
  method: WORKSPACE_READ_GRANT_CHANGED,
})
const watching = { ok: true, value: { status: 'watching' } } as const

/** 每条已授权连接只占一个监听名额，在发送期间合并变化。 */
export function createWorkspaceGrantSubscription({
  signal,
  send,
}: {
  readonly signal: AbortSignal
  readonly send: (notification: typeof changed) => Promise<boolean>
}) {
  let unsubscribe: (() => void) | undefined
  let armed = false
  let dirty = false
  let delivery: Promise<void> | undefined

  function flush() {
    if (!armed || delivery || signal.aborted) return
    delivery = Promise.resolve()
      .then(async () => {
        while (armed && dirty && !signal.aborted) {
          dirty = false
          if (!(await send(changed))) return
        }
      })
      .finally(() => {
        delivery = undefined
        if (dirty) flush()
      })
  }

  function detach() {
    armed = false
    dirty = false
    unsubscribe?.()
    unsubscribe = undefined
  }

  return {
    get occupied() {
      return unsubscribe !== undefined
    },
    async subscribe(
      observe: (onChange: () => void) => () => void,
      hasCapacity: boolean,
      reply: (
        result: RuntimeResult<WorkspaceReadGrantWatchResult>,
      ) => Promise<boolean>,
    ) {
      if (signal.aborted) return
      if (unsubscribe) {
        await reply(watching)
        return
      }
      if (!hasCapacity) {
        await reply({
          ok: false,
          error: {
            message: 'Subscription capacity exhausted',
            data: {
              code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
              retryable: true,
            },
          },
        })
        return
      }

      // 先监听，再发送启用回执。回执写出前只记待发提示。
      unsubscribe = observe(() => {
        dirty = true
        flush()
      })
      try {
        if (!(await reply(watching)) || signal.aborted) return
        armed = true
        if (dirty) flush()
      } finally {
        if (!armed) detach()
      }
    },
    async close() {
      detach()
      await delivery
    },
  }
}
