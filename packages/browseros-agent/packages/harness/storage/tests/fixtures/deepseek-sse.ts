/** ????????????????????? Host ??? */
import { Database } from 'bun:sqlite'
import type { ModelRequestSnapshot } from '@browseros/harness-core-api/ports/model'
import type { ModelAttemptSettlement } from '@browseros/harness-core-api/ports/persistence'
import { credentialRef } from '@browseros/harness-credentials/api'
import { DEEPSEEK_V41_FLASH_PROMPT_REVISION } from '@browseros/harness-models/deepseek-input-estimate'
import type { NativeProductBrowserOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import { readNativeProductBrowserOptions } from '../../../../../apps/server/src/harness/native-product-browser-config'

export const deepSeekCredentialRef = credentialRef('HARNESS_DEEPSEEK_API_KEY')

export function readDeepSeekAttempts(path: string) {
  const db = new Database(path, { readonly: true })
  try {
    return db
      .query<
        {
          request_json: string
          settlement_json: string | null
          input_upper_bound_tokens: number | null
        },
        []
      >(
        `SELECT request_json, settlement_json, input_upper_bound_tokens FROM harness_model_attempts
       ORDER BY json_extract(request_json, '$.call.purpose.step'), attempt`,
      )
      .all()
      .map(({ request_json, settlement_json, input_upper_bound_tokens }) => ({
        request: JSON.parse(request_json) as ModelRequestSnapshot,
        settlement:
          settlement_json === null
            ? null
            : (JSON.parse(settlement_json) as ModelAttemptSettlement),
        requestJson: request_json,
        inputUpperBoundTokens: input_upper_bound_tokens,
      }))
  } finally {
    db.close()
  }
}

/** 本地 SSE 夹具按真实 wire 发送分片、用量和结束标记。 */
export const toolStart = {
  choices: [
    {
      delta: {
        tool_calls: [
          { index: 0, id: 'call-7', function: { arguments: '{"val' } },
        ],
      },
    },
  ],
}
export const toolEnd = {
  choices: [
    {
      delta: {
        tool_calls: [
          { index: 0, function: { name: 'echo-count', arguments: 'ue":7}' } },
        ],
      },
      finish_reason: 'tool_calls',
    },
  ],
}
export const usage = {
  choices: [],
  usage: {
    prompt_tokens: 30,
    completion_tokens: 10,
    prompt_cache_hit_tokens: 5,
  },
}
export const done = 'data: [DONE]\n\n'
export const sseHeaders = {
  'content-type': 'text/event-stream',
  'x-request-id': 'provider-test-1',
}
export const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`

export const browserPresetTurnInput = {
  clientRequestId: 'product-browser-snapshot',
  input: [{ type: 'text' as const, text: '请根据当前页面的快照总结内容' }],
  budget: {},
}

export const browserPresetRootSummary =
  '原 Orchestrator 网页摘要：页面快照任务已处理。'
export const browserPresetChildSummary = 'Browser 子 Turn 已处理快照。'

/** 源码和编译探针用不同根、子正文验证签名页的结果来源。 */
export async function startBrowserPresetProvider(
  path: string,
  beforeDelegation?: Promise<void>,
  changeExpertCall?: (args: {
    expertId: string
    text: string
  }) => { expertId: string; text: string }[],
) {
  const key = 'local-browser-preset-test-key'
  let config: NativeProductBrowserOptions | undefined
  const received: {
    model: string
    tools: string[]
    messages: unknown[]
    committed: boolean
    inputTokens: number
  }[] = []
  function expertResponse(
    messages: { role: string; content: string }[],
    inputTokens: number,
  ) {
    const name = 'call_expert_agent'
    const message = messages.find((entry) => entry.role === 'user')
    if (!message) return new Response(null, { status: 400 })
    const { expertId, text } = JSON.parse(message.content)
    const proposals = changeExpertCall?.({ expertId, text }) ?? [
      { expertId, text },
    ]
    const tool_calls = proposals.map((args, index) => ({
      index,
      id: `call-${received.length}-${index}`,
      function: { name, arguments: JSON.stringify(args) },
    }))
    const delta = tool_calls.length
      ? { tool_calls }
      : { content: '模型声称发送成功' }
    return new Response(
      frame({
        choices: [
          {
            delta,
            finish_reason: tool_calls.length ? 'tool_calls' : 'stop',
          },
        ],
      }) +
        frame({
          ...usage,
          usage: { ...usage.usage, prompt_tokens: inputTokens },
        }) +
        done,
      { headers: sseHeaders },
    )
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (
        request.method !== 'POST' ||
        new URL(request.url).pathname !== '/chat/completions' ||
        request.headers.get('authorization') !== `Bearer ${key}`
      )
        return new Response(null, { status: 403 })
      const body = (await request.json()) as {
        model: string
        messages: { role: string; content: string }[]
        tools?: { function: { name: string } }[]
      }
      const tools = (body.tools ?? []).map((tool) => tool.function.name)
      const committed = readDeepSeekAttempts(path).filter(
        ({ settlement }) => settlement === null,
      )
      const original = committed[0]
      const inputTokens = original?.inputUpperBoundTokens ?? 0
      const counted =
        original &&
        (await config?.estimateTokens(original.request, request.signal))
      received.push({
        model: body.model,
        tools,
        messages: body.messages,
        committed:
          committed.length === 1 &&
          !original?.requestJson.includes(key) &&
          inputTokens > 0 &&
          counted?.upperBoundTokens === inputTokens,
        inputTokens,
      })
      if (inputTokens === 0 || counted?.upperBoundTokens !== inputTokens)
        return new Response(null, { status: 400 })
      const [name] = tools
      const propose = name && !body.messages.some(({ role }) => role === 'tool')
      // 只延迟本地模型的首个委派提议，审批仍由真实 Host 生成和持久化。
      if (propose && name === 'delegate_agent' && beforeDelegation)
        await beforeDelegation
      const args =
        name === 'delegate_agent'
          ? { agentId: 'browser', task: '读取当前获准 Tab 的快照' }
          : {}
      if (name === 'call_expert_agent')
        return expertResponse(body.messages, inputTokens)
      const delta = propose
        ? {
            tool_calls: [
              {
                index: 0,
                id: `call-${received.length}`,
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          }
        : {
            content:
              name === 'delegate_agent'
                ? browserPresetRootSummary
                : browserPresetChildSummary,
          }
      return new Response(
        frame({
          choices: [{ delta, finish_reason: propose ? 'tool_calls' : 'stop' }],
        }) +
          frame({
            ...usage,
            usage: { ...usage.usage, prompt_tokens: inputTokens },
          }) +
          done,
        { headers: sseHeaders },
      )
    },
  })
  try {
    // 使用正式启动配置，夹具只提供本地 HTTP 对端和合成凭据。
    const environment = {
      HARNESS_NATIVE_BROWSER_PRESET: '1',
      HARNESS_NATIVE_BROWSER_BASE_URL: server.url.href,
      HARNESS_NATIVE_BROWSER_PROMPT_REVISION:
        DEEPSEEK_V41_FLASH_PROMPT_REVISION,
      HARNESS_NATIVE_BROWSER_API_KEY: key,
    }
    config = await readNativeProductBrowserOptions(environment)
    if (!config) throw new Error('验收 Browser Preset 未启用')
    return { server, config, received, environment }
  } catch (error) {
    server.stop(true)
    throw error
  }
}
