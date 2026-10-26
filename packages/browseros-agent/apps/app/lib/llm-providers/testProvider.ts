import { TIMEOUTS } from '@browseros/shared/constants/timeouts'
import type { LlmProviderConfig } from './types'

/**
 * @public
 */
export interface TestResult {
  success: boolean
  message: string
  responseTime?: number
}

/**
 * Test a provider connection via the agent server's /test-provider endpoint.
 * Sends a model request through the local server using the supplied configuration.
 * @public
 */
export async function testProvider(
  provider: LlmProviderConfig,
  agentServerUrl: string,
): Promise<TestResult> {
  const startTime = performance.now()

  try {
    const response = await fetch(`${agentServerUrl}/test-provider`, {
      method: 'POST',
      signal: AbortSignal.timeout(
        TIMEOUTS.TEST_PROVIDER + TIMEOUTS.LOCAL_SERVICE_REQUEST,
      ),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // Lets the server fill a blank key from this provider's saved,
        // redacted credential when testing an existing provider.
        providerId: provider.id,
        provider: provider.type,
        model: provider.modelId,
        apiKey: provider.apiKey,
        baseUrl: provider.baseUrl,
        headers: provider.headers,
        // Azure
        resourceName: provider.resourceName,
        // Bedrock
        region: provider.region,
        accessKeyId: provider.accessKeyId,
        secretAccessKey: provider.secretAccessKey,
        sessionToken: provider.sessionToken,
      }),
    })

    const result: unknown = await response.json()
    const responseTime = Math.round(performance.now() - startTime)
    if (
      !result ||
      typeof result !== 'object' ||
      !('success' in result) ||
      typeof result.success !== 'boolean' ||
      !('message' in result) ||
      typeof result.message !== 'string' ||
      !result.message.trim()
    ) {
      return {
        success: false,
        message: `本地 GensideAI 服务返回了无效的测试结果（HTTP ${response.status}）。`,
        responseTime,
      }
    }
    return {
      success: response.ok && result.success === true,
      message:
        !response.ok && result.success
          ? `连接测试失败（HTTP ${response.status}），请检查服务状态。`
          : result.message,
      responseTime:
        'responseTime' in result &&
        typeof result.responseTime === 'number' &&
        Number.isFinite(result.responseTime) &&
        result.responseTime >= 0
          ? result.responseTime
          : responseTime,
    }
  } catch (error) {
    // Any throw at this layer means the client could not complete the
    // round-trip to the local BrowserOS server that hosts
    // /test-provider (network failure, CORS, response body not
    // JSON, ...). Server-side test failures are prefixed with the
    // provider name inside the response body and are returned via
    // the happy path above; they never reach this catch. Distinguish
    // the two so users don't read "Failed to fetch (127.0.0.1:9200)"
    // as "BrowserOS dropped the port I typed" (see issue #1844).
    const responseTime = Math.round(performance.now() - startTime)
    const detail = error instanceof Error ? error.message : String(error)

    return {
      success: false,
      message:
        `无法连接本地 GensideAI 服务：${agentServerUrl}。` +
        `请确认服务正在运行后重试。（${detail}）`,
      responseTime,
    }
  }
}
