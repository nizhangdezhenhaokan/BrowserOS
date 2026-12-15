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
    { role: 'user', content: '每天汇总报表' },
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
  standardOutput: '{"success":true}',
}

describe('schedule preflight evidence', () => {
  it('accepts a complete successful Python result', () => {
    expect(() =>
      assertScheduleTestSucceeded(
        history('run_python', { type: 'json', value: pythonSuccess }),
      ),
    ).not.toThrow()
  })

  it('rejects orphan results, old turns and loaded instructions', () => {
    const ready = { type: 'json' as const, value: { status: 'ready' } }
    for (const name of [
      'load_skill',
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

  it('rejects denied, pending and failed tool results', () => {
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

  it('requires an exited, successful and complete Python result', () => {
    for (const patch of [
      { exitCode: 1 },
      { status: 'timed_out' },
      { stdoutTruncated: true },
      { standardOutput: '{"success":false}' },
    ]) {
      expect(() =>
        assertScheduleTestSucceeded(
          history('run_python', {
            type: 'json',
            value: { ...pythonSuccess, ...patch },
          }),
        ),
      ).toThrow()
    }
  })

  it('invalidates earlier success if a later operation is cancelled', () => {
    const messages = history('read', { type: 'json', value: { price: 1 } })
    messages.push({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'cancelled',
          toolName: 'read',
          output: { type: 'json', value: { status: 'cancelled' } },
        },
      ],
    })
    expect(() => assertScheduleTestSucceeded(messages)).toThrow('新的执行障碍')
  })

  it('waits for the existing Python invocation instead of reusing an older result', () => {
    const messages = history('read', { type: 'json', value: { price: 100 } })
    messages.push(
      ...history(
        'run_python',
        { type: 'json', value: pythonSuccess },
        {},
        'pending',
      ).slice(1, 2),
    )
    expect(() => assertScheduleTestSucceeded(messages)).toThrow(
      '等待原工具调用结束',
    )
  })
})
