/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { UIMessage } from 'ai'
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm'
import { type BrowserOsDatabase, getDb } from '../db'
import { type ConversationRow, conversations } from '../db/schema'
import { logger } from '../logger'

export type ConversationTargetType = 'browseros' | 'claude' | 'codex' | 'custom'

/** Row metadata without the message blob, for cheap history listing. */
export interface ConversationSummary {
  id: string
  title?: string
  lastUserMessage?: string
  origin?: string
  targetType: ConversationTargetType
  agentId?: string
  lastMessagedAt: number
  createdAt: number
  updatedAt: number
}

export interface ConversationDetail extends ConversationSummary {
  messages: UIMessage[]
}

export interface SaveConversationInput {
  id: string
  messages: UIMessage[]
  targetType: ConversationTargetType
  origin?: string
  agentId?: string
  /** Preserve an original timestamp when importing legacy conversations. */
  lastMessagedAt?: number
}

export interface ConversationStore {
  list(search?: string): Promise<ConversationSummary[]>
  get(id: string): Promise<ConversationDetail | null>
  save(input: SaveConversationInput): Promise<ConversationSummary>
  /**
   * Insert only when the conversation is absent; returns null if a row already
   * exists. Used for legacy import so a newer server row is never overwritten.
   */
  insertIfAbsent(
    input: SaveConversationInput,
  ): Promise<ConversationSummary | null>
  delete(id: string): Promise<boolean>
  rename(id: string, title: string): Promise<ConversationSummary | null>
  setGeneratedTitle(
    id: string,
    title: string,
    expected: Pick<ConversationDetail, 'title' | 'updatedAt'>,
  ): Promise<ConversationSummary | null>
}

const MAX_SNIPPET_CHARS = 200

// Older rows have no title. Derive it in SQLite so listing history still
// returns only summaries, without loading every transcript into the server.
const summaryTitle = sql<string | null>`coalesce(${conversations.title}, (
  select substr(trim((
    select group_concat(json_extract(part.value, '$.text'), ' ')
    from json_each(message.value, '$.parts') as part
    where json_extract(part.value, '$.type') = 'text'
  )), 1, ${MAX_SNIPPET_CHARS}) as first_text
  from json_each(${conversations.messages}) as message
  where json_extract(message.value, '$.role') = 'user'
    and first_text <> ''
  order by cast(message.key as integer)
  limit 1
))`

const SUMMARY_COLUMNS = {
  id: conversations.id,
  title: summaryTitle,
  lastUserMessage: conversations.lastUserMessage,
  origin: conversations.origin,
  targetType: conversations.targetType,
  agentId: conversations.agentId,
  lastMessagedAt: conversations.lastMessagedAt,
  createdAt: conversations.createdAt,
  updatedAt: conversations.updatedAt,
} as const

export class DbConversationStore implements ConversationStore {
  private readonly injectedDb?: BrowserOsDatabase
  private writeQueue: Promise<unknown> = Promise.resolve()

  constructor(options: { db?: BrowserOsDatabase } = {}) {
    this.injectedDb = options.db
  }

  // Resolve the shared handle lazily: routes (and this store) are constructed at
  // registration time, which can precede initializeDb().
  private get db(): BrowserOsDatabase {
    return this.injectedDb ?? getDb()
  }

  async list(search = ''): Promise<ConversationSummary[]> {
    const query = search.trim().toLowerCase()
    return this.db
      .select(SUMMARY_COLUMNS)
      .from(conversations)
      .where(
        query
          ? or(
              sql`instr(lower(coalesce(${conversations.title}, '')), ${query}) > 0`,
              sql`instr(lower(coalesce(${conversations.lastUserMessage}, '')), ${query}) > 0`,
              // Search actual message text, rather than serialized JSON keys, tool
              // payloads or attachments. Only matching summaries leave the server.
              sql`exists (
          select 1 from json_each(${conversations.messages}) as message,
            json_each(message.value, '$.parts') as part
          where json_extract(message.value, '$.role') in ('user', 'assistant')
            and json_extract(part.value, '$.type') = 'text'
            and instr(lower(json_extract(part.value, '$.text')), ${query}) > 0
        )`,
            )
          : undefined,
      )
      .orderBy(desc(conversations.lastMessagedAt))
      .all()
      .map(toSummary)
  }

