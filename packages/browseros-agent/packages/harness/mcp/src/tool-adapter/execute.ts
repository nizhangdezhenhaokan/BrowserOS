import type {
  ToolInvocationIntent,
  ToolInvocationOutcome,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  type createMcpConnection,
  McpRequestError,
} from '../clients/connection'
import type { McpDispatch } from '../clients/streamable-http'

type Report = (
  intent: ToolInvocationIntent,
  result: Exclude<ToolInvocationOutcome, { status: 'succeeded' }>,
) => Error

/** 仅投影已确认的文本结果。远端错误、嵌入资源等不进入模型或日志。 */
export function createMcpTool(
  connection: Pick<ReturnType<typeof createMcpConnection>, 'call'>,
  rawName: string,
  report: Report,
  captureDispatch: (intent: ToolInvocationIntent) => McpDispatch | undefined,
) {
  return {
    reportsDispatch: true as const,
    async execute(
      intent: ToolInvocationIntent,
      signal: AbortSignal,
    ): Promise<ToolOutput> {
      const dispatch = captureDispatch(intent)
      const args = intent.arguments
      const failBefore = () =>
        report(
          intent,
          signal.aborted
            ? {
                status: 'cancelled',
                dispatch: 'not-dispatched',
                output: null,
                error: null,
              }
            : {
                status: 'failed',
                dispatch: 'not-dispatched',
                output: null,
                error: {
                  code: 'mcp-unavailable',
                  message: '固定 MCP 工具无法派发',
                },
              },
        )
      if (
        !dispatch ||
        typeof args !== 'object' ||
        args === null ||
        Array.isArray(args)
      )
        throw failBefore()
      let result: Awaited<ReturnType<typeof connection.call>>
      try {
        result = await connection.call(rawName, { ...args }, signal, dispatch)
      } catch (error) {
        if (error instanceof McpRequestError && !error.sent) throw failBefore()
        // 请求已进入真实传输，断线或超时无法确认远端结果。
        throw new Error('MCP 派发结果未确认')
      }
      if (result.isError === true)
        throw report(intent, {
          status: 'failed',
          dispatch: 'dispatched',
          output: null,
          error: { code: 'mcp-tool-failed', message: '远端 MCP 工具报告失败' },
        })
      const joined = result.content
        .filter((block) => block.type === 'text')
        .map(({ text }) => text)
        .join('\n')
      const output: ToolOutput = {
        value: joined,
        modelContent: [{ type: 'text', text: joined }],
        artifactIds: [],
        delegation: null,
        effects: { coverage: 'unknown', resources: [] },
      }
      if (
        Buffer.byteLength(JSON.stringify(output)) >
          intent.limits.maxResultBytes ||
        Buffer.byteLength(JSON.stringify(output.modelContent)) >
          intent.limits.maxModelContentBytes
      )
        throw report(intent, {
          status: 'failed',
          dispatch: 'dispatched',
          output: null,
          error: {
            code: 'mcp-output-too-large',
            message: 'MCP 工具输出超出限额',
          },
        })
      return output
    },
  }
}
