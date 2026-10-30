import type {
  StreamTextTransform,
  TextStreamPart,
  ToolSet,
  UIMessage,
} from 'ai'
import {
  expertKnowledgeTask,
  expertRecord,
  stripExpertSourceSection,
} from '../a2a/experts/model-output'
import { getExpertSourceReferences } from '../a2a/experts/source-links'
import type { AgentExecutionLog } from '../lib/agent-execution-log'

const EXPERT_TOOLS = new Set(['call_expert_agent', 'get_expert_task'])
const SOURCE_METADATA = { browseros: { expertSources: true } }

function markdownLabel(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\\`*_[\]{}()<>#!|]/g, '\\$&')
}

/** Source links have one owner and one display format, independent of model wording. */
export function formatExpertSources(
  references: Record<string, string>[],
): string {
  const files: Array<{ name: string; url?: string; chapters: Set<string> }> = []
  for (const ref of references) {
    const name = ref.file_name || ref.source_file || ''
    const url = ref.download_url
    if (!name && !url) continue
    const matches = files.filter(
      (file) =>
        (url && file.url === url) ||
        (name && file.name === name && (!url || !file.url)),
    )
    const file = matches.length === 1 ? matches[0] : undefined
    if (file) {
      file.url ??= url
      if (ref.chapter) file.chapters.add(ref.chapter)
    } else
      files.push({
        name,
        url,
        chapters: new Set(ref.chapter ? [ref.chapter] : []),
      })
  }
  if (!files.length) return ''
  return `\n\n**依据来源：**\n\n${files
    .map((file) => {
      const chapter = [...file.chapters].map(markdownLabel).join('、')
      return `- ${markdownLabel(file.name || '来源文件')}${chapter ? ` · ${chapter}` : ''}${file.url ? ` [查看源文件](<${file.url}>)` : ''}`
    })
    .join('\n')}`
}

/** Generated citations stay in display history, but never re-enter later model prompts. */
export function stripExpertSourcesFromMessages(
  messages: UIMessage[],
): UIMessage[] {
  return messages.map((message) => {
    if (message.role !== 'assistant') return message
    const hasKnowledge = message.parts.some((part) => {
      const fields = expertRecord(part)
      const name =
        part.type === 'dynamic-tool' ? fields.toolName : part.type.slice(5)
      return (
        typeof name === 'string' &&
        EXPERT_TOOLS.has(name) &&
        expertKnowledgeTask(fields.output)
      )
    })
    return {
      ...message,
      parts: message.parts
        .filter(
          (part) =>
            part.type !== 'text' ||
            expertRecord(part.providerMetadata?.browseros).expertSources !==
              true,
        )
        .map((part) =>
          part.type === 'text' && hasKnowledge
            ? { ...part, text: stripExpertSourceSection(part.text) }
            : part,
        ),
    }
  })
}

/** Hold only a possible source heading, rather than buffering the model's answer. */
class SourceSectionFilter {
  private pending = ''
  private atLineStart = true
  private hidden = false
  private hiddenFileLine = false

  constructor(private readonly fileNames: string[]) {}

  private fileListLine(text: string, flush: boolean) {
    for (const match of text.matchAll(/^.*$/gm)) {
      const line = this.filePrefix(match[0])
      const newline = text.indexOf('\n', match.index)
      if (
        this.fileNames.some((name) => {
          if (!line.startsWith(name)) return false
          const rest = line
            .slice(name.length)
            .replace(/^(?:》|\]|\*\*|__)+/u, '')
            .trimStart()
          return /^[[（(·]/u.test(rest) || (!rest && (flush || newline >= 0))
        })
      )
        return { start: match.index, end: newline < 0 ? -1 : newline + 1 }
    }
    return undefined
  }

  private filePrefix(text: string): string {
    return text.replace(
      /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:\*\*|__)?(?:《|\[)?/u,
      '',
    )
  }

  push(text: string, flush = false): string {
    if (this.hidden) return ''
    if (this.hiddenFileLine) {
      const newline = text.indexOf('\n')
      if (newline < 0) return ''
      this.hiddenFileLine = false
      this.atLineStart = true
      text = text.slice(newline + 1)
    }
    this.pending += text
    const offset = this.atLineStart ? 0 : 1
    const candidate = `${offset ? 'x' : ''}${this.pending}`
    const visible = stripExpertSourceSection(candidate)
    const fileLine = this.fileListLine(visible, flush)
    if (fileLine) {
      const prefix = candidate.slice(offset, fileLine.start)
      this.pending = ''
      this.atLineStart = true
      this.hiddenFileLine = fileLine.end < 0
      return (
        prefix +
        (fileLine.end < 0
          ? ''
          : this.push(candidate.slice(fileLine.end), flush))
      )
    }
    if (visible !== candidate) {
      this.hidden = true
      return visible.slice(offset)
    }
    const lineStart = this.pending.lastIndexOf('\n') + 1
    const tail = this.pending.slice(lineStart)
    const prefix = tail.replace(/^[ \t#*_]*/, '')
    const possibleHeading =
      (lineStart > 0 || this.atLineStart) &&
      tail.length < 64 &&
      ['依据来源', '检索来源', '参考来源'].some(
        (label) =>
          label.startsWith(prefix) ||
          (prefix.startsWith(label) &&
            /^[ \t*_]*$/.test(prefix.slice(label.length))),
      )
    const filePrefix = this.filePrefix(tail)
    const possibleFile =
      (lineStart > 0 || this.atLineStart) &&
      (/^[ \t\d.*+#_[《)-]*$/u.test(tail) ||
        this.fileNames.some(
          (name) =>
            name.startsWith(filePrefix) ||
            (filePrefix.startsWith(name) &&
              /^[ \t》\]*_]*$/u.test(filePrefix.slice(name.length))),
        ))
    const possible = possibleHeading || possibleFile
    const end = !flush && possible ? lineStart : this.pending.length
    const emitted = this.pending.slice(0, end)
    this.pending = this.pending.slice(end)
    if (emitted) this.atLineStart = emitted.endsWith('\n')
    return emitted
  }
}

function completedSources(output: unknown) {
  const knowledge = expertKnowledgeTask(output)
  if (
    !knowledge ||
    expertRecord(knowledge.task.status).state !== 'TASK_STATE_COMPLETED' ||
    expertRecord(knowledge.result.wait).status === 'pending'
  )
    return undefined
  const hasAnswer = knowledge.artifacts.some(
    (artifact) =>
      (artifact.name === 'answer' || artifact.artifactId === 'answer') &&
      Array.isArray(artifact.parts) &&
      artifact.parts.some((part) => {
        const text = expertRecord(part).text
        return typeof text === 'string' && text.trim().length > 0
      }),
  )
  const references = getExpertSourceReferences(knowledge.task)
  if (
    !hasAnswer ||
    !references.some(
      (ref) => ref.file_name || ref.source_file || ref.download_url,
    )
  )
    return undefined
  return { key: `${knowledge.result.agentId}/${knowledge.task.id}`, references }
}

/** Stream the main answer normally, then append citations before SDK history assembly. */
export function expertSourcesTransform(
  options: { log?: AgentExecutionLog; signal?: AbortSignal } = {},
): StreamTextTransform<ToolSet> {
  return () => {
    const tasks = new Map<string, Record<string, string>[]>()
    const filters = new Map<string, SourceSectionFilter>()
    let hasModelText = false
    let allText = ''
    let hasToolCalls = false
    let failed = false
    let appended = false
    const appendFooter = (
      controller: TransformStreamDefaultController<TextStreamPart<ToolSet>>,
    ) => {
      const footer = formatExpertSources([...tasks.values()].flat())
      if (!footer) return
      const id = `expert-sources-${crypto.randomUUID()}`
      controller.enqueue({
        type: 'text-start',
        id,
        providerMetadata: SOURCE_METADATA,
      })
      controller.enqueue({
        type: 'text-delta',
        id,
        text: footer,
        providerMetadata: SOURCE_METADATA,
      })
      controller.enqueue({
        type: 'text-end',
        id,
        providerMetadata: SOURCE_METADATA,
      })
      options.log?.record(
        'assistant-response',
        { text: allText + footer },
        options.log.step,
      )
      appended = true
    }
    const readyToAppend = (reason: string) =>
      reason === 'stop' &&
      !hasToolCalls &&
      hasModelText &&
      !failed &&
      !appended &&
      !options.signal?.aborted
    return new TransformStream({
      transform(chunk, controller) {
        switch (chunk.type) {
          case 'start-step': {
            hasModelText = false
            hasToolCalls = false
            filters.clear()
            break
          }
          case 'tool-call':
            hasToolCalls = true
            break
          case 'tool-result': {
            if (chunk.preliminary || !EXPERT_TOOLS.has(chunk.toolName)) break
            const source = completedSources(chunk.output)
            if (source) tasks.set(source.key, source.references)
            break
          }
          case 'text-start':
            if (tasks.size)
              filters.set(
                chunk.id,
                new SourceSectionFilter([
                  ...new Set(
                    [...tasks.values()].flatMap((refs) =>
                      refs
                        .flatMap((ref) => [ref.file_name, ref.source_file])
                        .filter(Boolean),
                    ),
                  ),
                ]),
              )
            break
          case 'text-delta': {
            hasModelText ||= Boolean(chunk.text.trim())
            const text = filters.get(chunk.id)?.push(chunk.text) ?? chunk.text
            allText += text
            if (text) controller.enqueue({ ...chunk, text })
            return
          }
          case 'text-end': {
            const text = filters.get(chunk.id)?.push('', true) ?? ''
            allText += text
            if (text)
              controller.enqueue({ type: 'text-delta', id: chunk.id, text })
            break
          }
          case 'error':
          case 'abort':
            failed = true
            break
          case 'finish-step':
            if (readyToAppend(chunk.finishReason)) appendFooter(controller)
            break
        }
        controller.enqueue(chunk)
      },
    })
  }
}
