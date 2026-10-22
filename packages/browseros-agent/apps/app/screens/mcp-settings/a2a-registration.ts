import type {
  A2AExpertRemote,
  RegisterA2AExpert,
} from '@browseros/shared/schemas/a2a-agent'

export const DEFAULT_CARD_PATH = '/.well-known/agent-card.json'

export function resolveCardPath(baseUrl: string, override?: string) {
  if (override !== undefined) return override.trim()
  try {
    return new URL(baseUrl).pathname.endsWith('.json') ? '' : DEFAULT_CARD_PATH
  } catch {
    return DEFAULT_CARD_PATH
  }
}

export function registrationInput(
  form: {
    name: string
    baseUrl: string
    cardPath?: string
    token: string
    clearCredentials: boolean
    legacy: boolean
    origins: string
  },
  original?: Omit<A2AExpertRemote, 'headers'>,
): RegisterA2AExpert {
  const baseUrl = form.baseUrl.trim()
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new Error('请输入完整的智能体 URL，例如 https://expert.example.com')
  }
  if (!['http:', 'https:'].includes(url.protocol))
    throw new Error('智能体 URL 必须使用 http 或 https')
  const bearer = form.token.trim().replace(/^Bearer\s+/i, '')
  const cardPath = resolveCardPath(baseUrl, form.cardPath)
  const origins = form.origins
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  return {
    name: form.name.trim() || undefined,
    baseUrl,
    // Keep absent defaults absent on edits, so a rename does not invalidate task routing.
    cardPath:
      original &&
      original.cardPath === undefined &&
      cardPath === DEFAULT_CARD_PATH
        ? undefined
        : cardPath,
    legacyCompat:
      original && original.legacyCompat === undefined && !form.legacy
        ? undefined
        : form.legacy,
    allowedOrigins:
      original && original.allowedOrigins === undefined && !origins.length
        ? undefined
        : origins,
    headers: bearer
      ? { Authorization: `Bearer ${bearer}` }
      : form.clearCredentials
        ? {}
        : undefined,
  }
}
