import {
  A2ANetworkError,
  type A2ANetworkOptions,
  fetchPinnedA2A,
  A2ANetworkPolicy as NetworkPolicy,
  httpUrl as parseHttpUrl,
} from '@browseros/harness-experts/a2a-client/network-policy'
import { abortable } from './abort'
import { A2AClientError, A2AConfigurationError } from './errors'

export type { A2ANetworkOptions }

/** 旧 Server 继续使用原错误类型及取消等待语义。 */
function legacyError(error: unknown): never {
  if (error instanceof A2ANetworkError) {
    if (error.status === 400)
      throw new A2AConfigurationError(error.message, error.code)
    throw new A2AClientError(error.code, error.message, error.status)
  }
  throw error
}

export function httpUrl(value: string) {
  try {
    return parseHttpUrl(value)
  } catch (error) {
    legacyError(error)
  }
}

export class A2ANetworkPolicy {
  private readonly policy: NetworkPolicy

  constructor(options: A2ANetworkOptions = {}) {
    try {
      this.policy = new NetworkPolicy(options)
    } catch (error) {
      legacyError(error)
    }
  }

  async authorize(url: URL, signal: AbortSignal) {
    try {
      return await abortable(this.policy.authorize(url, signal), signal)
    } catch (error) {
      legacyError(error)
    }
  }

  async fetch(
    fetchImpl: typeof fetch,
    input: RequestInfo | URL,
    init: RequestInit,
    signal: AbortSignal,
  ) {
    const url = httpUrl(input instanceof Request ? input.url : String(input))
    const destination = await this.authorize(url, signal)
    return fetchPinnedA2A(fetchImpl, url, destination, init, signal)
  }
}