  async get(id: string): Promise<ConversationDetail | null> {
    const row =
      this.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, id))
        .get() ?? null
    return row ? toDetail(row) : null
  }

  async save(input: SaveConversationInput): Promise<ConversationSummary> {
    return this.withWriteLock(async () => this.upsert(input, input.messages))
  }

  async insertIfAbsent(
    input: SaveConversationInput,
  ): Promise<ConversationSummary | null> {
    return this.withWriteLock(async () => {
      const existing = this.db
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.id, input.id))
        .get()
      if (existing) return null
      return this.upsert(input, input.messages)
    })
  }

  async delete(id: string): Promise<boolean> {
    return this.withWriteLock(async () => {
      const existing = this.db
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.id, id))
        .get()
      if (!existing) return false
      this.db.delete(conversations).where(eq(conversations.id, id)).run()
      logger.info('Conversation deleted', { conversationId: id })
      return true
    })
  }

  async rename(id: string, title: string): Promise<ConversationSummary | null> {
    return this.withWriteLock(async () => {
      const row = this.db
        .update(conversations)
        .set({ title, updatedAt: Date.now() })
        .where(eq(conversations.id, id))
        .returning(SUMMARY_COLUMNS)
        .get()
      return row ? toSummary(row) : null
    })
  }

  /** 原子检查旧标题和版本，避免慢速生成覆盖期间的手动编辑或重新创建已删除的对话。 */
  async setGeneratedTitle(
    id: string,
    title: string,
    expected: Pick<ConversationDetail, 'title' | 'updatedAt'>,
  ): Promise<ConversationSummary | null> {
    return this.withWriteLock(async () => {
      const row = this.db
        .update(conversations)
        .set({ title, updatedAt: Date.now() })
        .where(
          and(
            eq(conversations.id, id),
            eq(conversations.updatedAt, expected.updatedAt),
            or(
              isNull(conversations.title),
              eq(conversations.title, expected.title ?? ''),
            ),
          ),
        )
        .returning(SUMMARY_COLUMNS)
        .get()
      return row ? toSummary(row) : null
    })
  }

  private upsert(
    input: SaveConversationInput,
    messages: UIMessage[],
  ): ConversationSummary {
    const now = Date.now()
    const existing = this.db
      .select({
        createdAt: conversations.createdAt,
        title: conversations.title,
      })
      .from(conversations)
      .where(eq(conversations.id, input.id))
      .get()
    const row: ConversationRow = {
      id: input.id,
      title: existing?.title ?? extractFirstUserText(messages) ?? null,
      messages,
      lastUserMessage: extractLastUserText(messages) ?? null,
      origin: input.origin ?? null,
      targetType: input.targetType,
      agentId: input.agentId ?? null,
      lastMessagedAt: input.lastMessagedAt ?? now,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    this.db
      .insert(conversations)
      .values(row)
      .onConflictDoUpdate({
        target: conversations.id,
        set: {
          title: row.title,
          messages: row.messages,
          lastUserMessage: row.lastUserMessage,
          origin: row.origin,
          targetType: row.targetType,
          agentId: row.agentId,
          lastMessagedAt: row.lastMessagedAt,
          updatedAt: row.updatedAt,
        },
      })
      .run()
    return toSummary(row)
  }

  private withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(fn, fn)
    this.writeQueue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}

type SummaryFields = Omit<ConversationRow, 'messages'>

function toSummary(row: SummaryFields): ConversationSummary {
  return {
    id: row.id,
    title: row.title ?? undefined,
    lastUserMessage: row.lastUserMessage ?? undefined,
    origin: row.origin ?? undefined,
    targetType: row.targetType,
    agentId: row.agentId ?? undefined,
    lastMessagedAt: row.lastMessagedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function toDetail(row: ConversationRow): ConversationDetail {
  return {
    ...toSummary(row),
    title: row.title ?? extractFirstUserText(row.messages),
    messages: row.messages,
  }
}

function extractFirstUserText(messages: UIMessage[]): string | undefined {
  for (const message of messages) {
    if (message.role !== 'user') continue
    const text = message.parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join(' ')
      .trim()
    if (text) return text.slice(0, MAX_SNIPPET_CHARS)
  }
  return undefined
}

function extractLastUserText(messages: UIMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role !== 'user') continue
    const text = message.parts
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join(' ')
      .trim()
    if (text) return text.slice(0, MAX_SNIPPET_CHARS)
  }
  return undefined
}
