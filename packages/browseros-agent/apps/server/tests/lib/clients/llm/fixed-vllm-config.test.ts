import { describe, expect, it } from 'bun:test'
import {
  FIXED_VLLM_PROVIDER_ID,
  loadFixedVllmConfig,
} from '../../../../src/lib/clients/llm/fixed-vllm-config'

describe('loadFixedVllmConfig', () => {
  it('uses the bundled model without environment overrides', () => {
    expect(loadFixedVllmConfig({})).toMatchObject({
      providerId: FIXED_VLLM_PROVIDER_ID,
      model: 'gemma-4-31B-it',
      baseUrl: 'http://10.208.211.245:28070/v1',
    })
  })

  it('creates one OpenAI-compatible provider', () => {
    expect(
      loadFixedVllmConfig({
        BROWSEROS_VLLM_BASE_URL: 'http://127.0.0.1:8000/v1/',
        BROWSEROS_VLLM_API_KEY: 'secret',
        BROWSEROS_VLLM_MODEL: 'Qwen/Qwen3-32B',
      }),
    ).toEqual({
      provider: 'openai-compatible',
      providerId: FIXED_VLLM_PROVIDER_ID,
      baseUrl: 'http://127.0.0.1:8000/v1',
      apiKey: 'secret',
      model: 'Qwen/Qwen3-32B',
    })
  })

  it('rejects an explicitly empty model', () => {
    expect(() =>
      loadFixedVllmConfig({
        BROWSEROS_VLLM_BASE_URL: 'http://127.0.0.1:8000/v1',
        BROWSEROS_VLLM_MODEL: '',
      }),
    ).toThrow('BROWSEROS_VLLM_MODEL')
  })
})
