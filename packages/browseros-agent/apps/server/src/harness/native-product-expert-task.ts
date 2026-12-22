import type { ReadCurrentToolPolicyDependencies } from '@browseros/harness-boot/factories/read-current-tool-policy'
import {
  EXPERT_TASK_NAMESPACE,
  EXPERT_TASK_TOOL_NAME,
} from '@browseros/harness-core-api/ports/expert-task'
import type { ToolInvocationIntent } from '@browseros/harness-core-api/ports/tool-executor'
import {
  EXPERT_RESOURCE_NAMESPACE,
  expertReference,
} from '@browseros/harness-experts/registry/catalog'
import { taskArguments } from '@browseros/harness-experts/tools/expert-tasks'
import {
  type createNativeProductExperts,
  expertCancelAuthorization,
  expertReadAuthorization,
} from './native-product-experts'

/** 原任务的两个管理动作各自核权。仅取消允许 external，而且每次必须重新审批。 */
export function expertManagementPolicy(
  action: 'read' | 'cancel',
  authorized: ReturnType<typeof createNativeProductExperts>['canReadTask'],
) {
  const readOnly = action === 'read'
  const scope = readOnly ? expertReadAuthorization : expertCancelAuthorization
  function current(context: ToolInvocationIntent['context']) {
    const { authorization, resources } = context
    const ref = resources.references.find(
      (r) => r.namespace === EXPERT_RESOURCE_NAMESPACE,
    )
    const selection = ref && expertReference(ref.resourceId)
    return (
      !!selection &&
      !resources.workspace &&
      authorization.readOnly === readOnly &&
      authorization.scopeId === scope.scopeId &&
      authorization.policyRevision === scope.policyRevision &&
      authorized(context, selection)
    )
  }
  function allowed(intent: ToolInvocationIntent) {
    const { origin, descriptor, context, resources } = intent
    const args = taskArguments(action, intent.arguments)
    const [resource] = resources
    return (
      origin.source === 'tool-task' &&
      origin.lineage.type === 'root' &&
      descriptor.reference.toolName === EXPERT_TASK_TOOL_NAME[action] &&
      descriptor.namespace === EXPERT_TASK_NAMESPACE &&
      args?.action === action &&
      resources.length === 1 &&
      resource?.namespace === EXPERT_TASK_NAMESPACE &&
      resource.resourceId === args.taskId &&
      context.resources.references.some(
        (ref) =>
          ref.namespace === resource.namespace &&
          ref.resourceId === args.taskId,
      ) &&
      current(context)
    )
  }
  const read: ReadCurrentToolPolicyDependencies['readOwnerPolicy'] = async (
    _live,
    { intent, binding },
  ) => {
    const [resource] = intent.resources
    const expert = intent.context.resources.references.find(
      (r) => r.namespace === EXPERT_RESOURCE_NAMESPACE,
    )
    const selection = expert && expertReference(expert.resourceId)
    if (!resource || !selection || !allowed(intent)) return null
    return {
      binding,
      policyRevision: scope.policyRevision,
      active: true,
      expiresAt: null,
      limits: {
        readOnly,
        effects: readOnly ? ['read'] : ['external'],
        capabilities: [],
      },
      resourceGrants: [
        {
          resource,
          resourceScopeId: binding.resourceScopeId,
          active: true,
          expiresAt: null,
        },
      ],
      approval: readOnly
        ? null
        : {
            reason: '请求外部专家取消原远端任务',
            argumentsSummary: `本地任务句柄 ${resource.resourceId}`,
            resourceScopeSummary: `专家 ${selection.expertId}，版本 ${selection.expertRevision}`,
            expiresAt: intent.deadlineAt,
          },
    }
  }
  return { current, allowed, read }
}
