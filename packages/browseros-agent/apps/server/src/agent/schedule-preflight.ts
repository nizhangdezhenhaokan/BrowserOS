import type { ModelMessage, ToolCallPart, ToolResultPart } from 'ai'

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

interface Execution {
  call: ToolCallPart
  result: ToolResultPart
  index: number
}

function pythonOutput(execution: Execution) {
  const output = execution.result.output
  return output.type === 'json' || output.type === 'text'
    ? parseText(output.value)
    : undefined
}

function isFinance(execution: Execution): boolean {
  return (
    execution.call.toolName === 'run_python' &&
    record(execution.call.input) &&
    execution.call.input.skill_id === 'trigger-finance-audit'
  )
}

function acceptedFinanceRequest(execution: Execution): string | undefined {
  if (!isFinance(execution)) return
  const data = pythonOutput(execution)
  if (
    !record(data) ||
    data.isError === true ||
    data.status !== 'exited' ||
    data.exitCode !== 0 ||
    data.stdoutTruncated === true
  )
    return
  const response = parseText(data.standardOutput)
  if (
    record(response) &&
    response.success === true &&
    typeof response.request_id === 'string' &&
    response.request_id.trim()
  ) {
    return response.request_id
  }
  return undefined
}

function financeInputKey(input: unknown): string | undefined {
  if (!record(input)) return
  return JSON.stringify([
    input.skill_id,
    input.script_path,
    input.arguments ?? [],
    input.working_directory ?? '',
    input.credential_ref,
    record(input.input_json)
      ? Object.entries(input.input_json).sort(([a], [b]) => a.localeCompare(b))
      : null,
  ])
}

// A duplicate submission's busy response is not a second successful test. It
// can only refer back to an actual acceptance of the same request in this turn.
function isBusyForAcceptedRequest(
  accepted: Execution,
  later: Execution,
): boolean {
  const requestId = acceptedFinanceRequest(accepted)
  if (
    !requestId ||
    !isFinance(later) ||
    financeInputKey(accepted.call.input) !== financeInputKey(later.call.input)
  )
    return false
  const data = pythonOutput(later)
  if (
    !record(data) ||
    data.status !== 'exited' ||
    data.exitCode !== 1 ||
    data.stdoutTruncated === true
  )
    return false
  const response = parseText(data.standardOutput)
  return (
    record(response) &&
    response.success === false &&
    response.status === 'busy' &&
    response.active_request_id === requestId
  )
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
      '本轮试运行尚未返回完整结果，请等待原工具调用结束后再创建，不要重复提交取数任务。',
    )
  }
  const latest = executions.at(-1)
  if (!latest) {
    throw new Error(
      '缺少本轮任务的实际试运行结果。请先执行任务并补齐必要参数；仅加载技能或获取凭据不算试运行。已有工具正在执行时应等待原调用，不要重复提交。',
    )
  }
  // Creating a schedule must not require resubmitting a previously accepted
  // finance task just because an accidental duplicate returned busy.
  const proof =
    executions.findLast((execution) =>
      isBusyForAcceptedRequest(execution, latest),
    ) ?? latest
  const { call, result, index: resultIndex } = proof
  const output = result.output
  if (
    output.type.startsWith('error-') ||
    output.type === 'execution-denied' ||
    !('value' in output) ||
    failed(output.value)
  ) {
    throw new Error(
      '任务试运行未成功，不能创建定时任务。缺少业务参数时请用户补充，账号密码通过 request_credentials 专用表单收集。busy 或提交状态未确认时不能重复触发取数；定时任务创建失败也不应重发已经受理的业务请求。',
    )
  }
  if (call.toolName === 'run_python') {
    const data = parseText(output.value)
    if (
      !record(data) ||
      data.status !== 'exited' ||
      data.exitCode !== 0 ||
      data.stdoutTruncated === true ||
      (!isFinance(proof) && failed(data.standardOutput))
    ) {
      throw new Error('Python 试运行没有返回完整的成功结果，不能创建定时任务。')
    }
    if (isFinance(proof) && !acceptedFinanceRequest(proof)) {
      throw new Error(
        '财务取数试运行尚未确认受理成功，需要 success=true 和有效的 request_id；无需等待后台审核完成，提交状态未确认时不要重复提交。',
      )
    }
  }
  // A later credential cancellation or execution error invalidates an earlier
  // success. Schedule-management failures themselves are safe to retry.
  if (
    results
      .slice(resultIndex + 1)
      .some(
        (part, offset) =>
          (!preparationTools.has(part.toolName) ||
            part.toolName === 'request_credentials') &&
          (part.output.type.startsWith('error-') ||
            part.output.type === 'execution-denied' ||
            ('value' in part.output && failed(part.output.value))) &&
          !executions.some(
            (execution) =>
              execution.index === resultIndex + offset + 1 &&
              isBusyForAcceptedRequest(proof, execution),
          ),
      )
  ) {
    throw new Error(
      '试运行后出现了新的执行障碍，不能沿用之前的成功结果。请先处理报错再创建，不要重复提交已经受理的业务任务。',
    )
  }
}
