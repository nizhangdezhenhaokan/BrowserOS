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
import type { Env } from '../types'
import { ConversationIdParamSchema } from '../utils/validation'

type ConversationRouteStore = Pick<
  ConversationStore,
  'list' | 'get' | 'delete' | 'insertIfAbsent' | 'rename'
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
  } = {},
) {
  const store = options.store ?? new DbConversationStore()

  return new Hono<Env>()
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
