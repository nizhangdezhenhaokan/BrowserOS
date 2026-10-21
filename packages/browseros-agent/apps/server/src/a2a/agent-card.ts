import { z } from 'zod'
import { A2AClientError } from './errors'
import { DefaultAgentCardResolver } from './sdk/client'
import { isLegacyAgentCard } from './sdk/compat/v0_3/client'
import { AgentCard } from './sdk/types'

const CommonSchema = z
  .object({
    name: z.string().trim().min(1),
    version: z.string().min(1),
    description: z.string(),
    capabilities: z
      .object({
        streaming: z.boolean().optional(),
        pushNotifications: z.boolean().optional(),
        extendedAgentCard: z.boolean().optional(),
        extensions: z
          .array(
            z
              .object({
                uri: z.string().min(1),
                required: z.boolean().optional(),
              })
              .passthrough(),
          )
          .optional(),
      })
      .passthrough(),
    defaultInputModes: z.array(z.string().min(1)),
    defaultOutputModes: z.array(z.string().min(1)),
    skills: z.array(
      z
        .object({
          id: z.string().min(1),
          name: z.string().min(1),
          description: z.string(),
          tags: z.array(z.string()),
        })
        .passthrough(),
    ),
    securitySchemes: z
      .record(z.string(), z.record(z.string(), z.unknown()))
      .optional(),
  })
  .passthrough()
const V1Schema = CommonSchema.extend({
  supportedInterfaces: z
    .array(
      z
        .object({
          url: z.url(),
          protocolBinding: z.string().min(1),
          protocolVersion: z.string().min(1),
          tenant: z.string().optional(),
        })
        .passthrough(),
    )
    .min(1),
})
const LegacySchema = CommonSchema.extend({
  url: z.url(),
  protocolVersion: z.string().optional(),
  preferredTransport: z.string().optional(),
})

/** Validate wire data before the upstream codecs coerce strings, enums and booleans. */
export class ValidatedAgentCardResolver extends DefaultAgentCardResolver {
  override normalizeAgentCard(raw: unknown): AgentCard {
    const legacy = isLegacyAgentCard(raw)
    if (legacy && !this.options?.legacyCompat?.enabled) {
      throw new A2AClientError(
        'A2A_LEGACY_DISABLED',
        'A2A v0.3 compatibility must be explicitly enabled',
        422,
      )
    }
    const result = (legacy ? LegacySchema : V1Schema).safeParse(raw)
    if (!result.success)
      throw new A2AClientError(
        'A2A_INVALID_CARD',
        'Remote Agent Card does not match the A2A schema',
      )
    return legacy
      ? super.normalizeAgentCard(result.data)
      : AgentCard.fromJSON(result.data)
  }
}

/** Bound the discovery body before JSON parsing. */
export async function boundedCardResponse(
  response: Response,
  maxBytes = 1_048_576,
): Promise<Response> {
  if (!response.ok) return response
  if (!response.body)
    throw new A2AClientError(
      'A2A_INVALID_CARD',
      'Agent Card response has no body',
    )
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxBytes)
        throw new A2AClientError(
          'A2A_INVALID_CARD',
          'Agent Card exceeds the size limit',
        )
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new A2AClientError(
      'A2A_INVALID_CARD',
      'Agent Card response is not valid JSON',
    )
  }
  return new Response(bytes, {
    status: response.status,
    headers: response.headers,
  })
}
