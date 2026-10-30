import { setTimeout as delay } from 'node:timers/promises'
import { abortable, operationScope } from '../abort'
import { normalizeA2AError } from '../errors'

export interface ExpertTaskWaitOptions {
  timeoutMs?: number
  pollIntervalMs?: number
}

interface ExpertResult {
  agentId: string
  result?: unknown
  task?: unknown
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function isPending(task: unknown): boolean {
  const state = record(record(task).status).state
  return state === 'TASK_STATE_SUBMITTED' || state === 'TASK_STATE_WORKING'
}

/** Keep short-lived polling inside one tool call, without sending the task again. */
export async function waitForExpertTask<T extends ExpertResult>(
  initial: T,
  readTask: (
    agentId: string,
    taskId: string,
    signal: AbortSignal,
  ) => Promise<{ task: unknown }>,
  signal?: AbortSignal,
  options: ExpertTaskWaitOptions = {},
) {
  if (signal?.aborted) throw normalizeA2AError(signal.reason, signal)
  const field = 'result' in initial ? 'result' : 'task'
  let task = initial[field]
  const taskId = record(task).id
  const timeoutMs = options.timeoutMs ?? 30_000
  if (!isPending(task) || typeof taskId !== 'string' || timeoutMs === 0)
    return initial

  const interval = options.pollIntervalMs ?? 1_000
  if (!Number.isInteger(interval) || interval < 1)
    throw new Error('Expert polling interval must be a positive integer')
  const scope = operationScope(timeoutMs, signal)
  try {
    while (isPending(task)) {
      await delay(interval, undefined, { signal: scope.signal })
      const result = await abortable(
        readTask(initial.agentId, taskId, scope.signal),
        scope.signal,
      )
      task = result.task
    }
    return { ...initial, [field]: task }
  } catch (error) {
    if (signal?.aborted) throw normalizeA2AError(error, signal)
    const failure = normalizeA2AError(error, scope.signal)
    // Registration changes and ownership checks remain authoritative while waiting.
    if (
      [
        'A2A_EXPERT_DISABLED',
        'A2A_EXPERT_NOT_FOUND',
        'A2A_TASK_NOT_OWNED',
        'A2A_EXPERT_CHANGED',
        'A2A_INVALID_RESPONSE',
      ].includes(failure.code)
    )
      throw failure
    // The remote task already exists. Preserve its identity if waiting times out
    // or a status read fails, so the model can query it instead of resubmitting.
    return {
      ...initial,
      [field]: task,
      wait: {
        status: 'pending',
        taskId,
        reason: scope.signal.aborted ? 'timeout' : 'status_unavailable',
        retryAfterMs: 5_000,
        ...(scope.signal.aborted ? {} : { errorCode: failure.code }),
      },
    }
  } finally {
    scope.close()
  }
}
