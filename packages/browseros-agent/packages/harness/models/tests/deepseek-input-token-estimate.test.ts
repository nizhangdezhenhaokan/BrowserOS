import { expect, test } from 'bun:test'
import type {
  ModelInput,
  ModelRequestSnapshot,
} from '@browseros/harness-core-api/ports/model'
import {
  createDeepSeekV41FlashInputEstimator,
  DEEPSEEK_V41_FLASH_MODEL_ID,
  DEEPSEEK_V41_FLASH_PROMPT_REVISION,
} from '../src/adapters/deepseek/input-token-estimate'

const route = {
  model: {
    providerId: 'deepseek',
    providerRevision: 'fixed-deployment',
    modelId: DEEPSEEK_V41_FLASH_MODEL_ID,
  },
  adapterRevision: '1',
  maxRequestBytes: 65_536,
  promptRevision: DEEPSEEK_V41_FLASH_PROMPT_REVISION,
} as const
const estimate = createDeepSeekV41FlashInputEstimator(route)
const signal = new AbortController().signal

function text(value: string) {
  return [{ type: 'text', text: value }] as const
}

function request(input: ModelInput): ModelRequestSnapshot {
  return {
    call: {
      modelRequestId: 'test',
      attempt: 1,
      purpose: { type: 'step', step: 1 },
    },
    configuration: {
      model: route.model,
      adapterId: 'deepseek-chat-completions',
      adapterRevision: route.adapterRevision,
      settings: {
        reasoningEffort: 'off',
        maxOutputTokens: 256,
        temperature: null,
        stop: [],
      },
      capabilities: {
        contextWindowTokens: 32_768,
        maxOutputTokens: 256,
        toolCalls: true,
        reasoning: true,
      },
    },
    input,
  }
}

function plain(value: string): ModelInput {
  return {
    instructions: [],
    messages: [{ role: 'user', content: text(value) }],
    tools: [],
    toolChoice: 'none',
  }
}

const tool = {
  name: 'snapshot',
  description: '中文',
  inputSchema: {
    type: 'object',
    properties: {
      n: { type: 'number' },
      data: { type: 'object', additionalProperties: true },
    },
  },
} as const

function toolTurn(toolOutput: string, multi = false): ModelInput {
  return {
    instructions: text('测试'),
    messages: [
      { role: 'user', content: text('测试 snapshot') },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            modelCallId: '1',
            toolName: 'snapshot',
            argumentsText: '{"n":100,"data":{"a":["你好","🦄",11,true,null]}}',
          },
          ...(multi
            ? [
                {
                  type: 'tool-call' as const,
                  modelCallId: '2',
                  toolName: 'snapshot',
                  argumentsText: '{"n":200}',
                },
              ]
            : []),
        ],
      },
      ...(multi
        ? [
            {
              role: 'tool' as const,
              modelCallId: '2',
              invocationId: 'invocation-2',
              status: 'succeeded' as const,
              content: text('second'),
            },
          ]
        : []),
      {
        role: 'tool',
        modelCallId: '1',
        invocationId: 'invocation-1',
        status: 'succeeded',
        content: text(toolOutput),
      },
    ],
    tools: [{ ...tool, description: '中文 \n<>' }],
    toolChoice: 'auto',
  }
}

// 参考值由固定模板的 Python Jinja 3.1.6 与 Rust tokenizers 0.22.2 独立生成。
test.each<[string, ModelInput, number]>([
  ['多语言和组合字符', plain('中文 한글日本語 😀e\u0301\n\n x \t🔥 12.45'), 21],
  ['Unicode 空白及分词边界', plain('a\u0085\ufeff\u2028è\t\r\n日本語 x '), 17],
  [
    '系统指令和工具 Schema',
    {
      ...plain('测试 snapshot'),
      instructions: text('测试 instructions'),
      tools: [tool],
      toolChoice: 'auto',
    },
    271,
  ],
  ['工具参数及原反馈', toolTurn('Hello!'), 356],
  ['空工具反馈使用实际 wire 占位', toolTurn(''), 357],
  ['工具反馈按原调用排序', toolTurn('Hello!', true), 393],
])('固定 DeepSeek 词表计量 %s', async (_name, input, count) => {
  expect(await estimate(request(input), signal)).toMatchObject({
    estimatedTokens: count,
    upperBoundTokens: count,
  })
})

test('精确 Provider、模型、适配器或非思考模式变更时上界未知', async () => {
  const original = request(plain('内容'))
  const { configuration } = original
  for (const alternate of [
    { ...configuration, adapterRevision: '2' },
    { ...configuration, adapterId: 'other-adapter' },
    { ...configuration, model: { ...route.model, providerRevision: 'other' } },
    { ...configuration, model: { ...route.model, modelId: 'deepseek-flash' } },
    {
      ...configuration,
      settings: { ...configuration.settings, reasoningEffort: 'high' },
    },
  ]) {
    expect(
      (await estimate({ ...original, configuration: alternate }, signal))
        .upperBoundTokens,
    ).toBeNull()
  }
})

test('计量拒绝不受支持的工具参数、文本和超限 wire，保留取消', async () => {
  const original = request(toolTurn('Hello!'))
  const messages = original.input.messages.map((message) =>
    message.role === 'assistant'
      ? {
          ...message,
          content: [
            {
              type: 'tool-call' as const,
              modelCallId: '1',
              toolName: 'snapshot',
              argumentsText: '{"n":1.0}',
            },
          ],
        }
      : message,
  )
  expect(
    (
      await estimate(
        { ...original, input: { ...original.input, messages } },
        signal,
      )
    ).upperBoundTokens,
  ).toBeNull()
  expect(
    (await estimate(request(plain('\ud800')), signal)).upperBoundTokens,
  ).toBeNull()
  const small = createDeepSeekV41FlashInputEstimator({
    ...route,
    maxRequestBytes: 8,
  })
  expect((await small(original, signal)).upperBoundTokens).toBeNull()
  const cancelled = new AbortController()
  cancelled.abort(new DOMException('取消计量', 'AbortError'))
  await expect(estimate(original, cancelled.signal)).rejects.toThrow('取消计量')
})
