import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UIMessage } from 'ai'
import { eq } from 'drizzle-orm'
import { DbConversationStore } from '../../../src/lib/conversations/conversation-store'
import { closeDb, getDb, initializeDb } from '../../../src/lib/db'
import { conversations } from '../../../src/lib/db/schema'

describe('DbConversationStore', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    closeDb()
    // Release Bun's remaining SQLite statements before Windows removes the files.
    if (process.platform === 'win32') Bun.gc(true)
    await Promise.all(
      tempDirs.map((dir) =>
        rm(dir, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 50,
        }),
      ),
    )
    tempDirs.length = 0
  })

  test('round-trips the full message blob through get', async () => {
    const store = createStore()
    const messages = [userMessage('u1', 'hello'), assistantMessage('a1', 'hi')]
    await store.save({ id: CONVERSATION_ID, messages, targetType: 'browseros' })

    const detail = await store.get(CONVERSATION_ID)
    expect(detail?.messages).toEqual(messages)
    expect(detail?.targetType).toBe('browseros')
    expect(await store.get('00000000-0000-4000-8000-0000000000ff')).toBeNull()
  })

  test('stores generated titles without moving history order or changing messages', async () => {
    const store = createStore()
    const saved = await store.save({
      id: CONVERSATION_ID,
      messages: [userMessage('u1', '金沙江有场战役叫什么')],
      targetType: 'browseros',
      lastMessagedAt: 123,
    })
    expect(
      await store.setGeneratedTitle(CONVERSATION_ID, '金沙江战役介绍', saved),
    ).toMatchObject({ title: '金沙江战役介绍', lastMessagedAt: 123 })
    expect(
      (await store.get(CONVERSATION_ID))?.messages[0].parts[0],
    ).toMatchObject({ text: '金沙江有场战役叫什么' })
  })

  test('rejects generated titles after manual edits or deletion', async () => {
    const store = createStore()
    const saved = await store.save({
      id: CONVERSATION_ID,
      messages: [userMessage('u1', '原问题')],
      targetType: 'browseros',
    })
    await store.rename(CONVERSATION_ID, '用户自定义标题')
    expect(
      await store.setGeneratedTitle(CONVERSATION_ID, '自动生成标题', saved),
    ).toBeNull()
    expect((await store.get(CONVERSATION_ID))?.title).toBe('用户自定义标题')
    await store.delete(CONVERSATION_ID)
    expect(
      await store.setGeneratedTitle(CONVERSATION_ID, '自动生成标题', saved),
    ).toBeNull()
    expect(await store.get(CONVERSATION_ID)).toBeNull()
  })

  test('list returns summaries without the message blob, newest first', async () => {
    const store = createStore()
    await store.save({
      id: idFor(1),
      messages: [userMessage('u1', 'first')],
      targetType: 'browseros',
    })
    await sleep(5)
    await store.save({
      id: idFor(2),
      messages: [userMessage('u2', 'second')],
      targetType: 'browseros',
    })

    const summaries = await store.list()
    expect(summaries.map((s) => s.id)).toEqual([idFor(2), idFor(1)])
    expect('messages' in summaries[0]).toBe(false)
    expect(summaries[0].lastUserMessage).toBe('second')
  })

  test('search finds older user text, assistant replies and custom titles, returning only summaries', async () => {
    const store = createStore()
    await store.save({
      id: idFor(1),
      targetType: 'browseros',
      lastMessagedAt: 1,
      messages: [
        userMessage('u1', `${'前文'.repeat(120)}需要核对采购发票`),
        assistantMessage('a1', 'The invoice REFERENCE is 审核编号甲'),
        userMessage('u2', '谢谢，下一步呢'),
      ],
    })
    await store.rename(idFor(1), '季度审查')
    await store.save({
      id: idFor(2),
      targetType: 'browseros',
      lastMessagedAt: 2,
      messages: [userMessage('u3', '普通聊天')],
    })
    for (const query of ['采购发票', '审核编号甲', ' reference ', '季度审查']) {
      const results = await store.list(query)
      expect(results.map((item) => item.id)).toEqual([idFor(1)])
      expect('messages' in results[0]).toBe(false)
    }
    expect((await store.list('普通聊天')).map((item) => item.id)).toEqual([
      idFor(2),
    ])
    expect((await store.list('   ')).map((item) => item.id)).toEqual([
      idFor(2),
      idFor(1),
    ])
    expect(await store.list('不存在的内容')).toEqual([])
  })

  test('search uses literal text rather than JSON keys, attachments or wildcard syntax', async () => {
    const store = createStore()
    await store.save({
      id: CONVERSATION_ID,
      targetType: 'browseros',
      messages: [
        {
          id: 'secret-message-id',
          role: 'assistant',
          parts: [
            { type: 'text', text: '费率 5%_ 特殊字符\n第二行 "精确内容"' },
            {
              type: 'file',
              mediaType: 'text/plain',
              url: 'https://example.test/attachment-only-token',
            },
          ],
        },
      ],
    })
    expect((await store.list('5%_')).map((item) => item.id)).toEqual([
      CONVERSATION_ID,
    ])
    expect((await store.list('"精确内容"')).map((item) => item.id)).toEqual([
      CONVERSATION_ID,
    ])
    for (const query of [
      'secret-message-id',
      'attachment-only-token',
      'parts',
      "' OR 1=1 --",
    ]) {
      expect(await store.list(query)).toEqual([])
    }
    await store.save({
      id: CONVERSATION_ID,
      targetType: 'browseros',
      messages: [userMessage('new', '新内容')],
    })
    expect(await store.list('精确内容')).toEqual([])
    await store.delete(CONVERSATION_ID)
    expect(await store.list('新内容')).toEqual([])
  })

  test('save upserts messages while preserving createdAt', async () => {
    const store = createStore()
    const first = await store.save({
      id: CONVERSATION_ID,
      messages: [userMessage('u1', 'one')],
      targetType: 'browseros',
    })
    await sleep(5)
    const second = await store.save({
      id: CONVERSATION_ID,
      messages: [userMessage('u1', 'one'), assistantMessage('a1', 'two')],
      targetType: 'browseros',
    })

    expect(second.createdAt).toBe(first.createdAt)
    expect(second.updatedAt).toBeGreaterThan(first.updatedAt)
    expect(second.lastMessagedAt).toBeGreaterThan(first.lastMessagedAt)
    expect((await store.get(CONVERSATION_ID))?.messages).toHaveLength(2)
  })

  test('lastUserMessage reflects the most recent user turn', async () => {
    const store = createStore()
    await store.save({
      id: CONVERSATION_ID,
      messages: [
        userMessage('u1', 'q1'),
        assistantMessage('a1', 'ans1'),
        userMessage('u2', 'q2'),
        assistantMessage('a2', 'ans2'),
      ],
      targetType: 'browseros',
    })

    const summaries = await store.list()
    expect(summaries[0].lastUserMessage).toBe('q2')
    expect(summaries[0].title).toBe('q1')
  })

  test('default title stays on the first question after follow-ups and reopening', async () => {
    const store = createStore()
    const messages = [userMessage('u1', '你现在有什么技能')]
    expect(
      await store.save({
        id: CONVERSATION_ID,
        messages,
        targetType: 'browseros',
      }),
    ).toMatchObject({ title: '你现在有什么技能' })
    messages.push(
      assistantMessage('a1', 'Here are my skills'),
      userMessage('u2', '你执行了python代码了吗'),
    )
    await store.save({ id: CONVERSATION_ID, messages, targetType: 'browseros' })
    const reopened = new DbConversationStore()
    expect((await reopened.list())[0]).toMatchObject({
      title: '你现在有什么技能',
      lastUserMessage: '你执行了python代码了吗',
    })
    expect((await reopened.get(CONVERSATION_ID))?.title).toBe(
      '你现在有什么技能',
    )
  })

  test('legacy untitled rows derive the first nonempty user text without changing messages or timestamps', async () => {
    const store = createStore()
    const messages: UIMessage[] = [
      assistantMessage('a0', 'Welcome'),
      userMessage('u0', '   '),
      {
        id: 'file',
        role: 'user',
        parts: [
          {
            type: 'file',
            mediaType: 'image/png',
            url: 'data:image/png;base64,AA==',
          },
        ],
      },
      {
        id: 'u1',
        role: 'user',
        parts: [
          { type: 'text', text: '  First' },
          { type: 'text', text: 'question  ' },
        ],
      },
      userMessage('u2', 'Last question'),
    ]
    const saved = await store.save({
      id: CONVERSATION_ID,
      messages,
      targetType: 'browseros',
      lastMessagedAt: 123,
    })
    // Simulate a row written before automatic titles were introduced.
    getDb()
      .update(conversations)
      .set({ title: null })
      .where(eq(conversations.id, CONVERSATION_ID))
      .run()
    expect((await store.list())[0]).toMatchObject({
      title: 'First question',
      lastMessagedAt: 123,
      updatedAt: saved.updatedAt,
    })
    expect(await store.get(CONVERSATION_ID)).toMatchObject({
      title: 'First question',
      messages,
    })
    expect((await store.rename(CONVERSATION_ID, 'Custom title'))?.title).toBe(
      'Custom title',
    )
    expect((await store.list())[0].title).toBe('Custom title')
  })

  test('empty conversations get a title once user text arrives, limited to the summary length', async () => {
    const store = createStore()
    expect(
      (
        await store.save({
          id: CONVERSATION_ID,
          messages: [],
          targetType: 'browseros',
        })
      ).title,
    ).toBeUndefined()
    await store.save({
      id: CONVERSATION_ID,
      messages: [userMessage('u1', '问'.repeat(250))],
      targetType: 'browseros',
    })
    expect((await store.list())[0].title).toBe('问'.repeat(200))
  })

  test('save persists agent metadata for acp display copies', async () => {
    const store = createStore()
    await store.save({
      id: CONVERSATION_ID,
      messages: [userMessage('u1', 'run this'), assistantMessage('a1', 'ok')],
      targetType: 'claude',
      agentId: 'agent-1',
    })
    // A later ACP turn overwrites with the full in-memory thread.
    await store.save({
      id: CONVERSATION_ID,
      messages: [
        userMessage('u1', 'run this'),
        assistantMessage('a1', 'ok'),
        userMessage('u2', 'next'),
      ],
      targetType: 'claude',
      agentId: 'agent-1',
    })

    const detail = await store.get(CONVERSATION_ID)
    expect(detail?.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2'])
    expect(detail?.targetType).toBe('claude')
    expect(detail?.agentId).toBe('agent-1')
  })

  test('save preserves an explicit lastMessagedAt for imports', async () => {
    const store = createStore()
    await store.save({
      id: CONVERSATION_ID,
      messages: [userMessage('u1', 'legacy')],
      targetType: 'browseros',
      lastMessagedAt: 12345,
    })

    const summaries = await store.list()
    expect(summaries[0]?.lastMessagedAt).toBe(12345)
  })

  test('insertIfAbsent inserts when absent and skips when present', async () => {
    const store = createStore()

    expect(
      await store.insertIfAbsent({
        id: CONVERSATION_ID,
        messages: [userMessage('u1', 'hi')],
        targetType: 'browseros',
      }),
    ).not.toBeNull()
    expect(
      await store.insertIfAbsent({
        id: CONVERSATION_ID,
        messages: [userMessage('u2', 'again')],
        targetType: 'browseros',
      }),
    ).toBeNull()

    const detail = await store.get(CONVERSATION_ID)
    expect(detail?.messages.map((message) => message.id)).toEqual(['u1'])
  })

  test('delete removes the record', async () => {
    const store = createStore()
    await store.save({
      id: CONVERSATION_ID,
      messages: [userMessage('u1', 'hello')],
      targetType: 'browseros',
    })

    expect(await store.delete(CONVERSATION_ID)).toBe(true)
    expect(await store.delete(CONVERSATION_ID)).toBe(false)
    expect(await store.get(CONVERSATION_ID)).toBeNull()
  })

  test('rename preserves messages and ordering, and survives subsequent turns', async () => {
    const store = createStore()
    const messages = [userMessage('u1', 'original question')]
    await store.save({
      id: CONVERSATION_ID,
      messages,
      targetType: 'browseros',
      lastMessagedAt: 123,
    })
    expect(await store.rename('missing', 'title')).toBeNull()
    expect(await store.rename(CONVERSATION_ID, '财务审核')).toMatchObject({
      title: '财务审核',
      lastMessagedAt: 123,
    })
    expect((await store.get(CONVERSATION_ID))?.messages).toEqual(messages)
    await store.save({
      id: CONVERSATION_ID,
      messages: [...messages, userMessage('u2', 'follow up')],
      targetType: 'browseros',
    })
    expect((await store.list())[0].title).toBe('财务审核')
    expect((await store.get(CONVERSATION_ID))?.title).toBe('财务审核')
  })

  test('history survives closing and reopening the database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'browseros-conversations-durable-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'db', 'browseros.sqlite')
    const messages = [userMessage('u1', 'persist me')]

    const first = initializeDb({ dbPath })
    await new DbConversationStore({ db: first.db }).save({
      id: CONVERSATION_ID,
      messages,
      targetType: 'browseros',
    })
    await new DbConversationStore({ db: first.db }).rename(
      CONVERSATION_ID,
      '持久化标题',
    )
    closeDb()

    const reopened = initializeDb({ dbPath })
    const detail = await new DbConversationStore({ db: reopened.db }).get(
      CONVERSATION_ID,
    )
    expect(detail?.messages).toEqual(messages)
    expect(detail?.title).toBe('持久化标题')
  })

  function createStore(): DbConversationStore {
    const dir = mkdtempSync(join(tmpdir(), 'browseros-conversations-test-'))
    tempDirs.push(dir)
    const handle = initializeDb({ dbPath: join(dir, 'db', 'browseros.sqlite') })
    return new DbConversationStore({ db: handle.db })
  }
})

const CONVERSATION_ID = '00000000-0000-4000-8000-000000000001'

function idFor(n: number): string {
  return `00000000-0000-4000-8000-00000000000${n}`
}

function userMessage(id: string, text: string): UIMessage {
  return { id, role: 'user', parts: [{ type: 'text', text }] }
}

function assistantMessage(id: string, text: string): UIMessage {
  return { id, role: 'assistant', parts: [{ type: 'text', text }] }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
