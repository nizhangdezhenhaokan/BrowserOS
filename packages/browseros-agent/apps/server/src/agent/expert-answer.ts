import type { StopCondition, StreamTextTransform, ToolSet } from 'ai'
import { getExpertSourceReferences } from '../a2a/experts/source-links'
import type { AgentExecutionLog } from '../lib/agent-execution-log'

interface ExpertStep {
  toolCalls: ReadonlyArray<{
    toolCallId: string
    toolName: string
    input: unknown
  }>
  toolResults: ReadonlyArray<{
    toolCallId: string
    toolName: string
    output: unknown
    preliminary?: boolean
  }>
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function markdownLabel(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\\`*_[\]{}()<>#!|]/g, '\\$&')
}

/** Display each file once while keeping every slice in the original tool result. */
function sourceFooter(task: unknown, answer: string): string {
  const sources: Array<{ name: string; url?: string; chapters: Set<string> }> =
    []
  for (const ref of getExpertSourceReferences(task)) {
    const name = ref.file_name || ref.source_file || ''
    const url = ref.download_url
    if (!name && !url) continue
    const matches = sources.filter(
      (source) =>
        (url && source.url === url) ||
        (name && source.name === name && (!url || !source.url)),
    )
    const source = matches.length === 1 ? matches[0] : undefined
    if (source) {
      source.url ??= url
      if (ref.chapter) source.chapters.add(ref.chapter)
    } else {
      sources.push({
        name,
        url,
        chapters: new Set(ref.chapter ? [ref.chapter] : []),
      })
    }
  }
  const lines = sources
    // An expert may already supply a citation; do not repeat an existing link.
    .filter((source) => !source.url || !answer.includes(source.url))
    .map((source) => {
      const name = markdownLabel(source.name || '来源文件')
      const chapter = [...source.chapters].map(markdownLabel).join('、')
      const link = source.url ? ` [查看源文件](<${source.url}>)` : ''
      return `- ${name}${chapter ? ` · ${chapter}` : ''}${link}`
    })
  if (!lines.length) return ''
  // Keep any existing expert source section instead of introducing another heading.
  const heading = /(?:^|\n)[#*\s]*依据来源[：:]/.test(answer)
    ? ''
    : '**依据来源：**\n\n'
  return `\n\n${heading}${lines.join('\n')}`
}

/** Only an explicitly final, completed knowledge answer can end the main loop. */
export function getDirectExpertAnswer(step: ExpertStep | undefined) {
  if (step?.toolCalls.length !== 1 || step.toolResults.length !== 1)
    return undefined
  const call = step.toolCalls[0]
  const result = step.toolResults[0]
  if (
    !['call_expert_agent', 'get_expert_task'].includes(call.toolName) ||
    record(call.input).responseMode !== 'direct' ||
    result.preliminary ||
    result.toolCallId !== call.toolCallId ||
    result.toolName !== call.toolName
  )
    return undefined
  const output = record(result.output)
  const task = record(output.task ?? output.result)
  if (
    output.source !== 'external-agent-data' ||
    record(output.wait).status === 'pending' ||
    record(task.status).state !== 'TASK_STATE_COMPLETED' ||
    typeof task.id !== 'string' ||
    !Array.isArray(task.artifacts)
  )
    return undefined
  const artifacts = task.artifacts.map(record)
  if (
    !artifacts.some(
      (artifact) =>
        artifact.name === 'retrieved_slices' ||
        artifact.artifactId === 'retrieved_slices',
    )
  )
    return undefined
  const parts = artifacts
    .filter(
      (artifact) =>
        artifact.name === 'answer' || artifact.artifactId === 'answer',
    )
    .flatMap((artifact) =>
      Array.isArray(artifact.parts) ? artifact.parts : [],
    )
    .map(record)
  if (!parts.length || parts.some((part) => typeof part.text !== 'string'))
    return undefined
  const answer = parts
    .map((part) => part.text as string)
    .join('\n\n')
    .trim()
  if (!answer) return undefined
  return {
    agentId: output.agentId,
    taskId: task.id,
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    text: answer + sourceFooter(task, answer),
  }
}

export const expertAnswerIsFinal: StopCondition<ToolSet> = ({ steps }) =>
  getDirectExpertAnswer(steps.at(-1)) !== undefined

/** Runs before SDK message assembly, so displayed and persisted replies agree. */
export function expertAnswerTransform(
  options: { log?: AgentExecutionLog; signal?: AbortSignal } = {},
): StreamTextTransform<ToolSet> {
  return () => {
    let step: ExpertStep = { toolCalls: [], toolResults: [] }
    let failed = false
    let delivered = false
    return new TransformStream({
      transform(chunk, controller) {
        if (chunk.type === 'start-step') {
          step = { toolCalls: [], toolResults: [] }
        } else if (chunk.type === 'tool-call') {
          step = { ...step, toolCalls: [...step.toolCalls, chunk] }
        } else if (chunk.type === 'tool-result' && !chunk.preliminary) {
          step = { ...step, toolResults: [...step.toolResults, chunk] }
        } else if (chunk.type === 'error' || chunk.type === 'abort') {
          failed = true
        } else if (
          chunk.type === 'finish-step' &&
          !failed &&
          !options.signal?.aborted
        ) {
          const answer = getDirectExpertAnswer(step)
          if (answer) {
            const id = `expert-answer-${answer.toolCallId}`
            controller.enqueue({ type: 'text-start', id })
            controller.enqueue({ type: 'text-delta', id, text: answer.text })
            controller.enqueue({ type: 'text-end', id })
            options.log?.record('expert-answer', answer, options.log.step)
            delivered = true
          }
        }
        controller.enqueue(
          chunk.type === 'finish' && delivered
            ? { ...chunk, finishReason: 'stop' }
            : chunk,
        )
      },
    })
  }
}
