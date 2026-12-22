import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { ToolInvocationIntent } from '@browseros/harness-core-api/ports/tool-executor'
import { WORKFLOW_TOOL_AGENT } from '@browseros/harness-protocol/app/thread'
import { usesWorkflowTool } from '@browseros/harness-protocol/app/workflow'
import type { NativeProductJobs } from './native-product-jobs-config'

export const statisticsGrant = Object.freeze({
  scopeId: WORKFLOW_TOOL_AGENT,
  policyRevision: '1',
})
/** 白名单内的纯文本统计。零磁盘、零网络、零凭据，在工具派发前后检查原用途。 */
export function registerStatistics(
  jobs: NativeProductJobs,
  registry: ToolRegistry,
) {
  if (!jobs.choices?.some(usesWorkflowTool) || !jobs.allows('workflow/submit'))
    return jobs
  const registration = registry.register(
    {
      scopeId: WORKFLOW_TOOL_AGENT,
      ownerId: WORKFLOW_TOOL_AGENT,
      namespace: 'workflow',
      toolName: 'measure_text',
      revision: '1',
      schemaVersion: 1,
      description: '仅统计当前工作流文本的 Unicode 字符数。',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          assistantText: { type: 'string' },
        },
        additionalProperties: false,
      },
      outputSchema: { type: 'integer' },
      effects: ['read'],
      requiredCapabilities: [],
      concurrencyKey: null,
      idempotency: 'none',
      timeoutMs: 5000,
    },
    {
      async execute(intent, signal) {
        signal.throwIfAborted()
        const value = intent.arguments
        if (
          !allowsStatistics(configured, intent) ||
          !value ||
          typeof value !== 'object' ||
          Array.isArray(value) ||
          Object.keys(value).length !== 1
        )
          throw Error('统计输入无效')
        const text =
          'text' in value
            ? value.text
            : 'assistantText' in value
              ? value.assistantText
              : null
        if (typeof text !== 'string') throw Error('缺少文本')
        const count = Array.from(text).length
        return {
          value: count,
          modelContent: [{ type: 'text', text: String(count) }],
          artifactIds: [],
          delegation: null,
          effects: { coverage: 'complete', resources: [] },
        }
      },
    },
    WORKFLOW_TOOL_AGENT,
  )
  const configured: NativeProductJobs = {
    ...jobs,
    statistics: registration.descriptor.reference,
  }
  return configured
}
export function allowsStatistics(
  jobs: NativeProductJobs | undefined,
  intent: ToolInvocationIntent,
) {
  const { origin, context, descriptor } = intent
  return (
    !!jobs?.statistics &&
    origin.source === 'tool-task' &&
    origin.lineage.type === 'root' &&
    context.authorization.scopeId === statisticsGrant.scopeId &&
    context.authorization.readOnly &&
    context.authorization.policyRevision === statisticsGrant.policyRevision &&
    !context.resources.workspace &&
    context.principal.subjectId === jobs.principal.subjectId &&
    context.principal.profileId === jobs.principal.profileId &&
    descriptor.reference.registrationId === jobs.statistics.registrationId &&
    descriptor.reference.revision === jobs.statistics.revision &&
    jobs.canExecute(origin.turn.threadId) &&
    jobs.allows('workflow/submit')
  )
}
