import type {
  LanguageModelV4Middleware,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider'
import type {
  OnToolExecutionEndCallback,
  OnToolExecutionStartCallback,
} from 'ai'
import type { AgentExecutionLog } from '../lib/agent-execution-log'

export interface ExecutionLogRef {
  current?: AgentExecutionLog
}

/** Observes the final provider-facing prompt after normalization and compaction. */
export function executionLogMiddleware(
  ref: ExecutionLogRef,
): LanguageModelV4Middleware {
  return {
    specificationVersion: 'v4',
    wrapGenerate: async ({ doGenerate, params, model }) => {
      const log = ref.current
      if (!log?.enabled) return doGenerate()
      const step = ++log.step
      log.record(
        'model-request',
        {
          provider: model.provider,
          model: model.modelId,
          messages: params.prompt,
          tools: params.tools,
          toolChoice: params.toolChoice,
        },
        step,
      )
      try {
        const result = await doGenerate()
        log.record(
          'model-response',
          {
            content: result.content,
            finishReason: result.finishReason,
            usage: result.usage,
          },
          step,
        )
        return result
      } catch (error) {
        log.record('model-error', { error }, step)
        throw error
      }
    },
    wrapStream: async ({ doStream, params, model }) => {
      const log = ref.current
      if (!log?.enabled) return doStream()
      const step = ++log.step
      log.record(
        'model-request',
        {
          provider: model.provider,
          model: model.modelId,
          messages: params.prompt,
          tools: params.tools,
          toolChoice: params.toolChoice,
        },
        step,
      )
      try {
        const result = await doStream()
        const reader = result.stream.getReader()
        let text = ''
        let reasoning = ''
        const toolCalls: LanguageModelV4StreamPart[] = []
        const toolInputs = new Map<string, string>()
        let finishReason: unknown
        let usage: unknown
        let streamFailed = false
        let ended = false
        const finish = (status: string) => {
          if (ended) return
          ended = true
          params.abortSignal?.removeEventListener('abort', abort)
          log.record(
            'model-response',
            {
              text,
              reasoning,
              toolCalls,
              streamedToolInputs: Object.fromEntries(toolInputs),
              finishReason,
              usage,
              status,
            },
            step,
          )
        }
        const abort = () => finish('aborted')
        params.abortSignal?.addEventListener('abort', abort, { once: true })
        if (params.abortSignal?.aborted) abort()
        return {
          ...result,
          stream: new ReadableStream<LanguageModelV4StreamPart>({
            async pull(controller) {
              try {
                const { done, value } = await reader.read()
                if (done) {
                  finish(streamFailed ? 'failed' : 'completed')
                  reader.releaseLock()
                  controller.close()
                  return
                }
                // Persist deltas immediately, including an incomplete/aborted response.
                // Join tool-input fragments before logging so a password split
                // across chunks can be redacted as one structured value.
                if (value.type === 'tool-input-delta') {
                  toolInputs.set(
                    value.id,
                    (toolInputs.get(value.id) ?? '') + value.delta,
                  )
                } else if (value.type === 'tool-input-end') {
                  log.record(
                    'model-stream',
                    { ...value, input: toolInputs.get(value.id) },
                    step,
                  )
                } else {
                  log.record('model-stream', value, step)
                }
                if (value.type === 'text-delta') text += value.delta
                if (value.type === 'reasoning-delta') reasoning += value.delta
                if (value.type === 'tool-call') toolCalls.push(value)
                if (value.type === 'finish') {
                  finishReason = value.finishReason
                  usage = value.usage
                }
                if (value.type === 'error') {
                  streamFailed = true
                  log.record('model-error', { error: value.error }, step)
                }
                controller.enqueue(value)
              } catch (error) {
                log.record('model-error', { error }, step)
                finish('failed')
                reader.releaseLock()
                controller.error(error)
              }
            },
            async cancel(reason) {
              finish('aborted')
              try {
                await reader.cancel(reason)
              } finally {
                reader.releaseLock()
              }
            },
          }),
        }
      } catch (error) {
        log.record('model-error', { error }, step)
        throw error
      }
    },
  }
}

/** Tool results are logged at execution time, even if no next model call occurs. */
export function executionLogToolHooks(ref: ExecutionLogRef): {
  onToolExecutionStart: OnToolExecutionStartCallback
  onToolExecutionEnd: OnToolExecutionEndCallback
} {
  const calls = new Map<string, { log: AgentExecutionLog; step: number }>()
  return {
    onToolExecutionStart: (event) => {
      const log = ref.current
      if (!log?.enabled) return
      const key = `${event.callId}:${event.toolCall.toolCallId}`
      calls.set(key, { log, step: log.step })
      log.record('tool-call', event.toolCall, log.step)
    },
    onToolExecutionEnd: (event) => {
      const key = `${event.callId}:${event.toolCall.toolCallId}`
      const context = calls.get(key)
      if (!context) return
      calls.delete(key)
      context.log.record(
        'tool-result',
        {
          toolCallId: event.toolCall.toolCallId,
          toolName: event.toolCall.toolName,
          input: event.toolCall.input,
          result: event.toolOutput,
          durationMs: event.toolExecutionMs,
        },
        context.step,
      )
    },
  }
}
