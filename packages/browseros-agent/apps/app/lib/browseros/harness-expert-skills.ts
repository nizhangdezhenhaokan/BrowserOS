import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  ExpertSkillsTarget,
  ReadExpertSkills,
} from '@browseros/harness-client-ui/agent-list'
import type { AgentExpertSkillsResult } from '@browseros/harness-protocol/app/agent'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { createBrowserOSHarnessClient } from './harness-connection'
import { presentationReader } from './harness-panel-activity'
import { captureHarnessReceiptBinding } from './harness-session-receipt'
import { withShortHarnessConnection } from './harness-short-connection'
import { isRegularHarnessWindow } from './harness-sidebar-progress'
import {
  unsupportedHarnessCapability,
  waitForHarnessReconnect,
} from './harness-subscription'

function matches(target: ExpertSkillsTarget, result: AgentExpertSkillsResult) {
  return (
    target.expertId === result.expertId &&
    target.expertRevision === result.expertRevision &&
    target.catalogRevision === result.catalogRevision &&
    target.skillNames.length === result.skills.length &&
    result.skills.every(({ name }, index) => name === target.skillNames[index])
  )
}

async function readOnce(target: ExpertSkillsTarget, lifetime: AbortSignal) {
  lifetime.throwIfAborted()
  if (!(await isRegularHarnessWindow())) return 'stale' as const
  const read = async (
    client: ReturnType<typeof createBrowserOSHarnessClient>,
    signal: AbortSignal,
    connection: Awaited<ReturnType<typeof client.connect>>,
  ) => {
    if (
      target.scope !== JSON.stringify(captureHarnessReceiptBinding(connection))
    )
      return 'stale' as const
    const connected = client.connectionSignal
    if (!connected || connected.aborted) return 'disconnected' as const
    const { expertId, expertRevision } = target
    try {
      const result = await client.request(
        'agent/expert/skills/read',
        { expertId, expertRevision },
        { signal },
      )
      signal.throwIfAborted()
      if (connected.aborted) return 'disconnected' as const
      return matches(target, result) ? result.skills : ('stale' as const)
    } catch (error) {
      signal.throwIfAborted()
      if (unsupportedHarnessCapability(error)) return 'unsupported' as const
      if (error instanceof JsonRpcResponseError) {
        const code = HarnessErrorDataSchema.safeParse(error.data).data?.code
        if (
          code === HARNESS_ERROR_CODES.STALE_RESOURCE ||
          code === HARNESS_ERROR_CODES.PERMISSION_DENIED
        )
          return 'stale' as const
      } else if (connected.aborted) return 'disconnected' as const
      throw error
    }
  }
  const existing = presentationReader()
  const connection = existing?.initialization
  if (existing && connection)
    return read(
      existing,
      AbortSignal.any([lifetime, AbortSignal.timeout(10000)]),
      connection,
    )
  return withShortHarnessConnection(
    lifetime,
    createBrowserOSHarnessClient,
    read,
  )
}

/** 只恢复已握手后的断线。每次重新取票都只认原主体、原 Host、原目录与原专家。 */
export const readHarnessExpertSkills: ReadExpertSkills = async (
  target,
  signal,
  reconnecting,
) => {
  for (let attempt = 0; ; attempt++) {
    const result = await readOnce(target, signal)
    signal.throwIfAborted()
    if (result !== 'disconnected') return result
    if (attempt >= 3) throw new Error('专家技能连接已断开')
    reconnecting()
    await waitForHarnessReconnect(attempt + 1, signal)
  }
}
