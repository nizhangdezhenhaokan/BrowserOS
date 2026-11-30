/**
 * Copyright (c) 2026 DeepSeek. MIT license, see ../../LICENSE.deepseek.
 * 提取无缓存 SDK 请求；代次及活动请求归连接 owner。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  CallToolResultSchema,
  ListToolsResultSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { createStreamableHttp, type McpDispatch } from './streamable-http'

export type { McpFetch } from './streamable-http'
export { McpRequestError } from './streamable-http'

/** 每个连接代次独占一个 SDK Client 与 transport。 */
export function createMcpConnection(
  options: Parameters<typeof createStreamableHttp>[0],
) {
  const http = createStreamableHttp(options)
  const client = new Client({ name: 'genside-harness', version: '1' })
  return {
    connect(signal: AbortSignal) {
      return http.run('initialize', signal, (active) =>
        client.connect(http.transport, { signal: active }),
      )
    },
    list(cursor: string | undefined, signal: AbortSignal) {
      // 无缓存分页，避免候选的远端 Schema 改写当前目录。
      return http.run('tools/list', signal, (active) =>
        client.request(
          {
            method: 'tools/list',
            ...(cursor === undefined ? {} : { params: { cursor } }),
          },
          ListToolsResultSchema,
          { signal: active },
        ),
      )
    },
    call(
      rawName: string,
      args: Record<string, unknown>,
      signal: AbortSignal,
      dispatch: McpDispatch,
    ) {
      return http.run(
        'tools/call',
        signal,
        (active) =>
          client.request(
            {
              method: 'tools/call',
              params: { name: rawName, arguments: args },
            },
            CallToolResultSchema,
            { signal: active },
          ),
        dispatch,
      )
    },
    stop: http.stop,
  }
}
