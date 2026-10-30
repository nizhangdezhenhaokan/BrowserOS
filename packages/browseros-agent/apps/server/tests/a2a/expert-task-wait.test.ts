import { describe, expect, it, mock } from 'bun:test'
import { A2AClientError } from '../../src/a2a/errors'
import { waitForExpertTask } from '../../src/a2a/experts/task-wait'

function task(state = 'TASK_STATE_WORKING') {
  return { id: 'task-1', contextId: 'context-1', status: { state } }
}
const initial = {
  agentId: 'expert-1',
  result: task(),
  source: 'external-agent-data',
}
const policy = { timeoutMs: 200, pollIntervalMs: 1 }

describe('bounded expert task waiting', () => {
  it('waits through submitted/working and returns all completed artifacts in the original shape', async () => {
    const completed = {
      ...task('TASK_STATE_COMPLETED'),
      artifacts: [{ name: 'answer', parts: [{ text: '专家答案' }] }],
    }
    let queries = 0
    const read = mock(
      async (_agentId: string, _taskId: string, _signal: AbortSignal) => ({
        task: ++queries === 1 ? task() : completed,
      }),
    )
    expect(
      await waitForExpertTask(
        { ...initial, result: task('TASK_STATE_SUBMITTED') },
        read,
        undefined,
        policy,
      ),
    ).toEqual({ ...initial, result: completed })
    expect(read).toHaveBeenCalledTimes(2)
    expect(
      read.mock.calls.every(
        ([agentId, taskId]) =>
          agentId === initial.agentId && taskId === 'task-1',
      ),
    ).toBe(true)
  })

  it.each([
    'TASK_STATE_COMPLETED',
    'TASK_STATE_FAILED',
    'TASK_STATE_CANCELED',
    'TASK_STATE_REJECTED',
    'TASK_STATE_INPUT_REQUIRED',
    'TASK_STATE_AUTH_REQUIRED',
  ])('returns %s immediately without polling', async (state) => {
    const read = mock(async () => ({ task: task() }))
    const value = { ...initial, result: task(state) }
    expect(await waitForExpertTask(value, read, undefined, policy)).toEqual(
      value,
    )
    expect(read).not.toHaveBeenCalled()
  })

  it('returns immediate Messages without creating a task or polling', async () => {
    const value = {
      ...initial,
      result: { messageId: 'reply-1', parts: [{ text: '答案' }] },
    }
    const read = mock(async () => ({ task: task() }))
    expect(await waitForExpertTask(value, read, undefined, policy)).toEqual(
      value,
    )
    expect(read).not.toHaveBeenCalled()
  })

  it('stops on an interrupted state returned by polling and preserves get_expert_task shape', async () => {
    const interrupted = task('TASK_STATE_INPUT_REQUIRED')
    const read = mock(async () => ({ task: interrupted }))
    expect(
      await waitForExpertTask(
        { agentId: initial.agentId, task: task() },
        read,
        undefined,
        policy,
      ),
    ).toEqual({ agentId: initial.agentId, task: interrupted })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('bounds a slow status request and preserves the accepted task on timeout', async () => {
    let requestSignal: AbortSignal | undefined
    const read = mock(
      (_agentId: string, _taskId: string, signal: AbortSignal) => {
        requestSignal = signal
        return new Promise<{ task: unknown }>(() => {})
      },
    )
    const result = await waitForExpertTask(initial, read, undefined, {
      timeoutMs: 25,
      pollIntervalMs: 1,
    })
    expect(result).toMatchObject({
      ...initial,
      wait: { status: 'pending', taskId: 'task-1', reason: 'timeout' },
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(requestSignal?.aborted).toBe(true)
  })

  it('returns the latest known state and task ID when a status read fails', async () => {
    const read = mock(async () => {
      throw new A2AClientError('A2A_REMOTE_ERROR', 'Unavailable')
    })
    expect(
      await waitForExpertTask(initial, read, undefined, policy),
    ).toMatchObject({
      ...initial,
      wait: {
        status: 'pending',
        taskId: 'task-1',
        reason: 'status_unavailable',
        errorCode: 'A2A_REMOTE_ERROR',
      },
    })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending wait without sending or canceling any remote task', async () => {
    const controller = new AbortController()
    const read = mock(async () => {
      controller.abort()
      return { task: task() }
    })
    await expect(
      waitForExpertTask(initial, read, controller.signal, policy),
    ).rejects.toMatchObject({ code: 'A2A_ABORTED' })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it.each([
    'A2A_EXPERT_DISABLED',
    'A2A_EXPERT_NOT_FOUND',
    'A2A_TASK_NOT_OWNED',
    'A2A_EXPERT_CHANGED',
    'A2A_INVALID_RESPONSE',
  ])(
    'propagates %s instead of masking ownership or registration failures',
    async (code) => {
      const read = mock(async () => {
        throw new A2AClientError(code, 'Rejected')
      })
      await expect(
        waitForExpertTask(initial, read, undefined, policy),
      ).rejects.toMatchObject({ code })
      expect(read).toHaveBeenCalledTimes(1)
    },
  )
})
