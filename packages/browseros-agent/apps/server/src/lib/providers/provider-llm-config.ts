import type { LLMConfig } from '@browseros/shared/schemas/llm'
import type { ProviderRow } from '../db/schema'

/** 聊天和辅助生成共用同一份字段映射，认证信息仅在服务端使用。 */
export function providerRowToLlmConfig(row: ProviderRow): LLMConfig {
  return {
    provider: row.type as LLMConfig['provider'],
    providerId: row.id,
    model: row.modelId ?? undefined,
    apiKey: row.apiKey ?? undefined,
    baseUrl: row.baseUrl ?? undefined,
    headers: row.headers ?? undefined,
    resourceName: row.resourceName ?? undefined,
    region: row.region ?? undefined,
    accessKeyId: row.accessKeyId ?? undefined,
    secretAccessKey: row.secretAccessKey ?? undefined,
    sessionToken: row.sessionToken ?? undefined,
    reasoningEffort: row.reasoningEffort as LLMConfig['reasoningEffort'],
    reasoningSummary: row.reasoningSummary as LLMConfig['reasoningSummary'],
  }
}
