import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  PluginActions,
  PluginPending,
} from '@browseros/harness-client-ui/services'
import {
  type PluginMutation,
  PluginMutationSchema,
  type PluginReceipt,
} from '@browseros/harness-protocol/app/plugins'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { storage } from '@wxt-dev/storage'
import type { z } from 'zod'
import type { ModelDirectoryClient } from './harness-model-list'
import {
  type HarnessReceiptBinding,
  harnessReceiptBindingSchema,
  watchSessionRecords,
} from './harness-session-receipt'

const record = harnessReceiptBindingSchema.extend({
  command: PluginMutationSchema,
})
type Pending = z.infer<typeof record>
const unavailable = '暂时无法核对设置，请重新连接。'
const busy = '另一面板已处理或正在核对，请刷新。'
const unknown = '未收到确认，只可核对原请求。'
function verified(receipt: PluginReceipt, command: PluginMutation) {
  return (
    receipt.revision === command.expectedRevision + 1 &&
    JSON.stringify(PluginMutationSchema.parse(receipt.request)) ===
      JSON.stringify(command)
  )
}
function refused(error: unknown) {
  if (!(error instanceof JsonRpcResponseError)) return false
  const code = HarnessErrorDataSchema.safeParse(error.data).data?.code
  return (
    !!code &&
    [
      'PERMISSION_DENIED',
      'STALE_RESOURCE',
      'RESOURCE_EXHAUSTED',
      'REQUEST_ID_CONFLICT',
      'CAPABILITY_UNSUPPORTED',
    ].includes(code)
  )
}

/** 同一主体的设置写入共用一把锁。待核对记录先于发送，断线或换代后仅允许重新读取原请求。 */
export function pluginActions(
  client: ModelDirectoryClient,
  connected: AbortSignal,
  binding: HarnessReceiptBinding,
): PluginActions {
  const { profileId, subjectId } = binding
  const key =
    `session:harness.plugins.v1.${JSON.stringify([profileId, subjectId])}` as const
  let missing: string | undefined
  async function read() {
    const value = await storage.getItem<unknown>(key)
    if (value == null) return null
    const original = record.parse(value)
    if (original.profileId !== profileId || original.subjectId !== subjectId)
      throw new Error('原设置身份不符')
    return original
  }
  async function locked(
    request: AbortSignal,
    run: (previous: Pending | null, signal: AbortSignal) => Promise<string>,
    wait = false,
  ) {
    const signal = AbortSignal.any([
      connected,
      request,
      AbortSignal.timeout(10000),
    ])
    try {
      signal.throwIfAborted()
      return await navigator.locks.request(
        key,
        wait ? { signal } : { ifAvailable: true },
        async (lock) => {
          if (!lock) return busy
          const previous = await read()
          signal.throwIfAborted()
          return run(previous, signal)
        },
      )
    } catch {
      return unavailable
    }
  }
  return {
    watch(notify) {
      return watchSessionRecords(
        key,
        async (): Promise<PluginPending> => {
          try {
            return (await read())?.command.clientRequestId ?? null
          } catch {
            return 'blocked'
          }
        },
        notify,
      ).unwatch
    },
    change(change, request) {
      return locked(request, async (previous, signal) => {
        if (previous) return busy
        const command = PluginMutationSchema.parse({
          ...change,
          clientRequestId: crypto.randomUUID(),
        })
        await storage.setItem(key, record.parse({ ...binding, command }))
        try {
          signal.throwIfAborted()
          const receipt =
            'slot' in command
              ? await client.request('ui/presentation/set', command, { signal })
              : await client.request('plugins/enabled/set', command, { signal })
          signal.throwIfAborted()
          if (!verified(receipt, command)) return unknown
          await storage.removeItem(key)
          return `设置已写入修订 ${receipt.revision}。就绪状态以插件目录为准。`
        } catch (error) {
          if (!signal.aborted && refused(error)) {
            await storage.removeItem(key)
            return '原版本、授权或设置已变化，请核对最新目录。'
          }
          return unknown
        }
      })
    },
    check(id, request, dismiss = false) {
      return locked(
        request,
        async (previous, signal) => {
          const command = previous?.command
          if (!command || command.clientRequestId !== id) return busy
          const { receipt } = await client.request(
            'plugins/mutation/read',
            command,
            { signal },
          )
          signal.throwIfAborted()
          if (!receipt) {
            if (dismiss && id === missing) {
              await storage.removeItem(key)
              missing = undefined
              return '仅移除了本地记录。请核对当前设置。'
            }
            missing = id
            return '尚未查到持久回执。原请求可能仍在处理。'
          }
          if (!verified(receipt, command)) return unknown
          missing = undefined
          await storage.removeItem(key)
          return `已核对原设置回执，修订 ${receipt.revision}。当前实况以目录为准。`
        },
        true,
      )
    },
    canDismiss: (id) => id === missing,
  }
}
