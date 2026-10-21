import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { streamSSE } from 'hono/streaming'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import {
  type A2AClientService,
  A2AConfigurationError,
  normalizeA2AError,
} from '../../a2a'
import {
  AgentCard,
  CancelTaskRequest,
  GetTaskRequest,
  Message,
  SendMessageRequest,
  StreamResponse,
  Task,
} from '../../a2a/sdk/types'
import { createServerA2AService } from '../services/a2a'
import type { Env } from '../types'

const MetadataSchema = z.record(z.string(), z.unknown())
const TimeoutSchema = z.number().int().min(1).max(3_600_000).optional()
function validateRequest(result: { success: boolean }) {
  if (!result.success)
    return Response.json(
      new A2AConfigurationError(
        'Invalid A2A request',
        'A2A_INVALID_REQUEST',
      ).toJSON(),
      { status: 400 },
    )
  return undefined
}
const RemoteSchema = z
  .object({
    baseUrl: z.url(),
    cardPath: z.string().optional(),
    preferredTransports: z.array(z.enum(['JSONRPC', 'HTTP+JSON'])).optional(),
    legacyCompat: z.boolean().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    extensions: z.array(z.string().min(1)).optional(),
    allowedOrigins: z.array(z.url()).optional(),
  })
  .strict()
const PartSchema = z
  .object({
    text: z.string().optional(),
    raw: z.string().optional(),
    url: z.url().optional(),
    data: z.unknown().optional(),
    mediaType: z.string().optional(),
    filename: z.string().optional(),
    metadata: MetadataSchema.optional(),
  })
  .strict()
  .refine(
    (part) =>
      ['text', 'raw', 'url', 'data'].filter(
        (key) => part[key as keyof typeof part] != null,
      ).length === 1,
    'A message part must contain exactly one of text, raw, url or data',
  )
const SendSchema = z
  .object({
    remote: RemoteSchema,
    timeoutMs: TimeoutSchema,
    params: z
      .object({
        tenant: z.string().optional(),
        message: z
          .object({
            messageId: z
              .string()
              .min(1)
              .default(() => crypto.randomUUID()),
            role: z.literal('ROLE_USER').default('ROLE_USER'),
            parts: z.array(PartSchema).min(1),
            contextId: z.string().optional(),
            taskId: z.string().optional(),
            metadata: MetadataSchema.optional(),
            extensions: z.array(z.string()).optional(),
            referenceTaskIds: z.array(z.string()).optional(),
          })
          .strict(),
        configuration: z
          .object({
            acceptedOutputModes: z.array(z.string()).optional(),
            historyLength: z.number().int().nonnegative().optional(),
            returnImmediately: z.boolean().optional(),
          })
          .strict()
          .optional(),
        metadata: MetadataSchema.optional(),
      })
      .strict(),
  })
  .strict()
const TaskSchema = z
  .object({
    remote: RemoteSchema,
    timeoutMs: TimeoutSchema,
    params: z
      .object({
        id: z.string().min(1),
        tenant: z.string().optional(),
        historyLength: z.number().int().nonnegative().optional(),
        metadata: MetadataSchema.optional(),
      })
      .strict(),
  })
  .strict()

/** HTTP adapter only. Harness callers use A2AClientService directly. */
export function createA2ARoutes(
  service: A2AClientService = createServerA2AService(),
) {
  const app = new Hono<Env>()
  app.onError((error, c) => {
    const result =
      error instanceof HTTPException && error.status === 400
        ? new A2AConfigurationError(
            'Invalid A2A request',
            'A2A_INVALID_REQUEST',
          )
        : normalizeA2AError(error)
    return c.json(result.toJSON(), result.status as ContentfulStatusCode)
  })
  return app
    .post(
      '/discover',
      zValidator(
        'json',
        z.object({ remote: RemoteSchema, timeoutMs: TimeoutSchema }).strict(),
        validateRequest,
      ),
      async (c) => {
        const { remote, timeoutMs } = c.req.valid('json')
        const { card, protocol } = await service.createClient(remote, {
          signal: c.req.raw.signal,
          timeoutMs,
        })
        return c.json({ card: AgentCard.toJSON(card), protocol })
      },
    )
    .post(
      '/messages/send',
      zValidator('json', SendSchema, validateRequest),
      async (c) => {
        const { remote, params, timeoutMs } = c.req.valid('json')
        const result = await service.sendMessage(
          remote,
          SendMessageRequest.fromJSON(params),
          { signal: c.req.raw.signal, timeoutMs },
        )
        return c.json({
          result:
            'messageId' in result
              ? Message.toJSON(result)
              : Task.toJSON(result),
        })
      },
    )
    .post(
      '/messages/stream',
      zValidator('json', SendSchema, validateRequest),
      async (c) => {
        const { remote, params, timeoutMs } = c.req.valid('json')
        const abort = new AbortController()
        const signal = AbortSignal.any([c.req.raw.signal, abort.signal])
        const connection = await service.createClient(remote, {
          signal,
          timeoutMs,
        })
        return streamSSE(c, async (stream) => {
          stream.onAbort(() => abort.abort())
          try {
            for await (const event of service.sendMessageStream(
              connection,
              SendMessageRequest.fromJSON(params),
              { signal, timeoutMs },
            )) {
              await stream.writeSSE({
                event: event.payload?.$case ?? 'message',
                data: JSON.stringify(StreamResponse.toJSON(event)),
              })
            }
            await stream.writeSSE({ event: 'done', data: '{}' })
          } catch (error) {
            if (!abort.signal.aborted && !c.req.raw.signal.aborted) {
              await stream.writeSSE({
                event: 'error',
                data: JSON.stringify(normalizeA2AError(error).toJSON()),
              })
            }
          } finally {
            abort.abort()
          }
        })
      },
    )
    .post(
      '/tasks/get',
      zValidator('json', TaskSchema, validateRequest),
      async (c) => {
        const { remote, params, timeoutMs } = c.req.valid('json')
        return c.json({
          task: Task.toJSON(
            await service.getTask(remote, GetTaskRequest.fromJSON(params), {
              signal: c.req.raw.signal,
              timeoutMs,
            }),
          ),
        })
      },
    )
    .post(
      '/tasks/cancel',
      zValidator('json', TaskSchema, validateRequest),
      async (c) => {
        const { remote, params, timeoutMs } = c.req.valid('json')
        return c.json({
          task: Task.toJSON(
            await service.cancelTask(
              remote,
              CancelTaskRequest.fromJSON(params),
              {
                signal: c.req.raw.signal,
                timeoutMs,
              },
            ),
          ),
        })
      },
    )
}
