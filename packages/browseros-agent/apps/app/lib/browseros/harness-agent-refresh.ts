import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  AgentDiscoveryActions,
  AgentListSnapshot,
  AgentRefreshTarget,
} from '@browseros/harness-client-ui/agent-list'
import {
  type AgentDiscoveryReceipt,
  AgentDiscoveryRefreshParamsSchema,
  type AgentDiscoveryState,
} from '@browseros/harness-protocol/app/agent'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import type { createBrowserOSHarnessClient } from './harness-connection'
import { captureHarnessReceiptBinding } from './harness-session-receipt'

const channelName = 'browseros.harness.expert-discovery'

/** 同一扩展的其他视图只获得旧批次失效提示。无常驻 Host 连接或本地目录副本。 */
export const subscribeAgentRefresh: AgentDiscoveryActions['subscribe'] = (
  invalidate,
) => {
  try {
    const channel = new BroadcastChannel(channelName)
    channel.onmessage = ({ data }) => {
      const result = AgentDiscoveryRefreshParamsSchema.safeParse(data)
      if (result.success) invalidate(result.data.afterDiscoveryId)
    }
    return () => channel.close()
  } catch {
    // 无跨页消息能力时，重新展开和手动刷新仍读取 Host 快照。
    return () => {}
  }
}

export function invalidateAgentDiscovery(afterDiscoveryId: string) {
  try {
    const channel = new BroadcastChannel(channelName)
    try {
      channel.postMessage({ afterDiscoveryId })
    } finally {
      channel.close()
    }
  } catch {
    // 发送失败不改变 Host 回执，也不重新提交。
  }
}

/** 只在首次握手发一次。回执丢失后用已知前驱核对，禁止重发网络操作。 */
export function createAgentOperation<R extends AgentDiscoveryReceipt>(
  target: AgentRefreshTarget,
  send: (
    client: ReturnType<typeof createBrowserOSHarnessClient>,
    signal: AbortSignal,
  ) => Promise<R>,
  verify?: {
    matches(receipt: R): boolean
    confirm(
      state: AgentDiscoveryState,
      snapshot: AgentListSnapshot,
      confirmed: boolean,
    ): AgentListSnapshot['confirmation']
  },
) {
  const { scope, afterDiscoveryId } = target
  let sent = false
  let stale = false
  let receipt: R | undefined
  return {
    async submit(
      client: ReturnType<typeof createBrowserOSHarnessClient>,
      connection: InitializeResult,
      signal: AbortSignal,
    ) {
      if (sent) return
      if (
        scope !== JSON.stringify(captureHarnessReceiptBinding(connection)) ||
        !connection.capabilities.transport.subscriptions
      )
        throw new Error('专家发现身份或能力已变更')
      signal.throwIfAborted()
      sent = true
      try {
        receipt = await send(client, signal)
      } catch (error) {
        if (error instanceof JsonRpcResponseError) {
          const code = HarnessErrorDataSchema.safeParse(error.data).data?.code
          stale = code === HARNESS_ERROR_CODES.STALE_RESOURCE
          if (!stale && code !== HARNESS_ERROR_CODES.RESULT_INDETERMINATE)
            throw error
        }
        // 已写出但未确认的请求只能按原批次查询。其他面板也可接管等待。
        invalidateAgentDiscovery(afterDiscoveryId)
        return
      }
      if (
        receipt.previousDiscoveryId !== afterDiscoveryId ||
        (verify && !verify.matches(receipt))
      )
        throw new Error('重新发现回执与原批次不符')
      invalidateAgentDiscovery(afterDiscoveryId)
    },
    confirm(
      current: AgentDiscoveryState | undefined,
      snapshot: AgentListSnapshot,
    ): AgentListSnapshot['confirmation'] {
      if (snapshot.scope !== scope || stale) return 'superseded'
      if (!current || current.discoveryId === afterDiscoveryId)
        return verify ? 'setting-unconfirmed' : 'unconfirmed'
      if (current.previousDiscoveryId !== afterDiscoveryId) return 'superseded'
      if (receipt && receipt.discoveryId !== current.discoveryId)
        throw new Error('重新发现批次不符')
      if (verify) return verify.confirm(current, snapshot, !!receipt)
      return current.status === 'ready' ? 'completed' : undefined
    },
  } as const
}

export function createAgentRefresh(target: AgentRefreshTarget) {
  return createAgentOperation(target, (client, signal) =>
    client.request(
      'agent/discovery/refresh',
      { afterDiscoveryId: target.afterDiscoveryId },
      { signal },
    ),
  )
}
