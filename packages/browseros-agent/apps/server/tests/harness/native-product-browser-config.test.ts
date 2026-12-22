import { expect, test } from 'bun:test'
import {
  DEEPSEEK_V41_FLASH_MODEL_ID,
  DEEPSEEK_V41_FLASH_PROMPT_REVISION,
} from '@browseros/harness-models/deepseek-input-estimate'
import {
  readNativeProductBrowserOptions,
  readNativeProductExpertModelOptions,
} from '../../src/harness/native-product-browser-config'

const config = {
  HARNESS_NATIVE_BROWSER_PRESET: '1',
  HARNESS_NATIVE_BROWSER_PROMPT_REVISION: DEEPSEEK_V41_FLASH_PROMPT_REVISION,
  HARNESS_NATIVE_BROWSER_BASE_URL: 'https://provider.invalid/v1',
  HARNESS_NATIVE_BROWSER_API_KEY: 'test-browser-key',
}

test('只有显式启用才使用固定路由', async () => {
  await expect(readNativeProductBrowserOptions({})).resolves.toBeUndefined()
  await expect(
    readNativeProductBrowserOptions({
      ...config,
      HARNESS_NATIVE_BROWSER_PRESET: '0',
    }),
  ).resolves.toBeUndefined()
  await expect(
    readNativeProductBrowserOptions({
      ...config,
      HARNESS_NATIVE_BROWSER_PRESET: 'yes',
    }),
  ).rejects.toThrow('启用值无效')
})

test('固定路由捕获同一份凭据，端点与凭据版本独立', async () => {
  const environment = { ...config }
  const route = await readNativeProductBrowserOptions(environment)
  if (!route) throw new Error('缺少已启用的路由')
  expect(route.model.modelId).toBe(DEEPSEEK_V41_FLASH_MODEL_ID)
  expect(route.onGrant).toBeUndefined()
  expect(JSON.stringify(route)).not.toContain(
    config.HARNESS_NATIVE_BROWSER_API_KEY,
  )
  environment.HARNESS_NATIVE_BROWSER_API_KEY = 'another-browser-key'
  const signal = new AbortController().signal
  await expect(
    route.credentialSource(route.credentialRef, signal),
  ).resolves.toMatchObject({
    key: config.HARNESS_NATIVE_BROWSER_API_KEY,
  })
  const identical = await readNativeProductBrowserOptions({
    ...environment,
    HARNESS_NATIVE_BROWSER_BASE_URL: `${config.HARNESS_NATIVE_BROWSER_BASE_URL}/`,
  })
  expect(identical?.provider.providerRevision).toBe(
    route.provider.providerRevision,
  )
  const changed = await readNativeProductBrowserOptions({
    ...environment,
    HARNESS_NATIVE_BROWSER_BASE_URL: 'https://other-provider.invalid/v1',
  })
  expect(changed?.provider.providerRevision).not.toBe(
    route.provider.providerRevision,
  )
})

test('仅启用专家模型时独立取凭据，未启用任务时保留 Browser 原容量', async () => {
  const only = {
    HARNESS_NATIVE_EXPERT_MODEL_PRESET: '1',
    HARNESS_NATIVE_EXPERT_MODEL_PROMPT_REVISION:
      DEEPSEEK_V41_FLASH_PROMPT_REVISION,
    HARNESS_NATIVE_EXPERT_MODEL_BASE_URL:
      config.HARNESS_NATIVE_BROWSER_BASE_URL,
    HARNESS_NATIVE_EXPERT_MODEL_API_KEY: 'test-expert-model',
  }
  expect(await readNativeProductBrowserOptions(only)).toBeUndefined()
  expect(await readNativeProductExpertModelOptions(config)).toBeUndefined()
  expect(
    (await readNativeProductBrowserOptions(config))?.model.maxOutputTokens,
  ).toBe(256)
  expect(
    (await readNativeProductBrowserOptions(config, true))?.model
      .maxOutputTokens,
  ).toBe(8192)
  const route = await readNativeProductExpertModelOptions({
    ...config,
    ...only,
  })
  expect(route?.model.maxOutputTokens).toBe(8192)
  expect(route?.credentialRef).toBe('HARNESS_NATIVE_EXPERT_MODEL_API_KEY')
  expect(JSON.stringify(route)).not.toContain('test-expert-model')
  await expect(
    readNativeProductExpertModelOptions({
      ...config,
      ...only,
      HARNESS_NATIVE_EXPERT_MODEL_API_KEY: undefined,
    }),
  ).rejects.toThrow('Native Expert Preset 启动凭据缺失或无效')
})

test('托管别名不能代替模板版本，缺失与非法凭据在启动时拒绝', async () => {
  for (const revision of [undefined, 'deepseek-flash']) {
    await expect(
      readNativeProductBrowserOptions({
        ...config,
        HARNESS_NATIVE_BROWSER_PROMPT_REVISION: revision,
      }),
    ).rejects.toThrow('固定模板版本')
  }
  for (const key of [undefined, '', 'padded key', 'x\r\ny', 'x'.repeat(4097)]) {
    await expect(
      readNativeProductBrowserOptions({
        ...config,
        HARNESS_NATIVE_BROWSER_API_KEY: key,
      }),
    ).rejects.toThrow('启动凭据缺失或无效')
  }
})

test('地址校验不回显配置值', async () => {
  for (const baseURL of [
    'bad-url',
    'http://provider.invalid/v1',
    'https://user:secret@provider.invalid',
    'https://provider.invalid/?secret=1',
    'https://provider.invalid/#secret',
  ]) {
    await expect(
      readNativeProductBrowserOptions({
        ...config,
        HARNESS_NATIVE_BROWSER_BASE_URL: baseURL,
      }),
    ).rejects.toThrow(/^DeepSeek 服务地址无效$/)
  }
})
