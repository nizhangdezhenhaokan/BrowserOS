import type { ReadAgentList } from '@browseros/harness-client-ui/agent-list'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import { createBrowserOSHarnessClient } from './harness-connection'
import { captureHarnessReceiptBinding } from './harness-session-receipt'
import { withShortHarnessConnection } from './harness-short-connection'
import { isRegularHarnessWindow } from './harness-sidebar-progress'
import { unsupportedHarnessCapability } from './harness-subscription'
import { presentationFor } from './harness-ui-contributions'

export async function readSignedAgentList(
  client: ReturnType<typeof createBrowserOSHarnessClient>,
  signal: AbortSignal,
  connection: InitializeResult,
) {
  signal.throwIfAborted()
  try {
    const directory = await client.request('agent/list', {}, { signal })
    signal.throwIfAborted()
    return {
      ...presentationFor(connection),
      scope: JSON.stringify(captureHarnessReceiptBinding(connection)),
      directory,
    }
  } catch (error) {
    if (unsupportedHarnessCapability(error)) return null
    throw error
  }
}

/** 按需取票，当前 Profile 和主体只认 Host 握手。目录与选择均不写扩展存储。 */
export const readHarnessAgentList: ReadAgentList = async (lifetime) => {
  lifetime.throwIfAborted()
  if (!(await isRegularHarnessWindow()))
    throw new Error('当前窗口不可读取智能体目录')
  return withShortHarnessConnection(
    lifetime,
    createBrowserOSHarnessClient,
    readSignedAgentList,
  )
}
