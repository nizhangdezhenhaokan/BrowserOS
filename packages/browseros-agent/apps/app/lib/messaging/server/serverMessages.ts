import type { ReplayEvent } from '@browseros/shared/schemas/recorded-replay'
import { defineExtensionMessaging } from '@webext-core/messaging'
import type { McpTool } from '@/lib/mcp/client'

type ServerMessagesProtocol = {
  replayRecordingSession(): string | null
  recordReplayAction(input: {
    session: string
    action: Partial<ReplayEvent>
  }): boolean
  checkHealth(): { healthy: boolean }
  fetchMcpTools(): { tools: McpTool[]; error?: string }
}

/**
 * @public
 */
const { sendMessage, onMessage } =
  defineExtensionMessaging<ServerMessagesProtocol>()

export { onMessage as onServerMessage, sendMessage as sendServerMessage }
