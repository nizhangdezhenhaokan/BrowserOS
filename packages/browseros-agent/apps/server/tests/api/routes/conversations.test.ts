import { describe, expect, it } from 'bun:test'
import type { UIMessage } from 'ai'
import { createConversationRoutes } from '../../../src/api/routes/conversations'
import type {
  ConversationDetail,
  ConversationStore,
  ConversationSummary,
  SaveConversationInput,
} from '../../../src/lib/conversations/conversation-store'

const CONVERSATION_ID = '00000000-0000-4000-8000-000000000001'

describe('conversation routes', () => {
  it('generates a topic title for legacy history and keeps it on reopening', async () => {
    const store = new MemoryConversationStore([
      detail(CONVERSATION_ID, '金沙江有场战役叫什么'),
    ])
    let count = 0
    const routes = createConversationRoutes({
      store,
      generateTitle: async () => {
        count++
        return '金沙江战役介绍'
      },
    })
    for (let index = 0; index < 2; index++) {
      const response = await routes.request(`/${CONVERSATION_ID}/title`, {
        method: 'POST',
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        conversation: { title: '金沙江战役介绍' },
      })
    }
    expect(count).toBe(1)
  })

  it('preserves a manual title changed while generation is running', async () => {
    const store = new MemoryConversationStore([
      detail(CONVERSATION_ID, '原问题'),
    ])
    const routes = createConversationRoutes({
      store,
      generateTitle: async () => {
        await store.rename(CONVERSATION_ID, '用户自定义标题')
        return '自动生成的主题'
      },
    })
    const response = await routes.request(`/${CONVERSATION_ID}/title`, {
      method: 'POST',
    })
    expect(await response.json()).toMatchObject({
      conversation: { title: '用户自定义标题' },
    })
  })

  it('coalesces concurrent title requests and reports model failures without changing history', async () => {
    const store = new MemoryConversationStore([
      detail(CONVERSATION_ID, '原问题'),
    ])
    const started = Promise.withResolvers<void>()
    const result = Promise.withResolvers<string>()
    let count = 0
    const routes = createConversationRoutes({
      store,
      generateTitle: async () => {
        count++
        started.resolve()
        return result.promise
      },
    })
    const one = routes.request(`/${CONVERSATION_ID}/title`, { method: 'POST' })
    await started.promise
    const two = routes.request(`/${CONVERSATION_ID}/title`, { method: 'POST' })
    // 等两个请求完成异步参数校验并进入处理器，再结束共用的模型请求。
    await new Promise<void>((resolve) => setImmediate(resolve))
    result.reject(new Error('model unavailable'))
    expect((await one).status).toBe(502)
    expect((await two).status).toBe(502)
    expect(count).toBe(1)
    expect((await store.get(CONVERSATION_ID))?.messages[0].id).toBe('u1')
  })

  it('rejects a copied first message and handles unknown or deleted conversations', async () => {
    const conversation = detail(CONVERSATION_ID, '原问题')
    conversation.title = '原问题'
    const store = new MemoryConversationStore([conversation])
    const copiedTitleRoutes = createConversationRoutes({
      store,
      generateTitle: async () => '原问题',
    })
    expect(
      (
        await copiedTitleRoutes.request(`/${CONVERSATION_ID}/title`, {
          method: 'POST',
        })
      ).status,
    ).toBe(502)
    const deletedRoutes = createConversationRoutes({
      store,
      generateTitle: async () => {
        await store.delete(CONVERSATION_ID)
        return '概括后的主题'
      },
    })
    for (let index = 0; index < 2; index++) {
      expect(
        (
          await deletedRoutes.request(`/${CONVERSATION_ID}/title`, {
            method: 'POST',
          })
        ).status,
      ).toBe(404)
    }
    expect(await store.get(CONVERSATION_ID)).toBeNull()
  })

  it('reports timeout details and allows retry without changing the old title', async () => {
    const conversation = detail(CONVERSATION_ID, '原问题')
    conversation.title = '原问题'
    const store = new MemoryConversationStore([conversation])
    let calls = 0
    const routes = createConversationRoutes({
      store,
      generateTitle: async () => {
        if (++calls === 1) throw new DOMException('secret URL', 'TimeoutError')
        return '问题主题概述'
      },
    })
    const failed = await routes.request(`/${CONVERSATION_ID}/title`, {
      method: 'POST',
    })
    expect(failed.status).toBe(504)
    expect(await failed.json()).toEqual({
      code: 'TITLE_TIMEOUT',
      error: '生成标题超时，请检查模型服务连接后重试。',
    })
    expect((await store.get(CONVERSATION_ID))?.title).toBe('原问题')
    const retried = await routes.request(`/${CONVERSATION_ID}/title`, {
      method: 'POST',
    })
    expect(retried.status).toBe(200)
    expect(await retried.json()).toMatchObject({
      conversation: { title: '问题主题概述' },
    })
  })

  it('lists conversation summaries', async () => {
    const store = new MemoryConversationStore([
      detail(CONVERSATION_ID, 'latest question'),
    ])
    const routes = createConversationRoutes({ store })

    const response = await routes.request('/')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      conversations: [
        { id: CONVERSATION_ID, lastUserMessage: 'latest question' },
      ],
    })
  })

  it('accepts a trimmed content search and rejects overly long queries', async () => {
    const store = new MemoryConversationStore([detail(CONVERSATION_ID, 'hi')])
    let search: string | undefined
    const list = store.list.bind(store)
    store.list = async (query?: string) => {
      search = query
      return list()
    }
    const routes = createConversationRoutes({ store })
    expect((await routes.request('/?q=%20%E5%8F%91%E7%A5%A8%20')).status).toBe(
      200,
    )
    expect(search).toBe('发票')
    expect((await routes.request(`/?q=${'x'.repeat(501)}`)).status).toBe(400)
  })

  it('loads a conversation with its full message blob', async () => {
    const store = new MemoryConversationStore([detail(CONVERSATION_ID, 'hi')])
    const routes = createConversationRoutes({ store })

    const response = await routes.request(`/${CONVERSATION_ID}`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      conversation: { id: CONVERSATION_ID, messages: [{ id: 'u1' }] },
    })
  })

  it('returns 404 for an unknown conversation', async () => {
    const routes = createConversationRoutes({
      store: new MemoryConversationStore([]),
    })
    expect((await routes.request(`/${CONVERSATION_ID}`)).status).toBe(404)
  })

  it('rejects a non-uuid conversation id', async () => {
    const routes = createConversationRoutes({
      store: new MemoryConversationStore([]),
    })
    expect((await routes.request('/not-a-uuid')).status).toBe(400)
  })

  it('deletes a conversation', async () => {
    const store = new MemoryConversationStore([detail(CONVERSATION_ID, 'hi')])
    const routes = createConversationRoutes({ store })

    expect(
      (await routes.request(`/${CONVERSATION_ID}`, { method: 'DELETE' }))
        .status,
    ).toBe(200)
    expect(
      (await routes.request(`/${CONVERSATION_ID}`, { method: 'DELETE' }))
        .status,
    ).toBe(404)
  })

  it('waits for a live run to finish teardown before deleting its saved row', async () => {
    const store = new MemoryConversationStore([detail(CONVERSATION_ID, 'hi')])
    const routes = createConversationRoutes({
      store,
      beforeDelete: async (id) => {
        // Model a final save during asynchronous run cancellation.
        await Promise.resolve()
        expect(await store.get(id)).not.toBeNull()
        await store.save({ id, messages: [], targetType: 'browseros' })
      },
    })
    expect(
      (await routes.request(`/${CONVERSATION_ID}`, { method: 'DELETE' }))
        .status,
    ).toBe(200)
    expect(await store.get(CONVERSATION_ID)).toBeNull()
  })

  it('renames a conversation without changing messages and validates titles', async () => {
    const store = new MemoryConversationStore([detail(CONVERSATION_ID, 'hi')])
    const routes = createConversationRoutes({ store })
    const rename = (id: string, title: string) =>
      routes.request(`/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      })
    expect((await rename(CONVERSATION_ID, '  财务审核  ')).status).toBe(200)
    expect(await store.get(CONVERSATION_ID)).toMatchObject({
      title: '财务审核',
      messages: [{ id: 'u1' }],
    })
    expect((await rename(CONVERSATION_ID, '   ')).status).toBe(400)
    expect((await rename(CONVERSATION_ID, 'x'.repeat(201))).status).toBe(400)
    expect((await rename('not-a-uuid', 'title')).status).toBe(400)
    expect(
      (await rename('00000000-0000-4000-8000-000000000099', 'title')).status,
    ).toBe(404)
  })

  it('imports a conversation via put, preserving lastMessagedAt', async () => {
    const store = new MemoryConversationStore([])
    const routes = createConversationRoutes({ store })

    const response = await routes.request(`/${CONVERSATION_ID}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
        ],
        lastMessagedAt: 42,
      }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      imported: true,
      conversation: {
        id: CONVERSATION_ID,
        lastMessagedAt: 42,
        targetType: 'browseros',
      },
    })
    expect((await store.get(CONVERSATION_ID))?.messages).toHaveLength(1)
  })

  it('does not overwrite an existing conversation on import', async () => {
    const store = new MemoryConversationStore([
      detail(CONVERSATION_ID, 'newer'),
    ])
    const routes = createConversationRoutes({ store })

    const response = await routes.request(`/${CONVERSATION_ID}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'legacy', role: 'user', parts: [] }],
        lastMessagedAt: 1,
      }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ imported: false })
    expect((await store.get(CONVERSATION_ID))?.messages[0]?.id).toBe('u1')
  })
})

function detail(id: string, lastUserMessage: string): ConversationDetail {
  const messages: UIMessage[] = [
    {
      id: 'u1',
      role: 'user',
      parts: [{ type: 'text', text: lastUserMessage }],
    },
  ]
  return {
    id,
    lastUserMessage,
    targetType: 'browseros',
    lastMessagedAt: 1,
    createdAt: 1,
    updatedAt: 1,
    messages,
  }
}

class MemoryConversationStore
  implements
    Pick<
      ConversationStore,
      'list' | 'get' | 'save' | 'insertIfAbsent' | 'delete'
    >
{
  private readonly byId = new Map<string, ConversationDetail>()

  constructor(seed: ConversationDetail[]) {
    for (const conversation of seed)
      this.byId.set(conversation.id, conversation)
  }

  async list(): Promise<ConversationSummary[]> {
    return [...this.byId.values()]
  }

  async get(id: string): Promise<ConversationDetail | null> {
    const row = this.byId.get(id)
    return row ? { ...row } : null
  }

  async save(input: SaveConversationInput): Promise<ConversationSummary> {
    const timestamp = input.lastMessagedAt ?? 1
    const conversation: ConversationDetail = {
      id: input.id,
      messages: input.messages,
      targetType: input.targetType,
      origin: input.origin,
      agentId: input.agentId,
      lastUserMessage: undefined,
      lastMessagedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    this.byId.set(input.id, conversation)
    return conversation
  }

  async insertIfAbsent(
    input: SaveConversationInput,
  ): Promise<ConversationSummary | null> {
    if (this.byId.has(input.id)) return null
    return this.save(input)
  }

  async delete(id: string): Promise<boolean> {
    return this.byId.delete(id)
  }

  async rename(id: string, title: string): Promise<ConversationSummary | null> {
    const conversation = this.byId.get(id)
    if (!conversation) return null
    conversation.title = title
    return conversation
  }

  async setGeneratedTitle(
    id: string,
    title: string,
    expected: Pick<ConversationDetail, 'title' | 'updatedAt'>,
  ): Promise<ConversationSummary | null> {
    const current = this.byId.get(id)
    if (
      !current ||
      current.title !== expected.title ||
      current.updatedAt !== expected.updatedAt
    )
      return null
    return this.rename(id, title)
  }
}
