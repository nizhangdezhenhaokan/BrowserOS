import type { ModelMessage, ToolCallPart, ToolResultPart } from 'ai'

// 加载指令、查询能力和管理定时任务不算实际试运行。
const preparationTools = new Set([
  'load_skill',
  'list_expert_agents',
  'create_schedule',
  'suggest_schedule',
  'list_schedules',
  'cancel_schedule',
  'cancel_expert_task',
  'tabs',
  'tab_groups',
])

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseText(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function failed(value: unknown): boolean {
  const data = parseText(value)
  if (Array.isArray(data))
    return data.some((part) => record(part) && failed(part.text))
  if (!record(data)) return false
  if (
    data.isError === true ||
    data.success === false ||
    (typeof data.error === 'string' && data.error.length > 0) ||
    [
      'pending',
      'cancelled',
      'canceled',
      'expired',
      'failed',
      'rejected',
      'input-required',
      'auth-required',
      'working',
      'submitted',
    ].includes(String(data.status))
  )
    return true
  // MCP text blocks and A2A envelopes can contain errors or tasks still waiting
  // for authentication even when the outer tool invocation succeeded.
  return (
    failed(data.content) ||
    failed(data.result) ||
    failed(data.task) ||
    failed(data.wait) ||
    (record(data.status) && failed({ status: data.status.state }))
  )
}

interface Execution {
  call: ToolCallPart
  result: ToolResultPart
  index: number
}

/** Resolve evidence from server-supplied history; the model never supplies IDs. */
export function assertScheduleTestSucceeded(messages: ModelMessage[]): void {
  const turn = messages.slice(
    messages.findLastIndex((message) => message.role === 'user') + 1,
  )
  const calls = turn.flatMap((message) =>
    message.role === 'assistant' && Array.isArray(message.content)
      ? message.content.filter((part) => part.type === 'tool-call')
      : [],
  )
  const results = turn.flatMap((message) =>
    message.role === 'tool'
      ? message.content.filter((part) => part.type === 'tool-result')
      : [],
  )
  const operations = calls.filter(
    (call) => !preparationTools.has(call.toolName),
  )
  const executions = operations.flatMap((call): Execution[] => {
    const index = results.findIndex(
      (result) =>
        result.toolCallId === call.toolCallId &&
        result.toolName === call.toolName,
    )
    return index < 0 ? [] : [{ call, result: results[index], index }]
  })
  if (operations.length > executions.length) {
    throw new Error(
      '本轮试运行尚未返回完整结果，请等待原工具调用结束后再创建，不要重复提交任务。',
    )
  }
  const latest = executions.at(-1)
  if (!latest) {
    throw new Error(
      '缺少本轮任务的实际试运行结果。请先执行任务并补齐必要参数；仅加载技能不算试运行。已有工具正在执行时应等待原调用，不要重复提交。',
    )
  }
  const { call, result, index: resultIndex } = latest
  const output = result.output
  if (
    output.type.startsWith('error-') ||
    output.type === 'execution-denied' ||
    !('value' in output) ||
    failed(output.value)
  ) {
    throw new Error(
      '任务试运行未成功，不能创建定时任务。请先处理试运行失败的原因。',
    )
  }
  if (call.toolName === 'run_python') {
    const data = parseText(output.value)
    if (
      !record(data) ||
      data.status !== 'exited' ||
      data.exitCode !== 0 ||
      data.stdoutTruncated === true ||
      failed(data.standardOutput)
    ) {
      throw new Error('Python 试运行没有返回完整的成功结果，不能创建定时任务。')
    }
  }
  // 后续执行失败会使先前的成功失效，定时任务管理错误可单独重试。
  if (
    results
      .slice(resultIndex + 1)
      .some(
        ({ toolName, output }) =>
          !preparationTools.has(toolName) &&
          (output.type.startsWith('error-') ||
            output.type === 'execution-denied' ||
            ('value' in output && failed(output.value))),
      )
  ) {
    throw new Error(
      '试运行后出现了新的执行障碍，不能沿用之前的成功结果。请先处理报错再创建，不要重复提交已经受理的业务任务。',
    )
  }
}
