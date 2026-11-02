import type { ModelMessage } from 'ai'

// Loading instructions, obtaining credentials, and managing schedules do not
// demonstrate that the task itself can run.
const preparationTools = new Set([
  'load_skill',
  'request_credentials',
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

/** Check server-supplied tool history, never a model-supplied success flag. */
export function assertScheduleTestSucceeded(
  messages: ModelMessage[],
  testToolCallId: string,
): void {
  const turn = messages.slice(
    messages.findLastIndex((message) => message.role === 'user') + 1,
  )
  const call = turn
    .flatMap((message) =>
      message.role === 'assistant' && Array.isArray(message.content)
        ? message.content.filter((part) => part.type === 'tool-call')
        : [],
    )
    .find((part) => part.toolCallId === testToolCallId)
  const results = turn.flatMap((message) =>
    message.role === 'tool'
      ? message.content.filter((part) => part.type === 'tool-result')
      : [],
  )
  const resultIndex = results.findIndex(
    (part) => part.toolCallId === testToolCallId,
  )
  const result = results[resultIndex]
  if (
    !call ||
    preparationTools.has(call.toolName) ||
    !result ||
    result.toolName !== call.toolName
  ) {
    throw new Error(
      '缺少本轮任务的实际试运行结果。请先执行任务，补齐必要参数，并将成功执行的工具调用 ID 作为 testToolCallId；仅加载技能或获取凭据不算试运行。',
    )
  }
  const output = result.output
  if (
    output.type.startsWith('error-') ||
    output.type === 'execution-denied' ||
    !('value' in output) ||
    failed(output.value)
  ) {
    throw new Error(
      '任务试运行未成功，不能创建定时任务。请先解决报错；缺少业务参数时请用户补充，账号密码通过 request_credentials 专用表单收集，然后重新试运行。',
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
    if (record(call.input) && call.input.skill_id === 'trigger-finance-audit') {
      const response = parseText(data.standardOutput)
      if (
        !record(response) ||
        response.success !== true ||
        typeof response.request_id !== 'string' ||
        !response.request_id.trim()
      ) {
        throw new Error(
          '财务取数试运行尚未确认受理成功，需要 success=true 和有效的 request_id；请补齐参数后重试。',
        )
      }
    }
  }
  // A later credential cancellation or execution error invalidates an earlier
  // success. Schedule-management failures themselves are safe to retry.
  if (
    results
      .slice(resultIndex + 1)
      .some(
        (part) =>
          (!preparationTools.has(part.toolName) ||
            part.toolName === 'request_credentials') &&
          (part.output.type.startsWith('error-') ||
            part.output.type === 'execution-denied' ||
            ('value' in part.output && failed(part.output.value))),
      )
  ) {
    throw new Error(
      '试运行后出现了新的执行障碍，请解决后重新试运行，不能沿用之前的成功结果。',
    )
  }
}
