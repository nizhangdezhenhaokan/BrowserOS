import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import {
  createAgentUIStream,
  stepCountIs,
  ToolLoopAgent,
  tool,
  type UIMessage,
  type UIMessageChunk,
  wrapLanguageModel,
} from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'
import { executionLogMiddleware } from '../../src/agent/execution-log'
import {
  expertAnswerIsFinal,
  expertAnswerTransform,
  getDirectExpertAnswer,
} from '../../src/agent/expert-answer'
import { AgentExecutionLog } from '../../src/lib/agent-execution-log'
import { readExecutionLogHtml } from '../../src/lib/agent-execution-log-html'

const url =
  'https://files.example.test/download?fileKey=docs/%E5%88%B6%E5%BA%A6(1).pdf&signature=a%2Fb%3D'
const answer = '准确率描述真实程度，覆盖率描述覆盖能力，响应时间反映性能。'
const completedTask = {
  id: 'task-1',
  status: { state: 'TASK_STATE_COMPLETED' },
  artifacts: [
    { name: 'answer', parts: [{ text: answer }] },
    {
      name: 'retrieved_slices',
      parts: [
        {
          data: {
            slices: [
              { file_name: '无链接.pdf', chapter: '第一章' },
              { file_name: '制度.pdf', download_url: url, chapter: '第二章' },
              { file_name: '制度.pdf', download_url: url, chapter: '第三章' },
            ],
          },
        },
      ],
    },
  ],
}

function step(
  output: unknown,
  responseMode = 'direct',
  toolName = 'call_expert_agent',
) {
  return {
    toolCalls: [{ toolCallId: 'call-1', toolName, input: { responseMode } }],
    toolResults: [{ toolCallId: 'call-1', toolName, output }],
  }
}

function expertOutput(task: unknown = completedTask) {
  return { agentId: 'expert-1', task, source: 'external-agent-data' }
}

const directories: string[] = []
afterEach(async () => {
  for (const dir of directories.splice(0))
    await rm(dir, { recursive: true, force: true })
})

describe('direct expert answer and citations', () => {
  it('keeps the expert text and every source file, merges slices, and preserves the exact URL', () => {
    const result = getDirectExpertAnswer(step(expertOutput()))
    expect(result?.text).toBe(
      `${answer}\n\n**依据来源：**\n\n- 无链接.pdf · 第一章\n- 制度.pdf · 第二章、第三章 [查看源文件](<${url}>)`,
    )
    expect(result?.text.match(/依据来源/g)).toHaveLength(1)
    expect(result?.taskId).toBe('task-1')
  })

  it('reads all artifacts and JSON text parts; upgrades an unlinked slice and escapes labels', () => {
    const task = structuredClone(completedTask)
    task.artifacts[1] = {
      name: 'retrieved_slices',
      parts: [
        { text: JSON.stringify({ slices: [{ file_name: '[制度]*.pdf' }] }) },
      ],
    }
    task.artifacts.push({
      name: 'retrieved_slices',
      parts: [
        {
          text: JSON.stringify({
            slices: [{ file_name: '[制度]*.pdf', download_url: url }],
          }),
        },
      ],
    })
    const result = getDirectExpertAnswer(step(expertOutput(task)))
    expect(result?.text).toContain(`- \\[制度\\]\\*.pdf [查看源文件](<${url}>)`)
    expect(result?.text.match(/查看源文件/g)).toHaveLength(1)
  })

  it('does not duplicate a link or source heading already supplied by the expert', () => {
    const task = structuredClone(completedTask)
    task.artifacts[0] = {
      name: 'answer',
      parts: [
        { text: `${answer}\n\n**依据来源：**\n\n- 制度.pdf [原文](<${url}>)` },
      ],
    }
    const text = getDirectExpertAnswer(step(expertOutput(task)))?.text ?? ''
    expect(text.match(/依据来源/g)).toHaveLength(1)
    expect(text.split(url)).toHaveLength(2)
    expect(text).toContain('无链接.pdf')
  })

  it('excludes unsafe URLs and never reconstructs a link from file keys', () => {
    const task = structuredClone(completedTask)
    task.artifacts[1] = {
      name: 'retrieved_slices',
      parts: [
        {
          text: JSON.stringify({
            slices: [
              {
                file_name: '制度.pdf',
                download_url: 'javascript:alert(1)',
                file_key: 'docs/a.pdf',
              },
            ],
          }),
        },
      ],
    }
    const text = getDirectExpertAnswer(step(expertOutput(task)))?.text ?? ''
    expect(text).toContain('制度.pdf')
    expect(text).not.toContain('javascript:')
    expect(text).not.toContain('docs/a.pdf')
    expect(text).not.toContain('查看源文件')
  })
})

