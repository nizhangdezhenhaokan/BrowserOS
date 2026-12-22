import {
  AGENT_DISCOVERY_CHANGED,
  AGENT_LIST_CHANGED,
  type AgentDiscoveryChanged,
  type AgentDiscoveryState,
  type AgentListChanged,
  type AgentListWatchResult,
} from '@browseros/harness-protocol/app/agent'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import type { createBrowserOSHarnessClient } from './harness-connection'
import { unsupportedHarnessCapability } from './harness-subscription'

type Client = ReturnType<typeof createBrowserOSHarnessClient>
type Status = AgentDiscoveryState | AgentListWatchResult
type Changed = AgentDiscoveryChanged | AgentListChanged

export async function subscribeAgentBatch(client: Client, signal: AbortSignal) {
  for (const method of ['agent/discovery/watch', 'agent/list/watch'] as const) {
    try {
      return await client.request(
        method,
        {},
        { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) },
      )
    } catch (error) {
      if (!unsupportedHarnessCapability(error)) throw error
    }
  }
}

/** 上游 Session 的代次隔离。回执前到达的提示仅可结束原连接的同一批次。 */
export function createAgentBatch() {
  const completion = Promise.withResolvers<void>()
  let finished: Changed | undefined
  return {
    receive(frame: HarnessServerNotification) {
      if (
        finished ||
        (frame.method !== AGENT_LIST_CHANGED &&
          frame.method !== AGENT_DISCOVERY_CHANGED)
      )
        return
      finished = frame.params
      completion.resolve()
    },
    get finished() {
      return !!finished
    },
    async wait(status: Status, signal: AbortSignal) {
      signal.throwIfAborted()
      if (status.status !== 'discovering') return status
      if (!finished) {
        // 整批发现限时 12 秒，不能用 10 秒的单个 RPC 截断等待。
        const waiting = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        waiting.throwIfAborted()
        const wake = () => completion.resolve()
        waiting.addEventListener('abort', wake, { once: true })
        try {
          await completion.promise
          waiting.throwIfAborted()
        } finally {
          waiting.removeEventListener('abort', wake)
        }
      }
      if (!finished || !matchesBatch(status, finished))
        throw new Error('专家目录提示与发现批次不符')
      return finished
    },
  }
}

function matchesBatch(status: Status, hint: Changed) {
  if (!('discoveryId' in status)) return !('discoveryId' in hint)
  if (
    !('discoveryId' in hint) ||
    status.discoveryId !== hint.discoveryId ||
    status.previousDiscoveryId !== hint.previousDiscoveryId
  )
    return false
  return (
    status.catalogRevision === hint.catalogRevision ||
    (hint.status === 'ready' &&
      status.catalogRevision + 1 === hint.catalogRevision)
  )
}
