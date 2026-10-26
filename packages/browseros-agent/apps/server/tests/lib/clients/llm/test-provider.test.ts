/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { LLM_PROVIDERS } from '@browseros/shared/schemas/llm'
import { testProviderConnection } from '../../../../src/lib/clients/llm/test-provider'

interface StreamTextArgs {
  onError?: (event: { error: unknown }) => void
}
type TestPart =
  | { type: 'text-delta'; text: string }
  | { type: 'finish'; finishReason: string }
  | { type: 'error'; error: unknown }
  | { type: 'abort' }

type StreamFactory = (args: StreamTextArgs) => {
  fullStream: AsyncIterable<TestPart>
}
type StreamTextFn = NonNullable<Parameters<typeof testProviderConnection>[2]>

function streamOfParts(parts: TestPart[]): AsyncIterable<TestPart> {
  return {
    async *[Symbol.asyncIterator]() {
      yield* parts
    },
  }
}

function streamOfChunks(chunks: string[]): AsyncIterable<TestPart> {
  return streamOfParts([
    ...chunks.map((text) => ({ type: 'text-delta' as const, text })),
    { type: 'finish', finishReason: 'stop' },
  ])
}

function streamThatThrows(message: string): AsyncIterable<TestPart> {
  return {
    // biome-ignore lint/correctness/useYield: iterator throws before yielding
    async *[Symbol.asyncIterator](): AsyncGenerator<TestPart> {
      throw new Error(message)
    },
  }
}

function streamThatYieldsThenThrows(
  chunk: string,
  message: string,
): AsyncIterable<TestPart> {
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: 'text-delta', text: chunk }
      throw new Error(message)
    },
  }
}

const BASE_CONFIG = {
  provider: LLM_PROVIDERS.OPENAI_COMPATIBLE,
  model: 'gpt-4o-mini',
  apiKey: 'sk-test',
  baseUrl: 'http://127.0.0.1:8098/v1',
} as const

function streamTextFrom(factory: StreamFactory): StreamTextFn {
  return ((args: StreamTextArgs) => factory(args)) as unknown as StreamTextFn
}

function streamTextWith(fullStream: AsyncIterable<TestPart>): StreamTextFn {
  return streamTextFrom(() => ({ fullStream }))
}

describe('testProviderConnection', () => {
  it('returns success: false when the stream throws before yielding anything', async () => {
    const result = await testProviderConnection(
      { ...BASE_CONFIG },
      undefined,
      streamTextWith(streamThatThrows('Failed to fetch (127.0.0.1:8098)')),
    )
    expect(result.success).toBe(false)
    expect(result.message).toContain('Failed to fetch')
    expect(result.message).toContain(`[${BASE_CONFIG.provider}]`)
  })

  it('returns success: false when the stream throws mid-stream after a partial chunk', async () => {
    const result = await testProviderConnection(
      { ...BASE_CONFIG },
      undefined,
      streamTextWith(streamThatYieldsThenThrows('partial', 'connection reset')),
    )
    expect(result.success).toBe(false)
    expect(result.message).toContain('connection reset')
    expect(result.message).toContain(`[${BASE_CONFIG.provider}]`)
  })

  it('returns success: false when the SDK invokes onError instead of throwing (real-world: OpenAI 404 on custom baseUrl)', async () => {
    const result = await testProviderConnection(
      { ...BASE_CONFIG },
      undefined,
      streamTextFrom((args) => {
        queueMicrotask(() => {
          args.onError?.({
            error: new Error(
              'AI_APICallError: Not Found (status 404) at https://api.openai.com/coolbro/responses',
            ),
          })
        })
        return { fullStream: streamOfChunks([]) }
      }),
    )
    expect(result.success).toBe(false)
    expect(result.message).toContain('AI_APICallError')
    expect(result.message).toContain('404')
    expect(result.message).toContain(`[${BASE_CONFIG.provider}]`)
  })

  it('returns success: true with a response preview when the stream yields chunks', async () => {
    const result = await testProviderConnection(
      { ...BASE_CONFIG },
      undefined,
      streamTextWith(streamOfChunks(['ok'])),
    )
    expect(result.success).toBe(true)
    expect(result.message).toContain('"ok"')
    expect(result.responseTime).toBeGreaterThanOrEqual(0)
  })

  it('rejects empty or whitespace-only text even when the stream finishes normally', async () => {
    for (const chunks of [[], [' ', '\n', '\t']]) {
      const result = await testProviderConnection(
        { ...BASE_CONFIG },
        undefined,
        streamTextWith(streamOfChunks(chunks)),
      )
      expect(result.success).toBe(false)
      expect(result.message).toContain('模型未返回有效文本')
    }
  })

  it('rejects errors and aborts after partial text', async () => {
    for (const part of [
      { type: 'error', error: new Error('connection reset') },
      { type: 'abort' },
    ] as TestPart[]) {
      const result = await testProviderConnection(
        { ...BASE_CONFIG },
        undefined,
        streamTextWith(
          streamOfParts([{ type: 'text-delta', text: 'ok' }, part]),
        ),
      )
      expect(result.success).toBe(false)
    }
  })

  it('requires a complete response with a normal finish reason', async () => {
    for (const reason of [
      undefined,
      'error',
      'length',
      'other',
      'content-filter',
    ]) {
      const parts: TestPart[] = [{ type: 'text-delta', text: 'ok' }]
      if (reason) parts.push({ type: 'finish', finishReason: reason })
      const result = await testProviderConnection(
        { ...BASE_CONFIG },
        undefined,
        streamTextWith(streamOfParts(parts)),
      )
      expect(result.success).toBe(false)
    }
  })

  it('truncates the response preview at 100 chars', async () => {
    const result = await testProviderConnection(
      { ...BASE_CONFIG },
      undefined,
      streamTextWith(streamOfChunks(['x'.repeat(200)])),
    )
    expect(result.success).toBe(true)
    expect(result.message).toContain(`${'x'.repeat(100)}...`)
  })
})

