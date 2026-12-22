import { expect, test } from 'bun:test'
import { DEEPSEEK_V41_FLASH_PROMPT_REVISION } from '@browseros/harness-models/deepseek-input-estimate'
import {
  chatBudget,
  chatDefinition,
  readNativeProductChatOptions,
} from '../../src/harness/native-product-chat-config'

const identity = { profileId: 'p', subjectId: 'signed' }
const config = {
  HARNESS_NATIVE_CHAT_PRESET: '1',
  HARNESS_NATIVE_CHAT_PROFILE_ID: 'p',
  HARNESS_NATIVE_CHAT_SUBJECT_ID: 'signed',
  HARNESS_NATIVE_CHAT_BASE_URL: 'https://chat.invalid/v1',
  HARNESS_NATIVE_CHAT_PROMPT_REVISION: DEEPSEEK_V41_FLASH_PROMPT_REVISION,
  HARNESS_NATIVE_CHAT_API_KEY: 'synthetic-chat-key',
}
test('Browser 和专家均不默认启用普通对话，必须独立授权当前 Profile 与主体', async () => {
  for (const environment of [
    {},
    {
      HARNESS_NATIVE_BROWSER_PRESET: '1',
      HARNESS_NATIVE_EXPERT_MODEL_PRESET: '1',
    },
    { ...config, HARNESS_NATIVE_CHAT_PRESET: '0' },
    { ...config, HARNESS_NATIVE_CHAT_PROFILE_ID: 'q' },
    { ...config, HARNESS_NATIVE_CHAT_SUBJECT_ID: 'other' },
  ])
    expect(
      await readNativeProductChatOptions(environment, identity),
    ).toBeUndefined()
  for (const invalid of [
    { HARNESS_NATIVE_CHAT_PRESET: 'true' },
    { HARNESS_NATIVE_CHAT_PROFILE_ID: '' },
    { HARNESS_NATIVE_CHAT_SUBJECT_ID: undefined },
    {
      HARNESS_NATIVE_CHAT_API_KEY: undefined,
      HARNESS_NATIVE_BROWSER_API_KEY: 'browser',
    },
    { HARNESS_NATIVE_CHAT_BASE_URL: 'http://remote.invalid' },
    { HARNESS_NATIVE_CHAT_PROMPT_REVISION: 'other' },
  ])
    await expect(
      readNativeProductChatOptions({ ...config, ...invalid }, identity),
    ).rejects.toThrow()
})
test('普通对话模型使用独立引用，禁止工具与委派，模型密钥不出配置闭包', async () => {
  const options = await readNativeProductChatOptions(config, identity)
  expect(options?.profileBinding).toEqual(identity)
  expect(options?.model.credentialRef).toBe('HARNESS_NATIVE_CHAT_API_KEY')
  expect(options?.model.provider.providerId).toBe('native-chat-deepseek')
  expect(JSON.stringify(options)).not.toContain(
    config.HARNESS_NATIVE_CHAT_API_KEY,
  )
  expect(chatDefinition.tools).toEqual([])
  expect(chatDefinition.delegationTargets).toEqual([])
  expect(chatBudget.maxToolCalls).toBe(0)
})
