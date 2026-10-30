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
import { expertResultForModel } from '../../src/a2a/experts/model-output'
import { getExpertSourceReferences } from '../../src/a2a/experts/source-links'
import { executionLogMiddleware } from '../../src/agent/execution-log'
import {
  expertSourcesTransform,
  formatExpertSources,
  stripExpertSourcesFromMessages,
} from '../../src/agent/expert-sources'
import { AgentExecutionLog } from '../../src/lib/agent-execution-log'
import { readExecutionLogHtml } from '../../src/lib/agent-execution-log-html'

const url =
  'http://25.75.5.105:30000/dwp-admin-file/download?fileKey=docs/%E5%88%B6%E5%BA%A6(1).pdf'
const suffix = '?fileKey=docs/%E5%88%B6%E5%BA%A6(1).pdf'
const expertAnswer = '专家返回的完整答案。'
const body = ['主模型', '正在流式', '回答问题。']
const task = {
  id: 'task-1',
  contextId: 'context-1',
  status: { state: 'TASK_STATE_COMPLETED' },
  history: [{ parts: [{ text: '重复问题' }] }],
  artifacts: [
    { name: 'answer', parts: [{ text: expertAnswer }] },
    {
      name: 'retrieved_slices',
      parts: [
        {
          data: {
            slices: [
              {
                row_id: 'no-url',
                file_name: '无链接.pdf',
                chapter: '第一章',
                file_key: 'docs/no-url',
                download_url_suffix: '',
              },
              {
                row_id: 'row-2',
                file_name: '制度.pdf',
                source_file: '制度.pdf',
                chapter: '第二章',
                clause: '第十三条',
                score: 0.9,
                file_key: 'docs/private',
                download_url_suffix: suffix,
              },
              {
                row_id: 'row-3',
                file_name: '制度.pdf',
                chapter: '第三章',
                download_url_suffix: suffix,
              },
            ],
          },
        },
      ],
    },
  ],
}
const output = { agentId: 'expert-1', task, source: 'external-agent-data' }
const footer = `\n\n**依据来源：**\n\n- 无链接.pdf · 第一章\n- 制度.pdf · 第二章、第三章 [查看源文件](<${url}>)`
const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true })
})

describe('compact expert context', () => {
  it('keeps the answer, task state and all source summaries without raw slices, keys, scores or URLs', () => {
    const original = structuredClone(output)
    const projected = expertResultForModel(output)
    expect(projected).toMatchObject({
      agentId: 'expert-1',
      task: { id: 'task-1', status: task.status, answer: expertAnswer },
      sourceReferences: [
        { row_id: 'no-url' },
        { row_id: 'row-2' },
        { row_id: 'row-3' },
      ],
    })
    const json = JSON.stringify(projected)
    for (const field of [
      'retrieved_slices',
      'download_url',
      'file_key',
      'score',
      'history',
      url,
      '?fileKey=',
    ])
      expect(json).not.toContain(field)
    expect(output).toEqual(original)
    expect(JSON.stringify(output)).toContain(suffix)
  })

  it('also removes source links embedded in the expert answer and preserves unrelated artifacts', () => {
    const value = {
      ...output,
      task: {
        ...task,
        artifacts: [
          {
            name: 'answer',
            parts: [
              {
                text: `${expertAnswer} [制度](<${url}>)\n\n**依据来源：**\n- 制度.pdf`,
              },
            ],
          },
          task.artifacts[1],
          { name: 'table', parts: [{ data: { rows: [1, 2] } }] },
        ],
      },
    }
    const json = JSON.stringify(expertResultForModel(value))
    expect(json).toContain('专家返回的完整答案。 [制度]')
    expect(json).not.toContain(url)
    expect(json).not.toContain('依据来源')
    expect(json).toContain('table')
  })

  it('leaves non-knowledge expert tasks and immediate messages unchanged', () => {
    for (const value of [
      { result: { parts: [{ text: '即时回复' }] } },
      {
        task: {
          id: 'job',
          status: { state: 'TASK_STATE_WORKING' },
          artifacts: [{ name: 'report', parts: [{ data: { url } }] }],
        },
      },
    ])
      expect(expertResultForModel(value)).toBe(value)
  })
})

