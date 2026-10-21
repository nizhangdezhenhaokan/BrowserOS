/** Standalone official HTTP Client entry; deliberately excludes application code. */
export * from './sdk/client'
export {
  A2A_PROTOCOL_VERSION,
  A2A_VERSION_HEADER,
  AGENT_CARD_PATH,
  HTTP_EXTENSION_HEADER,
} from './sdk/constants'
export type { TransportProtocolName } from './sdk/core'
export * from './sdk/errors'
export {
  canonicalizeAgentCard,
  generateAgentCardSignature,
  verifyAgentCardSignature,
} from './sdk/signature'
export { parseSseStream, type SseEvent } from './sdk/sse_utils'
export * from './sdk/types'
