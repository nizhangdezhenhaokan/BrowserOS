import {
  AgentCardError,
  LegacySchema,
  readCardBytes,
  V1Schema,
} from '@browseros/harness-experts/a2a-client/agent-card'
import { A2AClientError } from './errors'
import { DefaultAgentCardResolver } from './sdk/client'
import { isLegacyAgentCard } from './sdk/compat/v0_3/client'
import { AgentCard } from './sdk/types'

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
  let bytes: Uint8Array<ArrayBuffer>
  try {
    bytes = await readCardBytes(response, maxBytes)
  } catch (error) {
    if (error instanceof AgentCardError)
      throw new A2AClientError('A2A_INVALID_CARD', error.message)
    throw error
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
