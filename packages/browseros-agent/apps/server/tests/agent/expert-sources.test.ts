import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import {
  groupExpertEvidence,
  readExpertEvidence,
} from '@browseros/shared/finance-rag/evidence'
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
import { executionLogMiddleware } from '../../src/agent/execution-log'
import {
  createExpertResponsePresentation,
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
  it('keeps only the named answer and task state without any other artifact or source summary', () => {
    const original = structuredClone(output)
    const projected = expertResultForModel(output)
    expect(projected).toMatchObject({
      agentId: 'expert-1',
      task: { id: 'task-1', status: task.status, answer: expertAnswer },
    })
    const json = JSON.stringify(projected)
    for (const field of [
      'sourceReferences',
      'artifacts',
      'retrieved_slices',
      '无链接.pdf',
      '第十三条',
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

  it('also removes source links embedded in the expert answer and excludes unrelated artifacts', () => {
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
    expect(json).toContain('专家返回的完整答案。 制度')
    expect(json).not.toContain(url)
    expect(json).not.toContain('依据来源')
    expect(json).not.toContain('table')
  })

  it('ignores other artifacts even without retrieved_slices, and never treats artifactId as the name', () => {
    const value = {
      task: {
        ...task,
        artifacts: [
          { name: 'report', parts: [{ text: '不能作为答案的报告' }] },
          {
            artifactId: 'answer',
            name: 'debug',
            parts: [{ text: '错误名称不能作为答案' }],
          },
          {
            name: 'answer',
            parts: [
              { text: '有效答案第一段' },
              { data: { secret: '不读取结构化附件' } },
              { text: '有效答案第二段' },
            ],
          },
        ],
      },
    }
    const json = JSON.stringify(expertResultForModel(value))
    expect(json).toContain('有效答案第一段')
    expect(json).toContain('有效答案第二段')
    expect(json).not.toContain('不能作为答案')
    expect(json).not.toContain('不读取结构化附件')
    expect(json).not.toContain('artifacts')
  })

  it('does not fall back to other artifacts when answer is absent, empty or non-text', () => {
    for (const artifact of [
      { name: 'report', parts: [{ text: '不能作为答案' }] },
      { artifactId: 'answer', parts: [{ text: '不能作为答案' }] },
      {
        name: 'answer',
        parts: [{ text: '   ' }, { data: { text: '不能作为答案' } }],
      },
    ]) {
      const projected = expertResultForModel({
        ...output,
        task: { ...task, artifacts: [artifact] },
      })
      expect(projected).toMatchObject({
        task: { id: task.id, status: task.status },
      })
      expect(JSON.stringify(projected)).not.toContain('不能作为答案')
      expect(projected).not.toHaveProperty('task.answer')
    }
  })

  it('keeps pending state and waiting information without passing status attachments or history', () => {
    const projected = expertResultForModel({
      ...output,
      task: {
        id: 'pending',
        status: {
          state: 'TASK_STATE_WORKING',
          message: { text: '不进入模型的附件' },
        },
        history: task.history,
      },
      wait: {
        status: 'pending',
        taskId: 'pending',
        reason: 'timeout',
        retryAfterMs: 5000,
      },
    })
    expect(projected).toMatchObject({
      task: { id: 'pending', status: { state: 'TASK_STATE_WORKING' } },
      wait: { status: 'pending', retryAfterMs: 5000 },
    })
    expect(JSON.stringify(projected)).not.toContain('不进入模型')
    expect(projected).not.toHaveProperty('task.history')
  })

  it('leaves immediate protocol messages on their normal path', () => {
    const value = { result: { parts: [{ text: '即时回复' }] } }
    expect(expertResultForModel(value)).toBe(value)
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
    finishReason?: 'stop' | 'length'
    signal?: AbortSignal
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
                  unified: first
                    ? 'tool-calls'
                    : (options.finishReason ?? 'stop'),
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
    ...createExpertResponsePresentation({
      log: options.log,
      signal: options.signal,
    }),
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

describe('programmatic evidence after the streamed answer', () => {
  it('publishes all files from one slices array after completion, with each file retaining its own content', async () => {
    const files = [1, 2, 3].map((index) => ({
      file_name: `文件${index}.pdf`,
      source_file: `原文${index}.pdf`,
      chapter: `章节${index}`,
      clause: `条例${index}`,
    }))
    const result = await runStream({
      output: {
        ...output,
        task: {
          ...task,
          artifacts: [
            task.artifacts[0],
            { name: 'retrieved_slices', parts: [{ data: { slices: files } }] },
          ],
        },
      },
    })
    const evidence = readExpertEvidence(result.messages.at(-1)?.metadata)
    expect(evidence).toEqual(files)
    const grouped = groupExpertEvidence(evidence)
    expect(grouped).toHaveLength(3)
    for (const [index, file] of grouped.entries()) {
      expect(file.file_name).toBe(files[index].file_name)
      expect(file.slices).toEqual([files[index]])
      expect(JSON.stringify(result.prompts)).not.toContain(files[index].clause)
    }
    expect(result.text).toBe(body.join(''))
  })

  it('publishes only safe evidence at stream finish, persists it and keeps it out of the next model request', async () => {
    const result = await runStream()
    const finishIndex = result.chunks.findIndex(
      (chunk) => chunk.type === 'finish',
    )
    expect(finishIndex).toBeGreaterThan(0)
    for (const chunk of result.chunks.slice(0, finishIndex))
      expect(JSON.stringify(chunk)).not.toContain('expertEvidence')
    const finish = result.chunks[finishIndex]
    if (finish.type !== 'finish') throw new Error('Missing stream finish')
    expect(finish.messageMetadata).toEqual({
      browseros: {
        expertEvidence: [
          {
            file_name: '无链接.pdf',
            source_file: '',
            chapter: '第一章',
            clause: '',
          },
          {
            file_name: '制度.pdf',
            source_file: '制度.pdf',
            chapter: '第二章',
            clause: '第十三条',
          },
          {
            file_name: '制度.pdf',
            source_file: '',
            chapter: '第三章',
            clause: '',
          },
        ],
      },
    })
    expect(result.messages.at(-1)?.metadata).toEqual(finish.messageMetadata)
    const next = await runStream({ previous: result.messages })
    expect(JSON.stringify(next.prompts)).not.toContain('expertEvidence')
    expect(JSON.stringify(next.prompts)).not.toContain('第十三条')
    expect(
      next.messages.find((message) => message.id === result.messages.at(-1)?.id)
        ?.metadata,
    ).toEqual(finish.messageMetadata)
  })

  it('does not publish evidence after truncation, cancellation, failed experts or missing answers', async () => {
    const controller = new AbortController()
    controller.abort()
    for (const options of [
      { finishReason: 'length' as const },
      { signal: controller.signal },
      { text: [] },
      {
        output: {
          ...output,
          task: { ...task, status: { state: 'TASK_STATE_FAILED' } },
        },
      },
      {
        output: {
          ...output,
          task: { ...task, artifacts: [task.artifacts[1]] },
        },
      },
    ]) {
      const result = await runStream(options)
      expect(result.messages.at(-1)?.metadata).toBeUndefined()
    }
  })
})

describe('streaming answers without source downloads', () => {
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
      expect(JSON.stringify(result.prompts)).not.toContain('sourceReferences')
      expect(JSON.stringify(result.prompts)).not.toContain('第十三条')
      expect(JSON.stringify(result.prompts)).not.toContain(url)
      expect(result.text).toBe(body.join(''))
      expect(result.text).not.toContain(expertAnswer)
      expect(
        result.chunks
          .filter((chunk) => chunk.type === 'text-delta')
          .map((chunk) => chunk.delta),
      ).toEqual(body)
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
      ).toMatchObject({ text: result.text })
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
    expect(result.text).toBe(body.join(''))
  })

  it('removes download actions and converts linked file names to plain text across deltas', async () => {
    const result = await runStream({
      text: [
        ...body,
        ...`\n\n依据： [制度.pdf](<${url}>) [查看源文件](<${url}>)`,
      ],
    })
    expect(result.text).toBe(`${body.join('')}\n\n依据： 制度.pdf `)
    expect(result.text).not.toContain('查看源文件')
    expect(result.text).not.toContain(url)
  })

  it('removes generated source parts and raw slice data on the next turn without changing saved history', async () => {
    const first = await runStream()
    const saved = structuredClone(first.messages)
    const second = await runStream({ previous: first.messages })
    expect(JSON.stringify(second.prompts)).not.toContain(url)
    expect(JSON.stringify(second.prompts)).not.toContain('retrieved_slices')
    expect(first.messages).toEqual(saved)
    expect(
      JSON.stringify(
        first.messages
          .filter((message) => message.role === 'assistant')
          .flatMap((message) =>
            message.parts.filter((part) => part.type === 'text'),
          ),
      ),
    ).not.toContain(url)
    const previousAssistant = second.messages.find(
      (message) => message.id === first.messages.at(-1)?.id,
    )
    expect(previousAssistant).toEqual(first.messages.at(-1))
  })

  it('does not append citations for a completed task without an answer', async () => {
    const result = await runStream({
      output: { ...output, task: { ...task, artifacts: [task.artifacts[1]] } },
    })
    expect(result.text).toBe(body.join(''))
  })

  it.each([
    '**依据来源：**',
    '**依据来源**：',
    '### 依据来源',
    '检索来源：',
    '__参考来源__：',
  ])(
    'suppresses model-generated %s sections before UI, persistence and final logging',
    async (heading) => {
      const result = await runStream({
        text: [...body, ...`\n\n${heading}\n- 不应输出的来源.pdf`],
      })
      expect(result.text.trimEnd()).toBe(body.join(''))
      expect(result.text).not.toContain('依据来源')
      expect(result.text).not.toContain('不应输出的来源.pdf')
      expect(
        JSON.stringify(
          result.messages.at(-1)?.parts.filter((part) => part.type === 'text'),
        ),
      ).not.toContain('依据来源')
    },
  )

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
