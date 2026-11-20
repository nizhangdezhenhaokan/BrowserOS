/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { zValidator } from '@hono/zod-validator'
import type { UIMessage } from 'ai'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  type ConversationStore,
  DbConversationStore,
} from '../../lib/conversations/conversation-store'
import {
  conversationTitleFailure,
  generateConversationTitle,
  InvalidConversationTitleError,
  needsConversationTitle,
  normalizeConversationTitle,
} from '../../lib/conversations/conversation-title'
import { logger } from '../../lib/logger'
import type { Env } from '../types'
import { ConversationIdParamSchema } from '../utils/validation'

type ConversationRouteStore = Pick<
  ConversationStore,
  'list' | 'get' | 'delete' | 'insertIfAbsent' | 'rename' | 'setGeneratedTitle'
>

const ImportConversationSchema = z.object({
  messages: z.array(
    z.custom<UIMessage>((value) => typeof value === 'object' && value !== null),
  ),
  lastMessagedAt: z.number().optional(),
  targetType: z.enum(['browseros', 'claude', 'codex']).optional(),
  origin: z.string().optional(),
  agentId: z.string().optional(),
})

export function createConversationRoutes(
  options: {
    store?: ConversationRouteStore
    beforeDelete?: (id: string) => Promise<void>
    browserosId?: string
    generateTitle?: (messages: UIMessage[]) => Promise<string>
  } = {},
) {
  const store = options.store ?? new DbConversationStore()
  const generateTitle =
    options.generateTitle ??
    ((messages: UIMessage[]) =>
      generateConversationTitle(messages, { browserosId: options.browserosId }))
  // 同一窗口重挂载或多个窗口同时打开时，共用一次生成。
  const titleRequests = new Map<
    string,
    Promise<Awaited<ReturnType<typeof store.get>>>
  >()

  return new Hono<Env>()
    .post(
      '/:conversationId/title',
      zValidator('param', ConversationIdParamSchema),
      async (c): Promise<Response> => {
        const { conversationId } = c.req.valid('param')
        let pending = titleRequests.get(conversationId)
        if (!pending) {
          pending = (async () => {
            const conversation = await store.get(conversationId)
            if (!conversation || !needsConversationTitle(conversation))
              return conversation
            const title = normalizeConversationTitle(
              await generateTitle(conversation.messages),
            )
            if (title === conversation.title)
              throw new InvalidConversationTitleError(
                'Title repeats the old title',
              )
            await store.setGeneratedTitle(conversationId, title, conversation)
            return store.get(conversationId)
          })()
          titleRequests.set(conversationId, pending)
        }
        try {
          const conversation = await pending
          if (!conversation)
            return c.json({ error: 'Unknown conversation' }, 404)
          return c.json({
            conversation: { id: conversation.id, title: conversation.title },
          })
        } catch (error) {
          const failure = conversationTitleFailure(error)
          logger.warn('Conversation title generation failed', {
            conversationId,
            code: failure.code,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          })
          return Response.json(
            { error: failure.error, code: failure.code },
            { status: failure.status },
          )
        } finally {
          if (titleRequests.get(conversationId) === pending)
            titleRequests.delete(conversationId)
        }
      },
    )
    .get(
      '/',
      zValidator(
        'query',
        z.object({ q: z.string().trim().max(500).optional() }),
      ),
      async (c) =>
        c.json({ conversations: await store.list(c.req.valid('query').q) }),
    )
    .patch(
      '/:conversationId',
      zValidator('param', ConversationIdParamSchema),
      zValidator(
        'json',
        z.object({ title: z.string().trim().min(1).max(200) }),
      ),
      async (c) => {
        const conversation = await store.rename(
          c.req.valid('param').conversationId,
          c.req.valid('json').title,
        )
        if (!conversation) return c.json({ error: 'Unknown conversation' }, 404)
        return c.json({ conversation })
      },
    )
    .get(
      '/:conversationId',
      zValidator('param', ConversationIdParamSchema),
      async (c) => {
        const conversation = await store.get(
          c.req.valid('param').conversationId,
        )
        if (!conversation) return c.json({ error: 'Unknown conversation' }, 404)
        return c.json({ conversation })
      },
    )
    .put(
      '/:conversationId',
      zValidator('param', ConversationIdParamSchema),
      zValidator('json', ImportConversationSchema),
      async (c) => {
        const { conversationId } = c.req.valid('param')
        const body = c.req.valid('json')
        // Import must never clobber a newer server row for the same id, so this
        // is insert-if-absent, not an upsert.
        const conversation = await store.insertIfAbsent({
          id: conversationId,
          messages: body.messages,
          targetType: body.targetType ?? 'browseros',
          origin: body.origin,
          agentId: body.agentId,
          lastMessagedAt: body.lastMessagedAt,
        })
        return c.json({ conversation, imported: conversation !== null })
      },
    )
    .delete(
      '/:conversationId',
      zValidator('param', ConversationIdParamSchema),
      async (c) => {
        const { conversationId } = c.req.valid('param')
        await options.beforeDelete?.(conversationId)
        const deleted = await store.delete(conversationId)
        if (!deleted) return c.json({ error: 'Unknown conversation' }, 404)
        return c.json({ success: true })
      },
    )
}
