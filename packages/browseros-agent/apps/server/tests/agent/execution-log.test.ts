import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LanguageModelV3GenerateResult } from '@ai-sdk/provider'
import { stepCountIs, ToolLoopAgent, tool, wrapLanguageModel } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'
import {
  type ExecutionLogRef,
  executionLogMiddleware,
  executionLogToolHooks,
} from '../../src/agent/execution-log'
import { AgentExecutionLog } from '../../src/lib/agent-execution-log'
import { readExecutionLogHtml } from '../../src/lib/agent-execution-log-html'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'agent-model-log-test-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const usage = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
}

function result(
  content: LanguageModelV3GenerateResult['content'],
  reason: 'stop' | 'tool-calls' = 'stop',
): LanguageModelV3GenerateResult {
  return {
    content,
    finishReason: { unified: reason, raw: reason },
    usage,
    warnings: [],
  }
}

describe('agent execution recording', () => {
  it('records production model prompts and tool execution in order, including the system message', async () => {
    const originalNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const log = new AgentExecutionLog('conversation', 'turn', true, directory)
      const ref: ExecutionLogRef = { current: log }
      const prompts: unknown[] = []
      const model = wrapLanguageModel({
        model: new MockLanguageModelV3({
          doGenerate: async (options) => {
            prompts.push(options.prompt)
            return prompts.length === 1
              ? result(
                  [
                    { type: 'text', text: '先查询负责人。' },
                    {
                      type: 'tool-call',
                      toolCallId: 'lookup-1',
                      toolName: 'lookup',
                      input: '{"name":"刘世琨"}',
                    },
                  ],
                  'tool-calls',
                )
              : result([
                  { type: 'reasoning', text: '接口返回的分析内容' },
                  { type: 'text', text: '负责项目 A。' },
                ])
          },
        }),
        middleware: executionLogMiddleware(ref),
      })
      const agent = new ToolLoopAgent({
        model,
        instructions: '系统提示词：根据交接表回答。',
        tools: {
          lookup: tool({
            inputSchema: z.object({ name: z.string() }),
            execute: async ({ name }) => ({ name, projects: ['项目 A'] }),
          }),
        },
        stopWhen: stepCountIs(3),
        ...executionLogToolHooks(ref),
      })
      expect(
        (await agent.generate({ prompt: '刘世琨现在负责什么项目？' })).text,
      ).toBe('负责项目 A。')
      await log.finish('completed')
      const events = await readEvents(log)
      const requests = events.filter((event) => event.type === 'model-request')
      expect(requests.map((event) => event.data.messages)).toEqual(prompts)
      expect(requests[0].data.messages[0]).toEqual({
        role: 'system',
        content: '系统提示词：根据交接表回答。',
      })
      expect(requests.map((event) => event.step)).toEqual([1, 2])
      const started = events.find((event) => event.type === 'tool-call')
      const finished = events.find((event) => event.type === 'tool-result')
      expect(started?.data.input).toEqual({ name: '刘世琨' })
      expect(finished?.data.result.output).toEqual({
        name: '刘世琨',
        projects: ['项目 A'],
      })
      expect(finished?.step).toBe(1)
      expect(finished?.sequence).toBeLessThan(requests[1].sequence)
      expect(
        events.filter((event) => event.type === 'model-response')[1].data
          .content,
      ).toContainEqual({ type: 'reasoning', text: '接口返回的分析内容' })
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = originalNodeEnv
    }
  })

  it('records tool errors even when a step limit prevents the next model request', async () => {
    const log = new AgentExecutionLog(
      'conversation',
      'tool-error',
      true,
      directory,
    )
    const ref: ExecutionLogRef = { current: log }
    const model = wrapLanguageModel({
      model: new MockLanguageModelV3({
        doGenerate: async () =>
          result(
            [
              {
                type: 'tool-call',
                toolCallId: 'failure',
                toolName: 'lookup',
                input: '{}',
              },
            ],
            'tool-calls',
          ),
      }),
      middleware: executionLogMiddleware(ref),
    })
    const agent = new ToolLoopAgent({
      model,
      stopWhen: stepCountIs(1),
      tools: {
        lookup: tool({
          inputSchema: z.object({}),
          execute: async () => {
            throw new Error('工具连接失败')
          },
        }),
      },
      ...executionLogToolHooks(ref),
    })
    await agent.generate({ prompt: '查询' })
    await log.finish('completed')
    const events = await readEvents(log)
    expect(
      events.filter((event) => event.type === 'model-request'),
    ).toHaveLength(1)
    const output = events.find((event) => event.type === 'tool-result')?.data
      .result
    expect(output.type).toBe('tool-error')
    expect(output.error.message).toBe('工具连接失败')
  })

  it('records streaming deltas immediately and preserves partial output on failure', async () => {
    const log = new AgentExecutionLog(
      'conversation',
      'stream-failure',
      true,
      directory,
    )
    const ref: ExecutionLogRef = { current: log }
    let part = 0
    const model = wrapLanguageModel({
      model: new MockLanguageModelV3({
        doStream: async () => ({
          stream: new ReadableStream({
            pull(controller) {
              if (part++ === 0)
                controller.enqueue({ type: 'text-start', id: 'text' })
              else if (part === 2)
                controller.enqueue({
                  type: 'text-delta',
                  id: 'text',
                  delta: '已返回的部分内容',
                })
              else controller.error(new Error('连接中断'))
            },
          }),
        }),
      }),
      middleware: executionLogMiddleware(ref),
    })
    const { stream } = await model.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: '查询' }] }],
    })
    const reader = stream.getReader()
    await reader.read()
    await reader.read()
    await log.flush()
    expect(
      (await readEvents(log)).some(
        (event) =>
          event.type === 'model-stream' &&
          event.data.delta === '已返回的部分内容',
      ),
    ).toBe(true)
    await expect(reader.read()).rejects.toThrow('连接中断')
    await log.finish('failed')
    const events = await readEvents(log)
    expect(
      events.find((event) => event.type === 'model-response')?.data,
    ).toMatchObject({ text: '已返回的部分内容', status: 'failed' })
    expect(
      events.find((event) => event.type === 'model-error')?.data.error.message,
    ).toBe('连接中断')
  })

  it('marks provider error events as failed even when the stream closes normally', async () => {
    const log = new AgentExecutionLog(
      'conversation',
      'error-event',
      true,
      directory,
    )
    const model = wrapLanguageModel({
      model: new MockLanguageModelV3({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'error',
                error: new Error('provider stream error'),
              })
              controller.close()
            },
          }),
        }),
      }),
      middleware: executionLogMiddleware({ current: log }),
    })
    const { stream } = await model.doStream({ prompt: [] })
    for await (const _part of stream) {
      /* Consume the normally closed stream. */
    }
    await log.finish('failed')
    const events = await readEvents(log)
    expect(
      events.find((event) => event.type === 'model-error')?.data.error.message,
    ).toBe('provider stream error')
    expect(
      events.find((event) => event.type === 'model-response')?.data,
    ).toMatchObject({ status: 'failed' })
  })

  it('joins streamed tool arguments before recording and redacts interrupted credential values', async () => {
    const log = new AgentExecutionLog(
      'conversation',
      'stream-credentials',
      true,
      directory,
    )
    const model = wrapLanguageModel({
      model: new MockLanguageModelV3({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'tool-input-start',
                id: 'call',
                toolName: 'lookup',
              })
              controller.enqueue({
                type: 'tool-input-delta',
                id: 'call',
                delta: '{"password":"credential-',
              })
              controller.enqueue({
                type: 'tool-input-delta',
                id: 'call',
                delta: 'secret","name":"张三"}',
              })
              controller.enqueue({ type: 'tool-input-end', id: 'call' })
              controller.enqueue({
                type: 'tool-input-delta',
                id: 'incomplete',
                delta: '{"password":"credential-incomplete',
              })
              controller.close()
            },
          }),
        }),
      }),
      middleware: executionLogMiddleware({ current: log }),
    })
    const { stream } = await model.doStream({ prompt: [] })
    const reader = stream.getReader()
    const chunks = []
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
    }
    await log.finish('completed')
    // Actual provider output is untouched; only the log representation is masked.
    expect(
      chunks.some(
        (chunk) =>
          chunk.type === 'tool-input-delta' && chunk.delta.includes('secret'),
      ),
    ).toBe(true)
    const file = await readFile(log.path, 'utf8')
    expect(file).not.toContain('credential-')
    expect(file).toContain('张三')
    expect(file).toContain('[REDACTED]')
  })

  it('pins an in-flight response to its original run when cancelled', async () => {
    const first = new AgentExecutionLog('conversation', 'old', true, directory)
    const next = new AgentExecutionLog('conversation', 'new', true, directory)
    const ref: ExecutionLogRef = { current: first }
    let cancelled = false
    const model = wrapLanguageModel({
      model: new MockLanguageModelV3({
        doStream: async () => ({
          stream: new ReadableStream({
            pull(controller) {
              controller.enqueue({
                type: 'text-delta',
                id: 'text',
                delta: '部分回答',
              })
            },
            cancel() {
              cancelled = true
            },
          }),
        }),
      }),
      middleware: executionLogMiddleware(ref),
    })
    const { stream } = await model.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: '查询' }] }],
    })
    const reader = stream.getReader()
    await reader.read()
    ref.current = next
    await reader.cancel()
    await first.finish('aborted')
    expect(cancelled).toBe(true)
    expect(
      (await readEvents(first)).find((event) => event.type === 'model-response')
        ?.data,
    ).toMatchObject({ text: '部分回答', status: 'aborted' })
    expect(
      (await readEvents(first)).every((event) => event.runId === 'old'),
    ).toBe(true)
  })
})

async function readEvents(log: AgentExecutionLog): Promise<
  Array<{
    type: string
    step?: number
    sequence: number
    runId: string
    data: {
      messages: unknown[]
      content: unknown[]
      input: unknown
      result: { type: string; output: unknown; error: { message: string } }
      error: { message: string }
      delta: string
    }
  }>
> {
  return readExecutionLogHtml(await readFile(log.path, 'utf8')) as Awaited<
    ReturnType<typeof readEvents>
  >
}