async function runStream(
  options: {
    output?: unknown
    responseMode?: 'direct' | 'synthesize'
    toolName?: 'call_expert_agent' | 'get_expert_task'
    parallel?: boolean
    log?: AgentExecutionLog
  } = {},
) {
  const prompts: unknown[] = []
  const model = wrapLanguageModel({
    model: new MockLanguageModelV3({
      doStream: async (params) => {
        prompts.push(params.prompt)
        const parts: LanguageModelV3StreamPart[] =
          prompts.length === 1
            ? Array.from({ length: options.parallel ? 2 : 1 }, (_, index) => ({
                type: 'tool-call' as const,
                toolCallId: `call-${index}`,
                toolName: options.toolName ?? 'call_expert_agent',
                input: JSON.stringify({
                  responseMode: options.responseMode ?? 'direct',
                }),
              }))
            : [
                { type: 'text-start', id: 'main' },
                { type: 'text-delta', id: 'main', delta: '主模型继续处理' },
                { type: 'text-end', id: 'main' },
              ]
        parts.push({
          type: 'finish',
          finishReason: {
            unified: prompts.length === 1 ? 'tool-calls' : 'stop',
            raw: undefined,
          },
          usage: {
            inputTokens: {
              total: 1,
              noCache: 1,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
        })
        return {
          stream: new ReadableStream({
            start(controller) {
              for (const part of parts) controller.enqueue(part)
              controller.close()
            },
          }),
        }
      },
    }),
    middleware: executionLogMiddleware({ current: options.log }),
  })
  const expertTool = tool({
    inputSchema: z.object({ responseMode: z.enum(['direct', 'synthesize']) }),
    execute: async () => options.output ?? expertOutput(),
  })
  const agent = new ToolLoopAgent({
    model,
    tools: { call_expert_agent: expertTool, get_expert_task: expertTool },
    stopWhen: [stepCountIs(3), expertAnswerIsFinal],
  })
  let messages: UIMessage[] = []
  const stream = await createAgentUIStream({
    agent,
    uiMessages: [
      {
        id: 'user',
        role: 'user',
        parts: [{ type: 'text', text: '请查询知识库' }],
      },
    ],
    experimental_transform: expertAnswerTransform({ log: options.log }),
    onFinish: (event) => {
      messages = event.messages
    },
  })
  const chunks: UIMessageChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  const text = chunks
    .filter((chunk) => chunk.type === 'text-delta')
    .map((chunk) => chunk.delta)
    .join('')
  return { prompts, chunks, messages, text }
}

describe('expert answer in the real SDK message stream', () => {
  for (const toolName of ['call_expert_agent', 'get_expert_task'] as const) {
    it(`${toolName} skips the final model request and persists the exact displayed answer`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'expert-answer-test-'))
      directories.push(directory)
      const log = new AgentExecutionLog(
        'conversation',
        toolName,
        true,
        directory,
      )
      const result = await runStream({ toolName, log })
      expect(result.prompts).toHaveLength(1)
      expect(result.text).toBe(
        getDirectExpertAnswer(step(expertOutput()))?.text,
      )
      expect(result.chunks).toContainEqual({
        type: 'finish',
        finishReason: 'stop',
      })
      const saved = result.messages.at(-1)
      expect(saved?.role).toBe('assistant')
      expect(
        saved?.parts
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join(''),
      ).toBe(result.text)
      expect(
        saved?.parts.some((part) => part.type === `tool-${toolName}`),
      ).toBe(true)
      await log.finish('completed')
      const events = readExecutionLogHtml(await readFile(log.path, 'utf8'))
      expect(
        events.filter((event) => event.type === 'model-request'),
      ).toHaveLength(1)
      const delivered = events.filter((event) => event.type === 'expert-answer')
      expect(delivered).toHaveLength(1)
      expect(delivered[0].data).toMatchObject({
        text: result.text,
        taskId: 'task-1',
      })
    })
  }

  const fallbacks: Array<[string, Parameters<typeof runStream>[0]]> = [
    ['synthesis mode', { responseMode: 'synthesize' }],
    ['parallel expert calls', { parallel: true }],
    [
      'pending task',
      { output: { ...expertOutput(), wait: { status: 'pending' } } },
    ],
    ...[
      'TASK_STATE_WORKING',
      'TASK_STATE_FAILED',
      'TASK_STATE_INPUT_REQUIRED',
      'TASK_STATE_AUTH_REQUIRED',
      'TASK_STATE_CANCELED',
      'TASK_STATE_REJECTED',
    ].map((state): [string, Parameters<typeof runStream>[0]] => [
      state,
      { output: expertOutput({ ...completedTask, status: { state } }) },
    ]),
    [
      'empty answer',
      {
        output: expertOutput({
          ...completedTask,
          artifacts: [
            { name: 'answer', parts: [{ text: '  ' }] },
            completedTask.artifacts[1],
          ],
        }),
      },
    ],
    [
      'no source artifact',
      {
        output: expertOutput({
          ...completedTask,
          artifacts: [completedTask.artifacts[0]],
        }),
      },
    ],
    [
      'non-text answer',
      {
        output: expertOutput({
          ...completedTask,
          artifacts: [
            {
              name: 'answer',
              parts: [{ text: answer }, { data: { file: 'report' } }],
            },
            completedTask.artifacts[1],
          ],
        }),
      },
    ],
    [
      'immediate message',
      {
        output: {
          agentId: 'expert',
          source: 'external-agent-data',
          result: { parts: [{ text: answer }] },
        },
      },
    ],
  ]
  for (const [name, options] of fallbacks) {
    it(`lets the main model continue for ${name}`, async () => {
      const result = await runStream(options)
      expect(result.prompts).toHaveLength(2)
      expect(result.text).toBe('主模型继续处理')
      expect(result.chunks.some((chunk) => chunk.type === 'error')).toBe(false)
    })
  }
})
