/** 显式使用冒烟专用凭据，真实 Provider 只收到固定提示与测试工具反馈。 */
import { createLaunchEnvCredentialSource } from '@browseros/harness-credentials/launch-env'
import { requireSuccess, withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  deepSeekCredentialRef,
  openDeepSeekLoop,
  readDeepSeekAttempts,
} from '../fixtures/deepseek-provider'

async function smoke(
  key: string,
  modelId: string,
  composition: 'static' | 'cordis',
) {
  await withSqliteFile(async (path) => {
    const f = await openDeepSeekLoop(path, composition, {
      baseURL: 'https://api.deepseek.com',
      modelId,
      idleTimeoutMs: 15_000,
      credentialSource: createLaunchEnvCredentialSource(
        [deepSeekCredentialRef],
        { [deepSeekCredentialRef]: key },
      ),
    })
    try {
      const target = await f.start(
        'Exactly once, call the echo-count tool with {"value":7}. After the tool result, reply in text with the count. Do not call the tool again.',
        45_000,
      )
      const turn = await f.terminal(target, 50_000)
      const { events } = requireSuccess(
        await f.boot.facade.readEvents(f.who, {
          threadId: target.threadId,
          afterSeq: 0,
          limit: 32,
        }),
      )
      const attempts = readDeepSeekAttempts(path)
      const first = attempts[0]?.settlement?.result
      const second = attempts[1]?.settlement?.result
      if (
        turn.status !== 'completed' ||
        attempts.length !== 2 ||
        first?.status !== 'completed' ||
        first.finishReason !== 'tool-calls' ||
        !first.response.content.some(
          (part) => part.type === 'tool-call' && part.toolName === 'echo-count',
        ) ||
        f.observed.length !== 1 ||
        f.observed[0] !== 7 ||
        !attempts[1]?.request.input.messages.some(
          (message) =>
            message.role === 'tool' &&
            message.content.some((part) => part.text === 'count=7'),
        ) ||
        second?.status !== 'completed' ||
        second.finishReason !== 'stop' ||
        !second.response.content.some(
          (part) => part.type === 'text' && part.text.trim(),
        ) ||
        !events.some(
          (event) =>
            event.type === 'item/text_delta' && event.turnId === target.turnId,
        )
      ) {
        const failure = [first, second].flatMap((result) =>
          result?.status === 'failed' ? [result.error.code] : [],
        )
        throw new Error(
          `Provider 冒烟未通过，Turn=${turn.status}，attempts=${attempts.length}，失败类别=${failure.join(',')}`,
        )
      }
      console.log(
        `DeepSeek PASS (${composition}): 2 模型请求、1 次只读工具、反馈回传、流式文本终态`,
      )
    } finally {
      await f.close()
    }
  })
}

const key = process.env[deepSeekCredentialRef]
const model = process.env.HARNESS_DEEPSEEK_MODEL
const composition = Bun.argv[2] ?? 'static'
if (composition !== 'static' && composition !== 'cordis')
  throw new Error('冒烟装配须为 static 或 cordis')
if (!key?.trim() || !model?.trim()) {
  console.error(
    'DeepSeek 冒烟待验，缺少 HARNESS_DEEPSEEK_API_KEY 或 HARNESS_DEEPSEEK_MODEL',
  )
  process.exitCode = 2
} else {
  await smoke(key, model, composition)
}
