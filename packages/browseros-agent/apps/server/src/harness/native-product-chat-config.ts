import type { AgentDefinition } from '@browseros/harness-preset/schema'
import { CHAT_TURN_AGENT } from '@browseros/harness-protocol/app/chat-turn'
import {
  type NativeProfileBinding,
  NativeProfileBindingSchema,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import type { NativeProductBrowserOptions } from './native-product-browser'
import { readLoopModel } from './native-product-browser-config'

export const chatAuthorization = Object.freeze({
  scopeId: 'native-chat-text',
  policyRevision: '1',
})
export const chatBudget = Object.freeze({
  maxSteps: 1,
  maxModelAttempts: 1,
  maxToolCalls: 0,
  maxInputTokens: 24_576,
  maxOutputTokens: 1024,
  timeoutMs: 35_000,
  maxConcurrency: 1,
  maxArtifactBytes: 0,
})
export const chatDefinition = {
  agentDefinitionId: CHAT_TURN_AGENT,
  revision: '1',
  driver: 'native-loop',
  creation: 'root',
  instructions: [
    '你是纯文本对话助手。只根据本次对话中的消息回答。没有浏览器、文件、专家或其他工具权限。',
  ],
  tools: [],
  delegationTargets: [],
  budget: chatBudget,
} satisfies AgentDefinition

export interface NativeProductChatOptions {
  readonly profileBinding: NativeProfileBinding
  readonly model: NativeProductBrowserOptions
  readonly alternate?: NativeProductBrowserOptions
}

/** 独立、默认关闭。Browser 或专家的开关、路由和密钥均不能替代这份授权。 */
export async function readNativeProductChatOptions(
  environment: Readonly<Record<string, string | undefined>>,
  principal: NativeProfileBinding,
): Promise<NativeProductChatOptions | undefined> {
  const enabled = environment.HARNESS_NATIVE_CHAT_PRESET
  if (enabled === undefined || enabled === '0') return
  const {
    HARNESS_NATIVE_CHAT_PROFILE_ID: profileId,
    HARNESS_NATIVE_CHAT_SUBJECT_ID: subjectId,
  } = environment
  const parsed = NativeProfileBindingSchema.safeParse({ profileId, subjectId })
  if (enabled !== '1' || !parsed.success)
    throw new Error('Native Chat 需要精确的 Profile 与主体')
  if (!sameNativeProfileBinding(principal, parsed.data)) return
  const model = await readLoopModel(environment, 'HARNESS_NATIVE_CHAT', false)
  if (!model) return
  const alternate = await readLoopModel(
    environment,
    'HARNESS_NATIVE_CHAT_ALTERNATE',
    false,
  )
  return {
    profileBinding: Object.freeze(parsed.data),
    model,
    ...(alternate && { alternate }),
  }
}