const servers: ReturnType<typeof Bun.serve>[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})
function localProvider(
  fetch: (request: Request) => Response | Promise<Response>,
) {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch })
  servers.push(server)
  return {
    server,
    config: { ...BASE_CONFIG, baseUrl: `http://127.0.0.1:${server.port}/v1` },
  }
}
function sse(content: string, complete = true) {
  const chunk = (delta: Record<string, string>, finishReason: string | null) =>
    `data: ${JSON.stringify({ id: 'probe', object: 'chat.completion.chunk', created: 1, model: 'test', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`
  return new Response(
    chunk({ content }, null) +
      (complete ? `${chunk({}, 'stop')}data: [DONE]\n\n` : ''),
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}
describe('provider probe with the real SDK and HTTP transport', () => {
  it('fails on timeout even when the provider has sent partial text', async () => {
    const { config } = localProvider(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"id":"probe","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}\n\n',
                ),
              )
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
    )
    const deadline = AbortSignal.timeout(50)
    const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(deadline)
    try {
      const result = await testProviderConnection(config)
      expect(result.success).toBe(false)
      expect(result.message).toContain('连接测试超时')
    } finally {
      timeout.mockRestore()
    }
  })

  it('fails when the configured URL refuses connections', async () => {
    const { server, config } = localProvider(() => sse('ok'))
    await server.stop(true)
    expect((await testProviderConnection(config)).success).toBe(false)
  })

  it('fails for HTTP errors, invalid payloads, empty replies and truncated streams', async () => {
    for (const response of [
      () =>
        Response.json({ error: { message: 'unauthorized' } }, { status: 401 }),
      () => new Response('Not found', { status: 404 }),
      () => new Response('<html>not a model</html>'),
      () => new Response(''),
      () => sse(''),
      () => sse('ok', false),
    ]) {
      const { config } = localProvider(response)
      expect((await testProviderConnection(config)).success).toBe(false)
    }
  })

  it('succeeds after a valid response from the configured endpoint', async () => {
    let requestBody: unknown
    let requestedPath = ''
    const { config } = localProvider(async (request) => {
      requestedPath = new URL(request.url).pathname
      requestBody = await request.json()
      return sse('ok')
    })
    const result = await testProviderConnection(config)
    expect(requestedPath).toBe('/v1/chat/completions')
    expect(requestBody).toMatchObject({
      model: BASE_CONFIG.model,
      stream: true,
      messages: [{ role: 'user', content: '请只回复：ok' }],
    })
    expect(result.success).toBe(true)
    expect(result.message).toContain('"ok"')
  })
})
