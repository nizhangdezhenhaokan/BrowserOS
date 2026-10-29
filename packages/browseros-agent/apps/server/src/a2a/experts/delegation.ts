import { abortable } from '../abort'
import { A2AClientError, normalizeA2AError } from '../errors'
import {
  CancelTaskRequest,
  GetTaskRequest,
  Message,
  SendMessageRequest,
  Task,
  TaskState,
} from '../sdk/types'
import { type ExpertRegistry, expertError } from './registry'
import { withExpertSourceLinks } from './source-links'
import type { ExpertRecord } from './store'

const terminal = new Set([
  TaskState.TASK_STATE_COMPLETED,
  TaskState.TASK_STATE_FAILED,
  TaskState.TASK_STATE_CANCELED,
  TaskState.TASK_STATE_REJECTED,
])
// Serialize first messages so parallel tool calls adopt the same expert context.
const turns = new Map<string, Promise<unknown>>()
export class ExpertDelegation {
  constructor(
    private readonly registry: ExpertRegistry,
    private readonly conversationId: string,
  ) {}
  async list() {
    return (await this.registry.list())
      .filter((expert) => expert.enabled)
      .map((expert) => ({
        id: expert.id,
        name: expert.name,
        description: expert.card.description,
        skills: expert.card.skills,
        streaming: expert.card.streaming,
        protocol: expert.protocol,
      }))
  }

  async send(
    agentId: string,
    text: string,
    taskId?: string,
    signal?: AbortSignal,
  ) {
    const key = `${this.conversationId}:${agentId}`
    const previous = turns.get(key) ?? Promise.resolve()
    const result = previous
      .catch(() => {})
      .then(async () => {
        signal?.throwIfAborted()
        const record = await this.registry.enabled(agentId)
        const binding = taskId ? await this.ownedTask(record, taskId) : null
        if (binding?.task.status && terminal.has(binding.task.status.state)) {
          throw expertError(
            'A2A_TASK_TERMINAL',
            'A terminal Task cannot be continued; send a new message without taskId',
            409,
          )
        }
        const context = await this.registry.store.context(
          agentId,
          this.conversationId,
        )
        const contextId =
          binding?.task.contextId ??
          (context?.revision === record.revision
            ? context.contextId
            : undefined)
        const request = SendMessageRequest.fromJSON({
          message: {
            messageId: crypto.randomUUID(),
            role: 'ROLE_USER',
            parts: [{ text }],
            contextId,
            taskId,
          },
          // Long-running tasks return an acknowledgement; the agent can query them without retransmission.
          configuration: { returnImmediately: true },
        })
        const remoteResponse = await this.registry.client.sendMessage(
          record.remote,
          request,
          { signal },
        )
        const response =
          'id' in remoteResponse
            ? withExpertSourceLinks(remoteResponse)
            : remoteResponse
        if (
          'id' in response &&
          (!response.id ||
            !response.contextId ||
            (taskId && response.id !== taskId))
        ) {
          throw new A2AClientError(
            'A2A_INVALID_RESPONSE',
            'Expert returned an invalid Task identity',
          )
        }
        await this.registry.store.remember(
          record,
          this.conversationId,
          response.contextId,
          'id' in response ? response : undefined,
        )
        return {
          agentId,
          result:
            'messageId' in response
              ? Message.toJSON(response)
              : Task.toJSON(response),
          source: 'external-agent-data' as const,
        }
      })
    turns.set(key, result)
    const clear = () => {
      if (turns.get(key) === result) turns.delete(key)
    }
    void result.then(clear, clear)
    return (signal ? abortable(result, signal) : result).catch((error) => {
      throw normalizeA2AError(error, signal)
    })
  }

  async getTask(agentId: string, taskId: string, signal?: AbortSignal) {
    const record = await this.registry.enabled(agentId)
    await this.ownedTask(record, taskId)
    const task = withExpertSourceLinks(
      await this.registry.client.getTask(
        record.remote,
        GetTaskRequest.fromJSON({ id: taskId, historyLength: 10 }),
        { signal },
      ),
    )
    if (task.id !== taskId)
      throw new A2AClientError(
        'A2A_INVALID_RESPONSE',
        'Expert returned a different Task',
      )
    await this.registry.store.remember(
      record,
      this.conversationId,
      task.contextId,
      task,
    )
    return {
      agentId,
      task: Task.toJSON(task),
      source: 'external-agent-data' as const,
    }
  }
  async cancelTask(agentId: string, taskId: string, signal?: AbortSignal) {
    const record = await this.registry.enabled(agentId)
    await this.ownedTask(record, taskId)
    const task = withExpertSourceLinks(
      await this.registry.client.cancelTask(
        record.remote,
        CancelTaskRequest.fromJSON({ id: taskId }),
        { signal },
      ),
    )
    if (task.id !== taskId)
      throw new A2AClientError(
        'A2A_INVALID_RESPONSE',
        'Expert returned a different Task',
      )
    await this.registry.store.remember(
      record,
      this.conversationId,
      task.contextId,
      task,
    )
    return {
      agentId,
      task: Task.toJSON(task),
      source: 'external-agent-data' as const,
    }
  }
  private async ownedTask(record: ExpertRecord, taskId: string) {
    const binding = await this.registry.store.task(
      record.id,
      this.conversationId,
      taskId,
    )
    if (!binding || binding.revision !== record.revision)
      throw expertError(
        'A2A_TASK_NOT_OWNED',
        'Task does not belong to this conversation and expert configuration',
        403,
      )
    return binding
  }
}
