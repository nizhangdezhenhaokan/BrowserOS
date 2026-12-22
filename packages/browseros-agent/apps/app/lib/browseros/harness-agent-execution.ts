import {
  type AgentExecutionParams,
  AgentExecutionParamsSchema,
  AgentExecutionResultSchema,
} from '@browseros/harness-protocol/app/agent-execution'
import type { createBrowserOSHarnessClient } from './harness-connection'

/** 目录、历史和任务进度共用的原接纳窄读。此处不依赖页面、窗口或 React。 */
export async function readAgentExecution(
  client: Pick<ReturnType<typeof createBrowserOSHarnessClient>, 'request'>,
  input: AgentExecutionParams,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const target = AgentExecutionParamsSchema.parse(input)
  const response = await client.request('agent/execution/read', target, {
    signal,
  })
  signal.throwIfAborted()
  const value = AgentExecutionResultSchema.parse(response)
  if (
    value.threadId !== target.threadId ||
    value.turnId !== target.turnId ||
    value.acceptedSeq !== target.acceptedSeq ||
    value.throughSeq < target.throughSeq
  )
    throw new Error('原执行身份或水位不匹配')
  return value
}
