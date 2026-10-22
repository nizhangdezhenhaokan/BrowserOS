import { TIMEOUTS } from '@browseros/shared/constants/timeouts'
import type { LLMConfig } from '@browseros/shared/schemas/llm'
import { streamText } from 'ai'
import { resolveLLMConfig } from './config'
import { createLLMProvider } from './provider'

export interface RefinePromptConfig extends LLMConfig {
  model: string
  upstreamProvider?: string
}

export interface RefinePromptRequest {
  prompt: string
  name: string
}

export interface RefinePromptResult {
  success: boolean
  refined?: string
  message?: string
}

function buildSystemPrompt(name: string): string {
  return `你正在帮助用户为名为“${name}”的浏览器定时自动化任务编写提示词。

该提示词将由具备完整浏览器控制能力的智能体按周期自动执行，包括导航网站、点击、输入、读取内容和截图。

请将用户的初步提示词改写为清晰、自然的指令，满足以下要求：
- 明确说明在哪里执行什么操作，包括网站、页面及需要查找的内容。
- 明确说明最后需要返回的结果，例如摘要、关键数据或检测到的变化。
- 信息足够完整，能够无人值守地执行；智能体无法追问用户。

如果用户提供的信息过于模糊，无法补全细节，请使用易于识别和替换的自然占位符，例如[竞争对手的网址]。

像向一位能干的助手交代任务一样自然地表述，保持简洁。只返回改写后的提示词，不要添加其他内容。`
}

export async function refinePrompt(
  llmConfig: RefinePromptConfig,
  request: RefinePromptRequest,
  browserosId?: string,
  runStreamText: typeof streamText = streamText,
): Promise<RefinePromptResult> {
  try {
    const resolvedConfig = await resolveLLMConfig(llmConfig, browserosId)
    const model = createLLMProvider(resolvedConfig)

    // AI SDK reports provider failures through onError while textStream ends cleanly.
    let capturedError: unknown = null
    const stream = runStreamText({
      model,
      system: buildSystemPrompt(request.name),
      messages: [{ role: 'user', content: request.prompt }],
      abortSignal: AbortSignal.timeout(TIMEOUTS.REFINE_PROMPT),
      onError: ({ error }) => {
        capturedError = error
      },
    })
    const chunks: string[] = []
    for await (const chunk of stream.textStream) {
      chunks.push(chunk)
    }
    if (capturedError) throw capturedError
    const refined = chunks.join('').trim()

    if (!refined) {
      return { success: false, message: 'Provider returned an empty response' }
    }

    return { success: true, refined }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    return { success: false, message: errorMessage }
  }
}
