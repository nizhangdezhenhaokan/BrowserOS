import { describe, expect, it, mock } from 'bun:test'
import { FIXED_VLLM_PROVIDER_ID } from '../../../src/lib/clients/llm/fixed-vllm-config'

const calls: Record<string, unknown>[] = []
mock.module('../../../src/lib/clients/llm/refine-prompt', () => ({
  refinePrompt: async (config: Record<string, unknown>) => {
    calls.push(config)
    return { success: true, refined: 'Refined prompt' }
  },
}))

const { createRefinePromptRoutes } = await import(
  '../../../src/api/routes/refine-prompt'
)

describe('built-in prompt refinement', () => {
  it('resolves the built-in endpoint and credentials on the server', async () => {
    const response = await createRefinePromptRoutes().request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Check mail',
        name: 'Morning brief',
        providerId: FIXED_VLLM_PROVIDER_ID,
        provider: 'openai-compatible',
        model: 'stale-client-model',
      }),
    })
    expect(response.status).toBe(200)
    expect(calls[0]).toMatchObject({
      providerId: FIXED_VLLM_PROVIDER_ID,
      model: 'gemma-4-31B-it',
      baseUrl: 'http://10.208.211.245:28070/v1',
    })
    expect(calls[0].apiKey).toBeTruthy()
    expect(await response.json()).toEqual({
      success: true,
      refined: 'Refined prompt',
    })
  })
})
