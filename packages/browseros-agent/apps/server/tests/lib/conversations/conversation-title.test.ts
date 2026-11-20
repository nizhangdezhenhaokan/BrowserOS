import { describe, expect, it, mock, spyOn } from 'bun:test'
import type { streamText, UIMessage } from 'ai'
import type { ResolvedLLMConfig } from '../../../src/lib/clients/llm/types'
import type { ConversationDetail } from '../../../src/lib/conversations/conversation-store'
import {
  conversationTitleContext,
  conversationTitleFailure,
  generateConversationTitle,
  needsConversationTitle,
  normalizeConversationTitle,
} from '../../../src/lib/conversations/conversation-title'

const messages: UIMessage[] = [
  {
    id: 'u1',
    role: 'user',
    parts: [{ type: 'text', text: '金沙江有场战役叫什么' }],
  },
  {
    id: 'a1',
    role: 'assistant',
    parts: [{ type: 'text', text: '介绍巧渡金沙江及其他金沙江战役。' }],
  },
]

const loadConfig = async (): Promise<ResolvedLLMConfig> => ({
  provider: 'openai-compatible',
  model: 'selected-model',
  baseUrl: 'http://selected-model.test/v1',
  apiKey: 'test-key',
})

describe('conversation title generation', () => {
  it('summarizes user intent without including assistant answers', async () => {
    const run = mock((input: { prompt: string }) => {
      expect(input.prompt).toContain('金沙江有场战役叫什么')
      expect(input.prompt).not.toContain('巧渡金沙江')
      return {
        textStream: (async function* () {
          yield '金沙江'
          yield '战役介绍'
        })(),
      }
    })
    expect(
      await generateConversationTitle(messages, {
        runStreamText: run as unknown as typeof streamText,
        loadConfig,
      }),
    ).toBe('金沙江战役介绍')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('only regenerates missing or legacy titles', () => {
    const conversation = {
      messages,
      title: '金沙江有场战役叫什么',
    } as ConversationDetail
    expect(needsConversationTitle(conversation)).toBe(true)
    expect(needsConversationTitle({ ...conversation, title: undefined })).toBe(
      true,
    )
    expect(
      needsConversationTitle({ ...conversation, title: '金沙江战役介绍' }),
    ).toBe(false)
    expect(
      needsConversationTitle({ ...conversation, title: '我的历史学习笔记' }),
    ).toBe(false)
  })

  it('rewrites a copied short question before returning the title', async () => {
    let calls = 0
    const run = mock((input: { prompt: string; abortSignal: AbortSignal }) => {
      const title = ++calls === 1 ? '你能做什么' : '助手能力介绍'
      if (calls === 2) expect(input.prompt).toContain('原样复述了问题')
      return {
        textStream: (async function* () {
          yield title
        })(),
      }
    })
    expect(
      await generateConversationTitle(
        [
          {
            id: 'u',
            role: 'user',
            parts: [{ type: 'text', text: '你能做什么' }],
          },
        ],
        { loadConfig, runStreamText: run as unknown as typeof streamText },
      ),
    ).toBe('助手能力介绍')
    expect(run).toHaveBeenCalledTimes(2)
    expect(run.mock.calls[0][0].abortSignal).toBe(
      run.mock.calls[1][0].abortSignal,
    )
  })

  it('bounds corrective generation if the model keeps copying the user question', async () => {
    const run = mock(() => ({
      textStream: (async function* () {
        yield '你能做什么'
      })(),
    }))
    await expect(
      generateConversationTitle(
        [
          {
            id: 'u',
            role: 'user',
            parts: [{ type: 'text', text: '你能做什么' }],
          },
        ],
        { loadConfig, runStreamText: run as unknown as typeof streamText },
      ),
    ).rejects.toMatchObject({ name: 'InvalidConversationTitleError' })
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('excludes assistant content, reasoning and attachments and bounds user context size', () => {
    const context = conversationTitleContext([
      {
        id: 'u',
        role: 'user',
        parts: [
          { type: 'file', mediaType: 'text/plain', url: 'secret-file' },
          { type: 'text', text: `财务问题${'规'.repeat(5000)}` },
        ],
      },
      {
        id: 'a',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: 'hidden-reasoning' },
          { type: 'text', text: '助手自行扩展的业务主题' },
        ],
      },
      ...Array.from(
        { length: 10 },
        (_, index): UIMessage => ({
          id: String(index),
          role: 'user',
          parts: [{ type: 'text', text: `后续消息${index}` }],
        }),
      ),
    ])
    expect(context).not.toContain('secret-file')
    expect(context).not.toContain('hidden-reasoning')
    expect(context).not.toContain('后续消息9')
    expect(context).not.toContain('助手自行扩展的业务主题')
    expect(context.match(/规/gu)).toHaveLength(1996)
  })

  it('keeps greeting intent independent of the assistant introduction', () => {
    const greeting: UIMessage = {
      id: 'u',
      role: 'user',
      parts: [{ type: 'text', text: '你好' }],
    }
    expect(
      conversationTitleContext([
        greeting,
        {
          id: 'a',
          role: 'assistant',
          parts: [
            {
              type: 'text',
              text: '你好！我是智慧小财神，专注于财务制度知识问答、智能审核、浏览器界面理解与自动化操作。',
            },
          ],
        },
      ]),
    ).toBe(conversationTitleContext([greeting]))
    expect(conversationTitleContext([greeting])).toBe('用户消息 1：你好')
  })

  it('keeps substantive user questions after greetings in the title context', () => {
    expect(
      conversationTitleContext([
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: '你好' }] },
        {
          id: 'a1',
          role: 'assistant',
          parts: [{ type: 'text', text: '介绍其他业务' }],
        },
        {
          id: 'u2',
          role: 'user',
          parts: [{ type: 'text', text: '金沙江有场战役叫什么' }],
        },
      ]),
    ).toBe('用户消息 1：你好\n\n用户消息 2：金沙江有场战役叫什么')
  })

  it('normalizes quoted titles and rejects prose or empty output', () => {
    expect(normalizeConversationTitle('标题：“金沙江战役介绍”')).toBe(
      '金沙江战役介绍',
    )
    for (const invalid of [
      '',
      '第一行\n第二行',
      '长'.repeat(41),
      '<div>标题</div>',
    ]) {
      expect(() => normalizeConversationTitle(invalid)).toThrow()
    }
  })

  it('surfaces a provider error even if its stream ends normally', async () => {
    const run = (input: { onError: (event: { error: Error }) => void }) => {
      input.onError({ error: new Error('model unavailable') })
      return {
        textStream: (async function* () {
          yield ''
        })(),
      }
    }
    await expect(
      generateConversationTitle(messages, {
        runStreamText: run as unknown as typeof streamText,
        loadConfig,
      }),
    ).rejects.toThrow('model unavailable')
  })

  it('preserves a timeout when the SDK closes its text stream without throwing', async () => {
    const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(
      AbortSignal.abort(new DOMException('Timed out', 'TimeoutError')),
    )
    try {
      const run = () => ({
        textStream: (async function* () {
          yield ''
        })(),
      })
      await expect(
        generateConversationTitle(messages, {
          runStreamText: run as unknown as typeof streamText,
          loadConfig,
        }),
      ).rejects.toMatchObject({ name: 'TimeoutError' })
    } finally {
      timeout.mockRestore()
    }
  })

  it('classifies failures without exposing upstream details', () => {
    expect(
      conversationTitleFailure(
        new DOMException('secret endpoint', 'TimeoutError'),
      ),
    ).toMatchObject({ status: 504, code: 'TITLE_TIMEOUT' })
    const upstreamError = new Error('secret response and credentials')
    upstreamError.name = 'AI_APICallError'
    const failure = conversationTitleFailure(upstreamError)
    expect(failure).toMatchObject({
      status: 502,
      code: 'TITLE_MODEL_UNAVAILABLE',
    })
    expect(JSON.stringify(failure)).not.toContain('secret')
    try {
      normalizeConversationTitle('')
    } catch (error) {
      expect(conversationTitleFailure(error).code).toBe('TITLE_INVALID_OUTPUT')
    }
  })
})
