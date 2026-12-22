import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  AGENT_DISCOVERY_CHANGED,
  AGENT_LIST_CHANGED,
  type AgentDiscoveryChanged,
  AgentDiscoveryChangedNotificationSchema,
  type AgentDiscoveryState,
  type AgentListChanged,
  AgentListChangedNotificationSchema,
  type AgentListParams,
  type AgentListWatchResult,
} from '@browseros/harness-protocol/app/agent'
import type { JsonRpcMessage } from '@browseros/harness-protocol/rpc/messages'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import {
  createChangeDelivery,
  subscriptionCapacityExhausted,
} from './change-delivery'

type WatchControl<State, Hint> = (
  caller: CallerContext,
  params: AgentListParams,
  changed: (hint: Hint) => void,
  options: RuntimeReadOptions,
) => Promise<
  RuntimeResult<{
    readonly data: State
    readonly unsubscribe?: () => void
  }>
>
export type AgentListWatchControl = WatchControl<
  AgentListWatchResult,
  AgentListChanged
>
export type AgentDiscoveryWatchControl = WatchControl<
  AgentDiscoveryState,
  AgentDiscoveryChanged
>

export const listNotification = (params: AgentListChanged) =>
  AgentListChangedNotificationSchema.parse({
    jsonrpc: JSON_RPC_VERSION,
    method: AGENT_LIST_CHANGED,
    params,
  })

export const discoveryNotification = (params: AgentDiscoveryChanged) =>
  AgentDiscoveryChangedNotificationSchema.parse({
    jsonrpc: JSON_RPC_VERSION,
    method: AGENT_DISCOVERY_CHANGED,
    params,
  })

/** 核权、写回执和交付本批唯一的结束提示共用一个名额。 */
export function createAgentListSubscription(
  signal: AbortSignal,
  send: (message: JsonRpcMessage) => Promise<boolean>,
  failConnection: () => void,
) {
  let active: { close(): Promise<void> } | undefined
  return {
    get occupied() {
      return !!active
    },
    async subscribe<State extends { status: string }, Hint extends object>(
      open: WatchControl<State, Hint>,
      notification: (hint: Hint) => JsonRpcMessage,
      caller: CallerContext,
      params: AgentListParams,
      hasCapacity: boolean,
      reply: (result: RuntimeResult<State>) => Promise<boolean>,
    ) {
      if (signal.aborted) return
      if (active || !hasCapacity) {
        await reply(subscriptionCapacityExhausted)
        return
      }
      let detach: (() => void) | undefined
      function release() {
        detach?.()
        detach = undefined
        if (active === binding) active = undefined
      }
      const delivery = createChangeDelivery<Hint>(
        signal,
        async (params) => {
          const sent = await send(notification(params))
          release()
          return sent
        },
        failConnection,
      )
      const binding = {
        close() {
          release()
          return delivery.close()
        },
      }
      active = binding
      let finished = false
      function changed(hint: Hint) {
        if (finished || active !== binding) return
        finished = true
        delivery.changed(hint)
      }
      let armed = false
      try {
        const result = await open(caller, params, changed, { signal })
        if (!result.ok) {
          if (!signal.aborted) await reply(result)
          return
        }
        const { data, unsubscribe } = result.value
        detach = unsubscribe
        if (signal.aborted) return
        if (data.status === 'discovering' && !detach)
          throw new Error('缺少目录发现监听')
        if (
          !(await reply({ ok: true, value: data })) ||
          signal.aborted ||
          data.status !== 'discovering'
        )
          return
        armed = true
        delivery.arm()
      } finally {
        if (!armed) await binding.close()
      }
    },
    async close() {
      await active?.close()
    },
  }
}
