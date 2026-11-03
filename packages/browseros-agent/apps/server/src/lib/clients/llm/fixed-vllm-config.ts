/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { LLM_PROVIDERS, type LLMConfig } from '@browseros/shared/schemas/llm'
import type { PublicProviderRow } from '../../providers/provider-store'

export const FIXED_VLLM_PROVIDER_ID = 'browseros-fixed-vllm'

export type FixedVllmConfig = Required<
  Pick<LLMConfig, 'provider' | 'providerId' | 'model' | 'baseUrl'>
> &
  Pick<LLMConfig, 'apiKey'>

/**
 * Server-owned fallback. Credentials and the endpoint never enter the user
 * provider store or the public model metadata.
 */
export function loadFixedVllmConfig(
  env: Record<string, string | undefined> = {
    BROWSEROS_VLLM_BASE_URL: process.env.BROWSEROS_VLLM_BASE_URL,
    BROWSEROS_VLLM_MODEL: process.env.BROWSEROS_VLLM_MODEL,
    BROWSEROS_VLLM_API_KEY: process.env.BROWSEROS_VLLM_API_KEY,
  },
): FixedVllmConfig {
  const baseUrl = (
    env.BROWSEROS_VLLM_BASE_URL ?? 'http://10.208.211.245:28070/v1'
  ).trim()
  const model = (env.BROWSEROS_VLLM_MODEL ?? 'gemma-4-31B-it').trim()
  const apiKey = (env.BROWSEROS_VLLM_API_KEY ?? 'xixian-sjailab@245').trim()

  if (!baseUrl) {
    throw new Error(
      'BROWSEROS_VLLM_BASE_URL is required when fixed vLLM is configured',
    )
  }
  if (!model) {
    throw new Error(
      'BROWSEROS_VLLM_MODEL is required when fixed vLLM is configured',
    )
  }

  const parsedUrl = new URL(baseUrl)
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('BROWSEROS_VLLM_BASE_URL must use http or https')
  }

  return {
    provider: LLM_PROVIDERS.OPENAI_COMPATIBLE,
    providerId: FIXED_VLLM_PROVIDER_ID,
    model,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    ...(apiKey && { apiKey }),
  }
}

/** Safe model-picker metadata; never returned by the configured-provider list. */
export function builtinVllmProvider(
  config: FixedVllmConfig,
): PublicProviderRow {
  return {
    id: config.providerId,
    kind: 'llm',
    type: config.provider,
    name: config.model,
    modelId: config.model,
    profileId: null,
    isDefault: false,
    createdAt: 0,
    updatedAt: 0,
    baseUrl: null,
    headers: null,
    supportsImages: true,
    contextWindow: 32768,
    temperature: 0.2,
    resourceName: null,
    region: null,
    reasoningEffort: null,
    reasoningSummary: null,
    workingDirectory: null,
    customConfig: null,
    hasApiKey: false,
    hasAccessKeyId: false,
    hasSecretAccessKey: false,
    hasSessionToken: false,
  }
}
