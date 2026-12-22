import type { McpReader } from '@browseros/harness-client-ui/services'
import type { ModelDirectoryClient } from './harness-model-list'
import { checkedThreadRead } from './harness-thread-watch-connection'

/** 浏览只读取本代注册。发现是显式操作，发起后只允许读回批次，不自动重发。 */
export function harnessMcpReader(
  client: ModelDirectoryClient,
  connected: AbortSignal,
): McpReader {
  return {
    list(request) {
      return checkedThreadRead(connected, request, (signal) =>
        client.request('mcp/list', {}, { signal }),
      )
    },
    discover({ serverId, serverRevision, expectedBatch }, request) {
      return checkedThreadRead(connected, request, async (signal) => {
        const accepted = await client.request(
          'mcp/discover',
          { serverId, serverRevision, expectedBatch },
          { signal },
        )
        if (
          accepted.serverId !== serverId ||
          accepted.serverRevision !== serverRevision ||
          accepted.expectedBatch !== expectedBatch ||
          accepted.batch === expectedBatch
        )
          throw new Error('发现回执不属于原批次')
        return accepted
      })
    },
  }
}
