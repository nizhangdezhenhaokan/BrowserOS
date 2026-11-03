import {
  type ExpertEvidenceSlice,
  extractExpertEvidence,
  uniqueEvidence,
} from '@browseros/shared/finance-rag/evidence'
import {
  SourceFileDownloadFilter,
  SourceSectionFilter,
  stripSourceFileDownloads,
} from '@browseros/shared/finance-rag/source-downloads'
import type {
  StreamTextTransform,
  ToolSet,
  UIMessage,
  UIMessageStreamOptions,
} from 'ai'
import {
  expertArtifactTask,
  expertRecord,
  stripExpertSourceSection,
} from '../a2a/experts/model-output'
import type { AgentExecutionLog } from '../lib/agent-execution-log'

const EXPERT_TOOLS = new Set(['call_expert_agent', 'get_expert_task'])

/** Remove legacy program-generated source parts from model history. */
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
        expertArtifactTask(fields.output)
      )
    })
    return {
      ...message,
      ...(Array.isArray(
        expertRecord(expertRecord(message.metadata).browseros).expertEvidence,
      )
        ? {
            metadata: (() => {
              const metadata = expertRecord(message.metadata)
              const { expertEvidence: _displayOnly, ...browseros } =
                expertRecord(metadata.browseros)
              return { ...metadata, browseros }
            })(),
          }
        : {}),
      parts: message.parts
        .filter(
          (part) =>
            part.type !== 'text' ||
            expertRecord(part.providerMetadata?.browseros).expertSources !==
              true,
        )
        .map((part) =>
          part.type === 'text' && hasKnowledge
            ? {
                ...part,
                text: stripSourceFileDownloads(
                  stripExpertSourceSection(part.text),
                ),
              }
            : part,
        ),
    }
  })
}

/** Keep the main model streaming; never generate or append source links. */
export function expertSourcesTransform(
  options: {
    log?: AgentExecutionLog
    signal?: AbortSignal
    onEvidence?: (slices: ExpertEvidenceSlice[]) => void
  } = {},
): StreamTextTransform<ToolSet> {
  return () => {
    const filters = new Map<string, SourceFileDownloadFilter>()
    const sourceFilters = new Map<string, SourceSectionFilter>()
    const evidenceTasks = new Map<string, ExpertEvidenceSlice[]>()
    let hasKnowledge = false
    let allText = ''
    let hasToolCalls = false
    let failed = false
    const acceptToolResult = (chunk: {
      preliminary?: boolean
      toolName: string
      output: unknown
    }) => {
      if (chunk.preliminary || !EXPERT_TOOLS.has(chunk.toolName)) return
      const task = expertArtifactTask(chunk.output)
      hasKnowledge ||= Boolean(task)
      if (task)
        evidenceTasks.set(
          `${task.result.agentId}/${task.task.id}`,
          extractExpertEvidence(chunk.output),
        )
    }
    const shouldPublish = (reason: string) =>
      hasKnowledge &&
      !hasToolCalls &&
      Boolean(allText.trim()) &&
      reason === 'stop' &&
      !failed &&
      !options.signal?.aborted
    return new TransformStream({
      transform(chunk, controller) {
        switch (chunk.type) {
          case 'start-step':
            hasToolCalls = false
            filters.clear()
            sourceFilters.clear()
            break
          case 'tool-call':
            hasToolCalls = true
            break
          case 'tool-result':
            acceptToolResult(chunk)
            break
          case 'text-start':
            filters.set(chunk.id, new SourceFileDownloadFilter())
            if (hasKnowledge)
              sourceFilters.set(chunk.id, new SourceSectionFilter())
            break
          case 'text-delta': {
            const content =
              sourceFilters.get(chunk.id)?.push(chunk.text) ?? chunk.text
            const text =
              filters.get(chunk.id)?.push(content) ??
              stripSourceFileDownloads(content)
            allText += text
            if (text) controller.enqueue({ ...chunk, text })
            return
          }
          case 'text-end': {
            const tail = sourceFilters.get(chunk.id)?.push('', true) ?? ''
            const text = filters.get(chunk.id)?.push(tail, true) ?? ''
            allText += text
            if (text)
              controller.enqueue({ type: 'text-delta', id: chunk.id, text })
            filters.delete(chunk.id)
            sourceFilters.delete(chunk.id)
            break
          }
          case 'error':
          case 'abort':
            failed = true
            break
          case 'finish-step':
            if (shouldPublish(chunk.finishReason)) {
              const evidence = uniqueEvidence(
                [...evidenceTasks.values()].flat(),
              )
              options.onEvidence?.(evidence)
              options.log?.record(
                'assistant-response',
                { text: allText, ...(evidence.length ? { evidence } : {}) },
                options.log.step,
              )
            }
            break
        }
        controller.enqueue(chunk)
      },
    })
  }
}

/** Publish display-only evidence at successful stream completion, outside answer text. */
export function createExpertResponsePresentation(
  options: { log?: AgentExecutionLog; signal?: AbortSignal } = {},
) {
  let evidence: ExpertEvidenceSlice[] = []
  const messageMetadata: NonNullable<
    UIMessageStreamOptions<UIMessage>['messageMetadata']
  > = ({ part }) =>
    part.type === 'finish' &&
    part.finishReason === 'stop' &&
    !options.signal?.aborted &&
    evidence.length
      ? { browseros: { expertEvidence: evidence } }
      : undefined
  return {
    experimental_transform: expertSourcesTransform({
      ...options,
      onEvidence: (slices) => {
        evidence = slices
      },
    }),
    messageMetadata,
  }
}
