import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'

mock.module('@/modules/browseros/agent-server-url.helpers', () => ({
  resolveAgentServerUrlWithRetry: mock(async () => 'http://127.0.0.1:9999'),
}))

const removeExecutionHistory = mock(async () => {})
mock.module('@/lib/execution-history/storage', () => ({
  removeConversationExecutionHistory: removeExecutionHistory,
}))

const {
  fetchServerConversations,
  fetchServerConversation,
  deleteServerConversation,
  renameServerConversation,
} = await import('./conversations.hooks')

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const originalFetch = globalThis.fetch

describe('server conversations api', () => {
  beforeEach(() => {
    removeExecutionHistory.mockClear()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('lists conversations, defaulting a missing snippet to empty', async () => {
    const fetchMock = mock((_input: RequestInfo | URL) =>
      Promise.resolve(
        jsonResponse({
          conversations: [
            { id: 'a', lastMessagedAt: 2, lastUserMessage: 'hi' },
            { id: 'b', lastMessagedAt: 1 },
          ],
        }),
      ),
    )
    globalThis.fetch = fetchMock as never

    expect(await fetchServerConversations()).toEqual([
      { id: 'a', lastMessagedAt: 2, lastUserMessage: 'hi' },
      { id: 'b', lastMessagedAt: 1, lastUserMessage: '' },
    ])
    const url = new URL(fetchMock.mock.calls[0]?.[0] as string)
    expect(`${url.origin}${url.pathname}`).toBe(
      'http://127.0.0.1:9999/conversations',
    )
    expect(url.search).toBe('')
  })

  it('loads a conversation and returns null on 404', async () => {
    globalThis.fetch = mock(async () =>
      jsonResponse({
        conversation: {
          id: 'a',
          messages: [{ id: 'm', role: 'user', parts: [] }],
        },
      }),
    ) as never
    expect((await fetchServerConversation('a'))?.messages).toHaveLength(1)

    globalThis.fetch = mock(async () =>
      jsonResponse({ error: 'Unknown conversation' }, 404),
    ) as never
    expect(await fetchServerConversation('missing')).toBeNull()
  })

  it('passes the search term to the server without filtering content-only matches by title', async () => {
    const fetchMock = mock(async () =>
      jsonResponse({
        conversations: [
          {
            id: 'a',
            title: '季度审查',
            lastUserMessage: '谢谢',
            lastMessagedAt: 1,
          },
        ],
      }),
    )
    globalThis.fetch = fetchMock as never
    const results = await fetchServerConversations('  采购发票  ')
    const requestUrl = new URL(
      (fetchMock.mock.calls[0] as unknown as [string])[0],
    )
    expect(requestUrl.searchParams.get('q')).toBe('采购发票')
    expect(results).toMatchObject([{ id: 'a', title: '季度审查' }])
  })

  it('sends title changes through PATCH and reports failures', async () => {
    const fetchMock = mock(async () =>
      jsonResponse({ conversation: { id: 'a', title: 'Review' } }),
    )
    globalThis.fetch = fetchMock as never
    await renameServerConversation({ conversationId: 'a', title: 'Review' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ]
    expect(url).toBe('http://127.0.0.1:9999/conversations/a')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body as string)).toEqual({ title: 'Review' })
    globalThis.fetch = mock(async () => jsonResponse({}, 500)) as never
    await expect(
      renameServerConversation({ conversationId: 'a', title: 'Review' }),
    ).rejects.toThrow()
  })

  it('deletes then clears execution history, tolerating a 404', async () => {
    globalThis.fetch = mock(async () =>
      jsonResponse({ success: true }),
    ) as never
    await deleteServerConversation('a')
    expect(removeExecutionHistory).toHaveBeenCalledWith('a')

    removeExecutionHistory.mockClear()
    globalThis.fetch = mock(async () =>
      jsonResponse({ error: 'Unknown conversation' }, 404),
    ) as never
    await deleteServerConversation('missing')
    expect(removeExecutionHistory).toHaveBeenCalledWith('missing')
  })

  it('throws when the list request fails', async () => {
    globalThis.fetch = mock(async () =>
      jsonResponse({ error: 'boom' }, 500),
    ) as never
    await expect(fetchServerConversations()).rejects.toThrow(
      'Failed to load conversations (500)',
    )
  })
})
