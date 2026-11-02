import { describe, expect, it } from 'bun:test'
import type { ModelMessage, ToolResultPart } from 'ai'
import { assertScheduleTestSucceeded } from '../../src/agent/schedule-preflight'

function history(
  toolName: string,
  output: ToolResultPart['output'],
  input: unknown = {},
): ModelMessage[] {
  return [
    { role: 'user', content: '每天早上9点执行会计处取数' },
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'test', toolName, input }],
    },
    {
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId: 'test', toolName, output }],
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

describe('schedule preflight evidence', () => {
  it('accepts successful finance submission with real execution output', () => {
    expect(() =>
      assertScheduleTestSucceeded(
        history(
          'run_python',
          { type: 'json', value: pythonSuccess },
          { skill_id: 'trigger-finance-audit' },
        ),
        'test',
      ),
    ).not.toThrow()
  })

  it('rejects fabricated IDs, old turns, credential forms and loaded instructions', () => {
    const ready = { type: 'json' as const, value: { status: 'ready' } }
    for (const name of [
      'load_skill',
      'request_credentials',
      'create_schedule',
      'list_schedules',
      'cancel_schedule',
      'list_expert_agents',
    ]) {
      expect(() =>
        assertScheduleTestSucceeded(history(name, ready), 'test'),
      ).toThrow('实际试运行')
    }
    expect(() =>
      assertScheduleTestSucceeded(history('read', ready), 'invented'),
    ).toThrow('实际试运行')
    expect(() =>
      assertScheduleTestSucceeded(
        [...history('read', ready), { role: 'user', content: '换个任务' }],
        'test',
      ),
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
        assertScheduleTestSucceeded(history('run_python', output), 'test'),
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
          'test',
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
    expect(() => assertScheduleTestSucceeded(messages, 'test')).toThrow(
      '新的执行障碍',
    )
  })
})
