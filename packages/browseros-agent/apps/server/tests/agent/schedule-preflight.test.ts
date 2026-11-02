import { describe, expect, it } from 'bun:test'
import type { ModelMessage, ToolResultPart } from 'ai'
import { assertScheduleTestSucceeded } from '../../src/agent/schedule-preflight'

function history(
  toolName: string,
  output: ToolResultPart['output'],
  input: unknown = {},
  toolCallId = 'chatcmpl-tool-b6d340114569d50e',
): ModelMessage[] {
  return [
    { role: 'user', content: '每天早上9点执行会计处取数' },
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId, toolName, input }],
    },
    {
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId, toolName, output }],
    },
  ]
}

const pythonSuccess = {
  status: 'exited',
  exitCode: 0,
  isError: false,
  stdoutTruncated: false,
  standardOutput: '{"success":true,"request_id":"accepted-1"}',
}

const financeInput = {
  skill_id: 'trigger-finance-audit',
  script_path: 'scripts/trigger.py',
  credential_ref: 'credential-1',
  input_json: { scenario: 'finance', unit_name: '测试单位' },
}
const busy = {
  ...pythonSuccess,
  isError: true,
  exitCode: 1,
  standardOutput: JSON.stringify({
    success: false,
    status: 'busy',
    http_status: 409,
    active_request_id: 'accepted-1',
  }),
}

function acceptedHistory() {
  return history(
    'run_python',
    { type: 'json', value: pythonSuccess },
    financeInput,
  )
}

function appendPython(
  messages: ModelMessage[],
  output: typeof pythonSuccess,
  input: unknown = financeInput,
  callId = 'chatcmpl-tool-duplicate',
) {
  messages.push(
    ...history(
      'run_python',
      { type: 'json', value: output },
      input,
      callId,
    ).slice(1),
  )
}

