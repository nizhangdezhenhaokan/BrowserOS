import type { ExpertVersionReference } from '../configuration'

/** 由宿主批准的私有 A2A 1.0 JSON-RPC 路由。 */
export interface ExpertTaskRoute extends ExpertVersionReference {
  readonly configRevision: string
  readonly endpoint: string
  readonly authentication: 'none' | 'bearer'
  readonly tenant?: string
}

export const EXPERT_RESOURCE_NAMESPACE = 'harness-a2a-expert'
export const EXPERT_TASK_NAMESPACE = 'harness-a2a-task'
export const EXPERT_TASK_TOOL_NAME = {
  send: 'call_expert_agent',
  read: 'get_expert_task',
  cancel: 'cancel_expert_task',
} as const

export const EXPERT_TASK_PURPOSE = {
  send: 'a2a-task-send',
  read: 'a2a-task-read',
  cancel: 'a2a-task-cancel',
} as const

export type ExpertTaskAction = keyof typeof EXPERT_TASK_PURPOSE
export type ExpertTaskPurpose = (typeof EXPERT_TASK_PURPOSE)[ExpertTaskAction]

export type RemoteTaskState =
  | 'submitted'
  | 'working'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'input-required'
  | 'rejected'
  | 'auth-required'

export function isTerminalExpertTask(state: RemoteTaskState) {
  return (
    state === 'completed' ||
    state === 'failed' ||
    state === 'canceled' ||
    state === 'rejected'
  )
}

export type RemoteTaskObservation =
  | {
      readonly type: 'task'
      readonly remoteTaskId: string
      readonly contextId: string
      readonly state: RemoteTaskState
    }
  | { readonly type: 'message'; readonly messageId: string }

export interface RemoteTaskBinding {
  readonly taskId: string
  readonly profileId: string
  readonly subjectId: string
  readonly threadId: string
  readonly agentInstanceId: string
  readonly managerResourceId: string
  readonly turnId: string
  readonly itemId: string
  readonly invocationId: string
  readonly claimRevision: string
  readonly messageId: string
  readonly route: ExpertTaskRoute
  readonly revision: string
  readonly observation: RemoteTaskObservation | null
}

export interface RemoteTaskReader {
  readonly find: (
    threadId: string,
    taskId: string,
  ) => Promise<RemoteTaskBinding | null>
}

export interface RemoteTaskRepository {
  readonly reserve: (binding: RemoteTaskBinding) => Promise<boolean>
  readonly observe: (
    binding: RemoteTaskBinding,
    observation: RemoteTaskObservation,
    revision: string,
  ) => Promise<boolean>
}