describe('programmatic source formatting', () => {
  it('includes all files, merges slices of the same file and preserves existing URL escapes', () => {
    expect(formatExpertSources(getExpertSourceReferences(task))).toBe(footer)
  })
  it('reads JSON text parts and escapes source names', () => {
    const refs = getExpertSourceReferences({
      artifacts: [
        {
          name: 'retrieved_slices',
          parts: [
            {
              text: JSON.stringify({
                slices: [
                  { file_name: '[制度]*.pdf', download_url_suffix: suffix },
                ],
              }),
            },
          ],
        },
      ],
    })
    expect(formatExpertSources(refs)).toContain(
      `- \\[制度\\]\\*.pdf [查看源文件](<${url}>)`,
    )
  })
})

async function runStream(
  options: {
    output?: unknown
    toolName?: 'call_expert_agent' | 'get_expert_task'
    text?: string[]
    log?: AgentExecutionLog
    previous?: UIMessage[]
    beforeFinish?: () => Promise<void>
    onText?: (text: string) => void
  } = {},
) {
  const prompts: unknown[] = []
  const name = options.toolName ?? 'call_expert_agent'
  const model = wrapLanguageModel({
    model: new MockLanguageModelV3({
      doStream: async (params) => {
        prompts.push(params.prompt)
        const first = prompts.length === 1
        const parts: LanguageModelV3StreamPart[] = first
          ? [
              {
                type: 'tool-call',
                toolCallId: 'call-1',
                toolName: name,
                input: '{}',
              },
            ]
          : [
              { type: 'text-start', id: 'main' },
              ...(options.text ?? body).map((delta) => ({
                type: 'text-delta' as const,
                id: 'main',
                delta,
              })),
              { type: 'text-end', id: 'main' },
            ]
        return {
          stream: new ReadableStream({
            async start(controller) {
              for (const part of parts) controller.enqueue(part)
              if (!first) await options.beforeFinish?.()
              controller.enqueue({
                type: 'finish',
                finishReason: {
                  unified: first ? 'tool-calls' : 'stop',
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
              controller.close()
            },
          }),
        }
      },
    }),
    middleware: executionLogMiddleware({ current: options.log }),
  })
  const selected = tool({
    inputSchema: z.object({}),
    execute: async () => options.output ?? output,
    toModelOutput: ({ output: value }) => ({
      type: 'text',
      value: JSON.stringify(expertResultForModel(value)),
    }),
  })
  const agent = new ToolLoopAgent({
    model,
    tools: { call_expert_agent: selected, get_expert_task: selected },
    stopWhen: stepCountIs(3),
  })
  let messages: UIMessage[] = []
  const originalMessages: UIMessage[] = [
    ...(options.previous ?? []),
    {
      id: crypto.randomUUID(),
      role: 'user',
      parts: [{ type: 'text', text: '请查询知识库' }],
    },
  ]
  const stream = await createAgentUIStream({
    agent,
    uiMessages: stripExpertSourcesFromMessages(originalMessages),
    originalMessages,
    experimental_transform: expertSourcesTransform({ log: options.log }),
    onFinish: (event) => {
      messages = event.messages
    },
  })
  const chunks: UIMessageChunk[] = []
  for await (const chunk of stream) {
    chunks.push(chunk)
    if (chunk.type === 'text-delta') options.onText?.(chunk.delta)
  }
  const text = chunks
    .filter((chunk) => chunk.type === 'text-delta')
    .map((chunk) => chunk.delta)
    .join('')
  return { prompts, chunks, messages, text }
}

describe('streaming answers with programmatic sources', () => {
  for (const toolName of ['call_expert_agent', 'get_expert_task'] as const) {
    it(`${toolName} lets the model stream its answer and saves the exact visible reply`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'expert-sources-test-'))
      directories.push(directory)
      const log = new AgentExecutionLog(
        'conversation',
        toolName,
        true,
        directory,
      )
      const result = await runStream({ toolName, log })
      expect(result.prompts).toHaveLength(2)
      expect(JSON.stringify(result.prompts)).not.toContain('retrieved_slices')
      expect(JSON.stringify(result.prompts)).not.toContain(url)
      expect(result.text).toBe(body.join('') + footer)
      expect(result.text).not.toContain(expertAnswer)
      expect(
        result.chunks
          .filter((chunk) => chunk.type === 'text-delta')
          .map((chunk) => chunk.delta),
      ).toEqual([...body, footer])
      const saved = result.messages.at(-1)
      expect(
        saved?.parts
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join(''),
      ).toBe(result.text)
      await log.finish('completed')
      const events = readExecutionLogHtml(await readFile(log.path, 'utf8'))
      expect(
        events.filter((event) => event.type === 'model-request'),
      ).toHaveLength(2)
      expect(
        events.find((event) => event.type === 'assistant-response')?.data,
      ).toEqual({ text: result.text })
    })
  }

  it('delivers model text before the provider finishes instead of buffering the whole answer', async () => {
    const release = Promise.withResolvers<void>()
    const seen: string[] = []
    const result = await runStream({
      beforeFinish: () => release.promise,
      onText: (text) => {
        seen.push(text)
        if (text === body[0]) release.resolve()
      },
    })
    expect(seen[0]).toBe(body[0])
    expect(result.text).toBe(body.join('') + footer)
  })

  it.each(['**依据来源：**', '**依据来源**：', '### 依据来源：', '检索来源：'])(
    'replaces a model-generated %s section with one canonical source footer, even across deltas',
    async (heading) => {
      const result = await runStream({
        text: [
          body.join(''),
          '\n\n',
          ...heading,
          '\n- [制度.pdf](https://guessed.example/file)\n- 错误来源',
        ],
      })
      expect(result.text).toContain('制度.pdf · 第二章、第三章 [查看源文件]')
      expect(result.text.match(/依据来源/g)).toHaveLength(1)
      expect(result.text).not.toContain('guessed.example')
      expect(result.text).not.toContain('错误来源')
    },
  )

  it('removes generated source parts and raw slice data on the next turn without changing saved history', async () => {
    const first = await runStream()
    const saved = structuredClone(first.messages)
    const second = await runStream({ previous: first.messages })
    expect(JSON.stringify(second.prompts)).not.toContain(url)
    expect(JSON.stringify(second.prompts)).not.toContain('retrieved_slices')
    expect(first.messages).toEqual(saved)
    expect(JSON.stringify(first.messages)).toContain(url)
    const previousAssistant = second.messages.find(
      (message) => message.id === first.messages.at(-1)?.id,
    )
    expect(previousAssistant).toEqual(first.messages.at(-1))
  })

  it.each([
    '- 制度.pdf',
    '1. 制度.pdf',
    '[制度.pdf](https://guessed.example/a.pdf)',
    '制度.pdf',
  ])(
    'removes a model-generated file list without a source heading: %s',
    async (line) => {
      const result = await runStream({
        text: [body.join(''), '\n\n', ...line, '\n- 无链接.pdf'],
      })
      expect(result.text.match(/制度\.pdf/g)).toHaveLength(1)
      expect(result.text.match(/无链接\.pdf/g)).toHaveLength(1)
      expect(result.text).not.toContain('guessed.example')
      expect(result.text).toContain('[查看源文件]')
    },
  )

  it('does not append citations for a completed task without an answer', async () => {
    const result = await runStream({
      output: { ...output, task: { ...task, artifacts: [task.artifacts[1]] } },
    })
    expect(result.text).toBe(body.join(''))
  })

  it('preserves substantive answer text after a duplicate file line and file-name explanations', async () => {
    const result = await runStream({
      text: [
        body.join(''),
        '\n- 制度.pdf\n',
        '后续正文仍需保留。\n',
        ...'制度.pdf 描述技术要求。',
      ],
    })
    expect(result.text).toContain('后续正文仍需保留。')
    expect(result.text).toContain('制度.pdf 描述技术要求。')
    expect(result.text).not.toContain('\n- 制度.pdf\n')
  })

  it('strips old direct-reply source sections when replaying legacy history', async () => {
    const first = await runStream()
    const last = first.messages.at(-1)
    if (!last) throw new Error('Missing assistant message')
    last.parts = [
      ...last.parts.filter((part) => part.type !== 'text'),
      { type: 'text', text: expertAnswer + footer },
    ]
    const second = await runStream({ previous: first.messages })
    expect(JSON.stringify(second.prompts)).not.toContain(url)
    expect(JSON.stringify(second.prompts)).toContain(expertAnswer)
  })

  for (const state of [
    'TASK_STATE_WORKING',
    'TASK_STATE_FAILED',
    'TASK_STATE_INPUT_REQUIRED',
    'TASK_STATE_AUTH_REQUIRED',
    'TASK_STATE_CANCELED',
  ]) {
    it(`keeps the main reply without adding sources for ${state}`, async () => {
      const result = await runStream({
        output: { ...output, task: { ...task, status: { state } } },
      })
      expect(result.text).toBe(body.join(''))
    })
  }
  it('leaves immediate messages and generic expert tasks on the normal model path', async () => {
    const result = await runStream({
      output: {
        agentId: 'expert',
        source: 'external-agent-data',
        result: { parts: [{ text: '即时回复' }] },
      },
    })
    expect(result.prompts).toHaveLength(2)
    expect(result.text).toBe(body.join(''))
  })
})
