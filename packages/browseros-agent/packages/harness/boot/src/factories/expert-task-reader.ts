import { isDeepStrictEqual } from 'node:util'
import { contextDigest } from '@browseros/harness-context/data'
import type { AdmissionPlanResolver } from '@browseros/harness-core/access/admission-resolver'
import {
  EXPERT_TASK_CONTROL_AGENT,
  EXPERT_TASK_NAMESPACE,
  EXPERT_TASK_READ_AGENT,
  type RemoteTaskBinding,
} from '@browseros/harness-core-api/ports/expert-task'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { ToolInvocationIntent } from '@browseros/harness-core-api/ports/tool-executor'
import {
  type ExpertAccess,
  expertResource,
} from '@browseros/harness-experts/registry/catalog'
import { staleThread } from './authorized-thread-read'

const source = 'harness-a2a-source-thread'

/** 私有版本同时绑定首次观察、原调用和后续读取线程。原始标识不会投影。 */
export function readerRevision({
  revision: _revision,
  ...binding
}: RemoteTaskBinding) {
  return contextDigest(['expert-task-reader/v1', binding])
}

export function readerRequestId(
  binding: RemoteTaskBinding,
  expectedVersion: number,
  action: 'read' | 'cancel' = 'read',
) {
  if (action === 'cancel')
    return (
      'cancel:' +
      contextDigest(['expert/task/cancel', binding.revision, expectedVersion])
    )
  return contextDigest([
    'expert/task/refresh',
    binding.revision,
    expectedVersion,
  ])
}

export function readerResources(binding: RemoteTaskBinding) {
  return [
    { namespace: EXPERT_TASK_NAMESPACE, resourceId: binding.taskId },
    expertResource(binding.route),
    { namespace: source, resourceId: binding.threadId },
    { namespace: 'harness-a2a-binding', resourceId: binding.revision },
  ]
}

/** 只有可信入口接纳指定的内部 ToolTask 时才提供资源，接纳结束即释放临时关联。 */
export function createExpertTaskReader(
  persistence: HarnessPersistence,
  allowed: (
    access: ExpertAccess,
    binding: RemoteTaskBinding,
    action: 'read' | 'cancel',
  ) => boolean,
  cancellation?: ExpertAccess['authorization'],
) {
  const agent:
    | typeof EXPERT_TASK_CONTROL_AGENT
    | typeof EXPERT_TASK_READ_AGENT = cancellation
    ? EXPERT_TASK_CONTROL_AGENT
    : EXPERT_TASK_READ_AGENT
  type Admission = {
    binding: RemoteTaskBinding
    action: 'read' | 'cancel'
    authorization: ExpertAccess['authorization']
  }
  const admitting = new Map<string, Admission>()
  return {
    agent,
    async admit<T>(admission: Admission, start: () => Promise<T>) {
      const { binding } = admission
      const id = binding.readerThreadId
      if (!id || admitting.has(id)) throw new Error('专家任务查询接纳冲突')
      admitting.set(id, admission)
      try {
        return await start()
      } finally {
        admitting.delete(id)
      }
    },
    bind(resolve: AdmissionPlanResolver): AdmissionPlanResolver {
      return async (request, signal) => {
        const result = await resolve(request, signal)
        if (
          !result.ok ||
          result.value.configuration.agent.agentDefinitionId !== agent
        )
          return result
        const pending = admitting.get(request.execution.threadId)
        if (!pending) return staleThread()
        const { binding, action, authorization } = pending
        const {
          authorization: limit,
          resources,
          configuration,
          budget,
        } = result.value
        const readOnly = action === 'read'
        // 管理线程按 Host 的固定上下限创建。每次实际动作仍只取得各自的授权和时限。
        const ceiling = cancellation ?? authorization
        if (
          !isDeepStrictEqual(limit, { ...ceiling, readOnly: !cancellation }) ||
          (!readOnly &&
            (!cancellation ||
              !isDeepStrictEqual(authorization, cancellation))) ||
          configuration.driver.kind !== 'tool-task' ||
          resources.workspace ||
          request.parent ||
          request.principal.profileId !== binding.profileId ||
          request.principal.subjectId !== binding.subjectId ||
          !allowed(
            { principal: request.principal, authorization },
            binding,
            action,
          )
        )
          return staleThread()
        return {
          ok: true,
          value: {
            ...result.value,
            authorization: { ...authorization, readOnly },
            budget: readOnly
              ? {
                  ...budget,
                  limits: {
                    ...budget.limits,
                    timeoutMs: Math.min(
                      10000,
                      budget.limits.timeoutMs ?? 10000,
                    ),
                  },
                }
              : budget,
            resources: { ...resources, references: readerResources(binding) },
          },
        }
      }
    },
    async resolve(
      context: ToolInvocationIntent['context'],
      threadId: string,
      taskId: string,
      action: 'read' | 'cancel',
      signal: AbortSignal,
    ) {
      const original = context.resources.references.find(
        (ref) => ref.namespace === source,
      )
      if (
        !original ||
        context.authorization.readOnly !== (action === 'read') ||
        context.resources.workspace
      )
        return
      const {
        hostEpoch,
        principal,
        authorization: { scopeId, policyRevision },
      } = context
      const binding = await persistence.read(
        {
          hostEpoch,
          principal,
          authorization: { scopeId, policyRevision },
          access: 'read',
        },
        async ({ expertTasks }) =>
          expertTasks?.find(original.resourceId, taskId),
        { signal },
      )
      if (
        binding &&
        binding.readerThreadId === threadId &&
        isDeepStrictEqual(
          context.resources.references,
          readerResources(binding),
        ) &&
        allowed(context, binding, action)
      )
        return binding
      return undefined
    },
  }
}
