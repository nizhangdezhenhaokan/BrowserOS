/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { LLMHeadersSchema } from '@browseros/shared/schemas/llm'
import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  builtinVllmProvider,
  FIXED_VLLM_PROVIDER_ID,
  type FixedVllmConfig,
  loadFixedVllmConfig,
} from '../../lib/clients/llm/fixed-vllm-config'
import {
  dbProviderStore,
  type ProviderStore,
} from '../../lib/providers/provider-store'
import type { Env } from '../types'

const IdParamSchema = z.object({ providerId: z.string().min(1) })

const SetDefaultSchema = z.object({ providerId: z.string().min(1) })

/**
 * Mirrors the extension's provider config. `id` comes from the client rather
 * than the database so a provider keeps one identity across the extension, the
 * migration and this table, which is what makes re-importing idempotent.
 */
const UpsertProviderSchema = z.object({
  profileId: z.string().nullish(),
  type: z.string().min(1),
  name: z.string().min(1),
  baseUrl: z.string().nullish(),
  headers: LLMHeadersSchema.nullish(),
  modelId: z.string().min(1),
  supportsImages: z.boolean().optional(),
  contextWindow: z.number(),
  temperature: z.number().optional(),
  apiKey: z.string().nullish(),
  accessKeyId: z.string().nullish(),
  secretAccessKey: z.string().nullish(),
  sessionToken: z.string().nullish(),
  resourceName: z.string().nullish(),
  region: z.string().nullish(),
  reasoningEffort: z.string().nullish(),
  reasoningSummary: z.string().nullish(),
  createdAt: z.number().optional(),
})

/**
 * Bulk one-time import from extension storage.
 *
 * Insert-if-absent, not upsert: the app writes to this table directly, so a
 * second run must fill gaps without replacing a provider edited since. Each id
 * comes back in exactly one of the two lists so the caller can report what was
 * already present.
 */
const ImportProvidersSchema = z.object({
  providers: z.array(UpsertProviderSchema.extend({ id: z.string().min(1) })),
})

export function createProvidersRoutes(
  options: { store?: ProviderStore; fixedConfig?: FixedVllmConfig | null } = {},
) {
  const store = options.store ?? dbProviderStore
  const fixed =
    options.fixedConfig === undefined
      ? loadFixedVllmConfig()
      : options.fixedConfig
  const builtin = fixed ? builtinVllmProvider(fixed) : null
  const getDefault = async () => {
    const selected = await store.getDefault()
    return selected?.kind === 'llm' && selected.type === 'browseros'
      ? builtin
      : (selected ?? builtin)
  }

  return (
    new Hono<Env>()
      .get('/', async (c) => c.json({ providers: await store.list() }))
      // Runtime choices include the virtual model; `/` stays user-configured only.
      .get('/runtime', async (c) =>
        c.json({
          providers: [...(await store.list()), ...(builtin ? [builtin] : [])],
          builtinProviderId: builtin?.id ?? null,
        }),
      )
      // The one selected provider, of any kind. Kept ahead of /:providerId so
      // the literal path is not read as an id.
      .get('/default', async (c) => c.json({ provider: await getDefault() }))
      .put('/default', zValidator('json', SetDefaultSchema), async (c) => {
        const providerId = c.req.valid('json').providerId
        if (builtin && providerId === builtin.id) {
          await store.clearDefault()
          return c.json({ provider: builtin })
        }
        const updated = await store.setDefault(providerId)
        if (!updated) return c.json({ error: 'Unknown provider' }, 404)
        return c.json({ provider: await getDefault() })
      })
      .post('/import', zValidator('json', ImportProvidersSchema), async (c) => {
        const imported: string[] = []
        const skipped: string[] = []
        for (const provider of c.req.valid('json').providers) {
          if (provider.id === FIXED_VLLM_PROVIDER_ID) {
            skipped.push(provider.id)
            continue
          }
          const saved = await store.insertIfAbsent(provider)
          ;(saved ? imported : skipped).push(provider.id)
        }
        return c.json({ imported, skipped })
      })
      .get('/:providerId', zValidator('param', IdParamSchema), async (c) => {
        const provider = await store.get(c.req.valid('param').providerId)
        if (!provider) return c.json({ error: 'Unknown provider' }, 404)
        return c.json({ provider })
      })
      .put(
        '/:providerId',
        zValidator('param', IdParamSchema),
        zValidator('json', UpsertProviderSchema),
        async (c) => {
          if (c.req.valid('param').providerId === FIXED_VLLM_PROVIDER_ID) {
            return c.json({ error: 'Built-in provider is read-only' }, 403)
          }
          const provider = await store.upsert({
            ...c.req.valid('json'),
            id: c.req.valid('param').providerId,
          })
          return c.json({ provider })
        },
      )
      .delete('/:providerId', zValidator('param', IdParamSchema), async (c) => {
        const deleted = await store.remove(c.req.valid('param').providerId)
        if (!deleted) return c.json({ error: 'Unknown provider' }, 404)
        return c.json({ success: true })
      })
  )
}
