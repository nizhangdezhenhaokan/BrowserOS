import {
  RegisterA2AExpertSchema,
  UpdateA2AExpertSchema,
} from '@browseros/shared/schemas/a2a-agent'
import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import { A2AConfigurationError, normalizeA2AError } from '../../a2a'
import { type ExpertRegistry, publicExpert } from '../../a2a/experts/registry'
import { createExpertRegistry } from '../../a2a/experts/runtime'
import type { Env } from '../types'

const IdSchema = z.object({ id: z.string().uuid() })
function validate(result: { success: boolean }) {
  if (!result.success)
    return Response.json(
      new A2AConfigurationError(
        'Invalid expert registration',
        'A2A_INVALID_REQUEST',
      ).toJSON(),
      { status: 400 },
    )
  return undefined
}
export function createA2AExpertRoutes(
  registry: ExpertRegistry = createExpertRegistry(),
) {
  const app = new Hono<Env>()
  app.onError((error, c) => {
    const normalized =
      error instanceof HTTPException && error.status === 400
        ? new A2AConfigurationError(
            'Invalid expert registration',
            'A2A_INVALID_REQUEST',
          )
        : normalizeA2AError(error)
    return c.json(
      normalized.toJSON(),
      normalized.status as ContentfulStatusCode,
    )
  })
  return app
    .get('/', async (c) => c.json({ agents: await registry.list() }))
    .post(
      '/',
      zValidator('json', RegisterA2AExpertSchema, validate),
      async (c) =>
        c.json(
          {
            agent: await registry.register(
              c.req.valid('json'),
              c.req.raw.signal,
            ),
          },
          201,
        ),
    )
    .get('/:id', zValidator('param', IdSchema, validate), async (c) =>
      c.json({
        agent: publicExpert(await registry.get(c.req.valid('param').id)),
      }),
    )
    .put(
      '/:id',
      zValidator('param', IdSchema, validate),
      zValidator('json', UpdateA2AExpertSchema, validate),
      async (c) =>
        c.json({
          agent: await registry.update(
            c.req.valid('param').id,
            c.req.valid('json'),
            c.req.raw.signal,
          ),
        }),
    )
    .post('/:id/refresh', zValidator('param', IdSchema, validate), async (c) =>
      c.json({
        agent: await registry.refresh(
          c.req.valid('param').id,
          c.req.raw.signal,
        ),
      }),
    )
    .delete('/:id', zValidator('param', IdSchema, validate), async (c) => {
      await registry.get(c.req.valid('param').id)
      await registry.store.delete(c.req.valid('param').id)
      return c.json({ success: true })
    })
}
