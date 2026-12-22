import {
  EXPERT_TASK_CONTROL_AGENT,
  EXPERT_TASK_READ_AGENT,
} from '@browseros/harness-protocol/app/thread'
import type { ExpertVersionReference } from '../configuration'

export { EXPERT_TASK_CONTROL_AGENT, EXPERT_TASK_READ_AGENT }

/** 由宿主批准的私有 A2A 1.0 JSON-RPC 路由。 */
export interface ExpertTaskRoute extends ExpertVersionReference {
  readonly configRevision: string
  readonly endpoint: string
  readonly authentication: 'none' | 'bearer'
  readonly tenant?: string
}

export const EXPERT_RESOURCE_NAMESPACE = 'harness-a2a-expert'
export const EXPERT_TASK_CANCEL_SCOPE = 'native-expert-task-cancel'
export const EXPERT_TASK_NAMESPACE = 'harness-a2a-task'
export const EXPERT_TASK_TOOL_NAME = {
  send: 'call_expert_agent',
  read: 'get_expert_task',
  cancel: 'cancel_expert_task',
} as const

/** 固定 ToolTask 仅此入口可申请非只读接纳。调用、资源、审批和实际派发仍须逐项核验。 */
export function isExpertCancelAdmission(
  agent: string,
  scopeId: string,
  request: Pick<
    import('@browseros/harness-protocol/app/turn').TurnStartParams,
    'clientRequestId' | 'input'
  >,
) {
  const [input] = request.input
  return (
    agent === EXPERT_TASK_CONTROL_AGENT &&
    scopeId === EXPERT_TASK_CANCEL_SCOPE &&
    /^cancel:[a-f0-9]{64}$/u.test(request.clientRequestId) &&
    request.input.length === 1 &&
    input?.type === 'text' &&
    input.text === `工具任务：${EXPERT_TASK_TOOL_NAME.cancel}`
  )
}

export const EXPERT_TASK_PURPOSE = {
  send: 'a2a-task-send',
  read: 'a2a-task-read',
  cancel: 'a2a-task-cancel',
} as const

export type ExpertTaskAction = keyof typeof EXPERT_TASK_PURPOSE
export type ExpertTaskPurpose = (typeof EXPERT_TASK_PURPOSE)[ExpertTaskAction]

export { isTerminalExpertTask } from '@browseros/harness-protocol/app/expert-task'
export type RemoteTaskState =
  import('@browseros/harness-protocol/app/expert-task').ExpertTaskObservation['state']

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
  /** 签名管理在同一独立线程中串行结算。原调用的首次观察保持不变。 */
  readonly readerThreadId?: string
}

export interface ExpertQueryTurn {
  /** 同一管理线程中前一次接纳的序号。用来校验原请求，首笔为零。 */
  readonly expectedVersion: number
  readonly turnId: string
  readonly clientRequestId: string
  readonly acceptedSeq: number
}

export interface RemoteTaskReader {
  /** 同一读视图点查最新尝试和最近成功。实际内容仍须按原接纳及调用核验。 */
  readonly queryTurn: (
    binding: RemoteTaskBinding,
    completed: boolean,
    action?: 'read' | 'cancel',
  ) => Promise<ExpertQueryTurn | null>
  /** 即时消息没有本地任务句柄。只能按原调用和原 Thread 反查首次交换。 */
  readonly findByInvocation: (
    threadId: string,
    turnId: string,
    invocationId: string,
  ) => Promise<RemoteTaskBinding | null>
  readonly find: (
    threadId: string,
    taskId: string,
  ) => Promise<RemoteTaskBinding | null>
}

export interface RemoteTaskRepository {
  readonly linkReader: (
    binding: RemoteTaskBinding,
    readerThreadId: string,
    revision: string,
    agent?: typeof EXPERT_TASK_READ_AGENT | typeof EXPERT_TASK_CONTROL_AGENT,
  ) => Promise<boolean>
  readonly reserve: (binding: RemoteTaskBinding) => Promise<boolean>
  readonly observe: (
    binding: RemoteTaskBinding,
    observation: RemoteTaskObservation,
    revision: string,
  ) => Promise<boolean>
}