describe('schedule preflight evidence', () => {
  it('accepts successful finance submission with real execution output', () => {
    expect(() =>
      assertScheduleTestSucceeded(
        history(
          'run_python',
          { type: 'json', value: pythonSuccess },
          { skill_id: 'trigger-finance-audit' },
        ),
      ),
    ).not.toThrow()
  })

  it('rejects orphan results, old turns, credential forms and loaded instructions', () => {
    const ready = { type: 'json' as const, value: { status: 'ready' } }
    for (const name of [
      'load_skill',
      'request_credentials',
      'create_schedule',
      'list_schedules',
      'cancel_schedule',
      'list_expert_agents',
    ]) {
      expect(() => assertScheduleTestSucceeded(history(name, ready))).toThrow(
        '实际试运行',
      )
    }
    expect(() =>
      assertScheduleTestSucceeded(
        history('read', ready).filter(
          (message) => message.role !== 'assistant',
        ),
      ),
    ).toThrow('实际试运行')
    expect(() =>
      assertScheduleTestSucceeded([
        ...history('read', ready),
        { role: 'user', content: '换个任务' },
      ]),
    ).toThrow('实际试运行')
  })

  it('rejects missing parameters, failed login, cancelled credentials, pending tasks and MCP errors', () => {
    const outputs: ToolResultPart['output'][] = [
      { type: 'error-text', value: '账号密码缺失' },
      { type: 'error-json', value: { message: '登录失败' } },
      { type: 'execution-denied', reason: '用户取消' },
      { type: 'json', value: { status: 'pending' } },
      {
        type: 'json',
        value: {
          wait: { status: 'pending' },
          result: { status: { state: 'working' } },
        },
      },
      { type: 'text', value: '{"task":{"status":{"state":"auth-required"}}}' },
      { type: 'json', value: { status: 'cancelled' } },
      {
        type: 'json',
        value: {
          isError: true,
          content: [{ type: 'text', text: '无法连接服务' }],
        },
      },
      { type: 'text', value: '{"success":false,"message":"缺少单号"}' },
      {
        type: 'json',
        value: { content: [{ type: 'text', text: '{"success":false}' }] },
      },
      { type: 'content', value: [{ type: 'text', text: '{"success":false}' }] },
    ]
    for (const output of outputs) {
      expect(() =>
        assertScheduleTestSucceeded(history('run_python', output)),
      ).toThrow('试运行未成功')
    }
  })

  it('requires complete Python success and finance acceptance, not just exit code zero', () => {
    for (const patch of [
      { exitCode: 1 },
      { status: 'timed_out' },
      { stdoutTruncated: true },
      { standardOutput: '{"success":false}' },
      { standardOutput: '{}' },
      { standardOutput: '{"success":true,"request_id":""}' },
    ]) {
      expect(() =>
        assertScheduleTestSucceeded(
          history(
            'run_python',
            { type: 'json', value: { ...pythonSuccess, ...patch } },
            { skill_id: 'trigger-finance-audit' },
          ),
        ),
      ).toThrow()
    }
  })

  it('invalidates earlier success if credentials are later cancelled', () => {
    const messages = history('read', { type: 'json', value: { price: 1 } })
    messages.push({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'credentials',
          toolName: 'request_credentials',
          output: { type: 'json', value: { status: 'cancelled' } },
        },
      ],
    })
    expect(() => assertScheduleTestSucceeded(messages)).toThrow('新的执行障碍')
  })

  it('accepts service submission while downstream processing is still pending', () => {
    const output = {
      ...pythonSuccess,
      standardOutput: JSON.stringify({
        success: true,
        request_id: 'accepted-1',
        status: 'submitted',
        processed: 0,
        results: [],
      }),
    }
    expect(() =>
      assertScheduleTestSucceeded(
        history('run_python', { type: 'json', value: output }, financeInput),
      ),
    ).not.toThrow()
  })

  it('waits for the existing Python invocation instead of reusing an older result', () => {
    const messages = history('read', { type: 'json', value: { price: 100 } })
    messages.push(
      ...history(
        'run_python',
        { type: 'json', value: pythonSuccess },
        financeInput,
        'pending',
      ).slice(1, 2),
    )
    expect(() => assertScheduleTestSucceeded(messages)).toThrow(
      '等待原工具调用结束',
    )
  })

  it('does not let credential collection hide a failed execution', () => {
    const messages = history(
      'run_python',
      { type: 'json', value: { ...pythonSuccess, exitCode: 1, isError: true } },
      financeInput,
    )
    messages.push(
      ...history(
        'request_credentials',
        { type: 'json', value: { status: 'ready' } },
        {},
        'credentials',
      ).slice(1),
    )
    expect(() => assertScheduleTestSucceeded(messages)).toThrow('试运行未成功')
  })

  it('recovers the logged acceptance -> creation errors -> duplicate busy sequence', () => {
    const messages = acceptedHistory()
    messages.push(
      ...history(
        'create_schedule',
        { type: 'error-text', value: '缺少本轮任务的实际试运行结果' },
        { testToolCallId: 'call_run_python_1' },
        'schedule-1',
      ).slice(1),
    )
    appendPython(messages, busy)
    messages.push(
      ...history(
        'create_schedule',
        { type: 'error-text', value: '缺少本轮任务的实际试运行结果' },
        { testToolCallId: 'run_python_1' },
        'schedule-2',
      ).slice(1),
    )
    appendPython(messages, busy, financeInput, 'chatcmpl-tool-duplicate-2')
    expect(() => assertScheduleTestSucceeded(messages)).not.toThrow()
  })

  it('requires a successful acceptance in this turn; busy alone is never success', () => {
    expect(() =>
      assertScheduleTestSucceeded(
        history('run_python', { type: 'json', value: busy }, financeInput),
      ),
    ).toThrow('试运行未成功')
    const messages = acceptedHistory()
    messages.push({ role: 'user', content: '再创建另一个任务' })
    appendPython(messages, busy)
    expect(() => assertScheduleTestSucceeded(messages)).toThrow('试运行未成功')
  })

  it('does not reuse busy responses from other requests, scenarios or credentials', () => {
    for (const input of [
      {
        ...financeInput,
        input_json: { scenario: 'travel', unit_name: '测试单位' },
      },
      { ...financeInput, credential_ref: 'other-account' },
      {
        ...financeInput,
        input_json: { scenario: 'finance', unit_name: '其他单位' },
      },
    ]) {
      const messages = acceptedHistory()
      appendPython(messages, busy, input)
      expect(() => assertScheduleTestSucceeded(messages)).toThrow(
        '试运行未成功',
      )
    }
    const messages = acceptedHistory()
    appendPython(messages, {
      ...busy,
      standardOutput:
        '{"success":false,"status":"busy","active_request_id":"different-request"}',
    })
    expect(() => assertScheduleTestSucceeded(messages)).toThrow('试运行未成功')
  })

  it('does not reinterpret tool errors or truncated output as a known busy response', () => {
    const toolError = acceptedHistory()
    toolError.push(
      ...history(
        'run_python',
        { type: 'error-json', value: busy },
        financeInput,
        'transport-error',
      ).slice(1),
    )
    expect(() => assertScheduleTestSucceeded(toolError)).toThrow('试运行未成功')
    const truncated = acceptedHistory()
    appendPython(truncated, { ...busy, stdoutTruncated: true })
    expect(() => assertScheduleTestSucceeded(truncated)).toThrow('试运行未成功')
  })

  it('matches business arguments regardless of JSON key order or omitted default arguments', () => {
    const messages = acceptedHistory()
    appendPython(messages, busy, {
      ...financeInput,
      arguments: [],
      input_json: { unit_name: '测试单位', scenario: 'finance' },
    })
    expect(() => assertScheduleTestSucceeded(messages)).not.toThrow()
  })

  it('does not let a matching busy response hide another execution or credential failure', () => {
    const messages = acceptedHistory()
    appendPython(
      messages,
      {
        ...busy,
        standardOutput: '{"success":false,"status":"service_unavailable"}',
      },
      financeInput,
      'failed',
    )
    appendPython(messages, busy)
    expect(() => assertScheduleTestSucceeded(messages)).toThrow('新的执行障碍')

    const cancelled = acceptedHistory()
    appendPython(cancelled, busy)
    cancelled.push(
      ...history(
        'request_credentials',
        { type: 'json', value: { status: 'cancelled' } },
        {},
        'credentials',
      ).slice(1),
    )
    expect(() => assertScheduleTestSucceeded(cancelled)).toThrow('新的执行障碍')
  })
})
