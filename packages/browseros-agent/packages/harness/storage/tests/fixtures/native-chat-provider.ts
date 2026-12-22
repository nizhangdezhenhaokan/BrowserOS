import assert from 'node:assert/strict'
import { DEEPSEEK_V41_FLASH_PROMPT_REVISION } from '@browseros/harness-models/deepseek-input-estimate'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { readLoopModel } from '../../../../../apps/server/src/harness/native-product-browser-config'
import { readNativeProductChatOptions } from '../../../../../apps/server/src/harness/native-product-chat-config'
import {
  done,
  frame,
  readDeepSeekAttempts,
  sseHeaders,
  usage,
} from './deepseek-sse'

export const chatAnswer = (index: number) =>
  `普通对话第${index}次回复 <b>纯文本</b>`

/** 只代替本地模型对端。产品模板、计量、凭据、历史和执行链均由正式 Host 负责。 */
export async function startChatProvider(
  path: string,
  principal: NativeProfileBinding,
  alternate = false,
  background = false,
) {
  const key = background
    ? 'local-jobs-fixture-key'
    : alternate
      ? 'local-alternate-fixture-key'
      : 'local-chat-fixture-key'
  const received: {
    model: string
    messages: { role: string; content: string }[]
    tools?: unknown[]
    tool_choice?: unknown
  }[] = []
  let blocked: Promise<void> | undefined
  let propose = false
  let answer: string | undefined
  let route: Awaited<ReturnType<typeof readNativeProductChatOptions>>
  let rejected = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (
        request.method !== 'POST' ||
        new URL(request.url).pathname !== '/chat/completions' ||
        request.headers.get('authorization') !== `Bearer ${key}`
      ) {
        rejected++
        return new Response(null, { status: 403 })
      }
      const body = (await request.json()) as (typeof received)[number]
      received.push(body)
      const index = received.length
      const pending = readDeepSeekAttempts(path).filter(
        (a) => a.settlement === null,
      )
      const attempt = pending[0]
      const cost =
        attempt &&
        (await route?.model.estimateTokens(attempt.request, request.signal))
      if (
        pending.length !== 1 ||
        !attempt ||
        attempt.requestJson.includes(key) ||
        !cost ||
        cost.upperBoundTokens !== attempt.inputUpperBoundTokens ||
        (body.tools?.length ?? 0) > 0
      ) {
        rejected++
        return new Response(null, { status: 400 })
      }
      if (blocked) await blocked
      const delta = propose
        ? {
            tool_calls: [
              {
                index: 0,
                id: 'invalid-call',
                function: { name: 'delegate_agent', arguments: '{}' },
              },
            ],
          }
        : { content: answer ?? chatAnswer(index) }
      return new Response(
        frame({
          choices: [{ delta, finish_reason: propose ? 'tool_calls' : 'stop' }],
        }) +
          frame({
            ...usage,
            usage: { ...usage.usage, prompt_tokens: cost.upperBoundTokens },
          }) +
          done,
        { headers: sseHeaders },
      )
    },
  })
  try {
    const environment = background
      ? {
          HARNESS_NATIVE_JOBS_PRESET: '1',
          HARNESS_NATIVE_JOBS_API_KEY: key,
          HARNESS_NATIVE_JOBS_PROMPT_REVISION:
            DEEPSEEK_V41_FLASH_PROMPT_REVISION,
          HARNESS_NATIVE_JOBS_BASE_URL: server.url.href,
        }
      : alternate
        ? {
            HARNESS_NATIVE_CHAT_ALTERNATE_PRESET: '1',
            HARNESS_NATIVE_CHAT_ALTERNATE_API_KEY: key,
            HARNESS_NATIVE_CHAT_ALTERNATE_PROMPT_REVISION:
              DEEPSEEK_V41_FLASH_PROMPT_REVISION,
            HARNESS_NATIVE_CHAT_ALTERNATE_BASE_URL: server.url.href,
          }
        : {
            HARNESS_NATIVE_CHAT_PRESET: '1',
            HARNESS_NATIVE_CHAT_PROFILE_ID: principal.profileId,
            HARNESS_NATIVE_CHAT_SUBJECT_ID: principal.subjectId,
            HARNESS_NATIVE_CHAT_API_KEY: key,
            HARNESS_NATIVE_CHAT_PROMPT_REVISION:
              DEEPSEEK_V41_FLASH_PROMPT_REVISION,
            HARNESS_NATIVE_CHAT_BASE_URL: server.url.href,
          }
    if (alternate || background) {
      const model = await readLoopModel(
        environment,
        background ? 'HARNESS_NATIVE_JOBS' : 'HARNESS_NATIVE_CHAT_ALTERNATE',
        false,
      )
      assert(model)
      route = { profileBinding: principal, model }
    } else route = await readNativeProductChatOptions(environment, principal)
    assert(route)
    return {
      environment,
      config: route,
      received,
      get rejected() {
        return rejected
      },
      hold(gate: Promise<void> | undefined) {
        blocked = gate
      },
      answer(value?: string) {
        answer = value
      },
      proposeTool() {
        propose = true
      },
      stop: () => server.stop(true),
      [Symbol.dispose]() {
        server.stop(true)
      },
    }
  } catch (error) {
    await server.stop(true)
    throw error
  }
}
