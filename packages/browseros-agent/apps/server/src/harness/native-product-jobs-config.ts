import { createHash } from 'node:crypto'
import type { CoreBootstrapOptions } from '@browseros/harness-boot/core-bootstrap'
import type { CallerAccessMethod } from '@browseros/harness-core/access/caller-access'
import type { AgentDefinition } from '@browseros/harness-preset/schema'
import {
  BACKGROUND_AGENT,
  jobsParams,
} from '@browseros/harness-protocol/app/jobs'
import {
  isQueuedWorkflow,
  WorkflowChoiceSchema,
  workflowParams,
} from '@browseros/harness-protocol/app/workflow'
import {
  type NativeProfileBinding,
  NativeProfileBindingSchema,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import { z } from 'zod'
import type { NativeProductBrowserOptions } from './native-product-browser'
import { readLoopModel } from './native-product-browser-config'
import { chatBudget } from './native-product-chat-config'
import { readProfileManifest } from './native-product-manifest'

type Policy = NonNullable<CoreBootstrapOptions['background']>
type Method = Parameters<Policy['allows']>[0]
const methods = Object.keys({ ...jobsParams, ...workflowParams }) as Method[]
const manifest = NativeProfileBindingSchema.extend({
  revision: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/u),
  workflows: z
    .array(WorkflowChoiceSchema)
    .max(8)
    .refine((x) => new Set(x).size === x.length)
    .default([]),
  grants: z.array(z.enum(methods)).min(1).max(methods.length),
}).refine(({ grants }) => new Set(grants).size === grants.length)

export const jobAuthorization = Object.freeze({
  scopeId: 'native-background-text',
  policyRevision: '1',
})
export const jobDefinition = {
  agentDefinitionId: BACKGROUND_AGENT,
  revision: '1',
  driver: 'native-loop',
  creation: 'root',
  instructions: [
    '处理用户明确提交的后台文本任务。只输出文本。没有浏览器、文件、进程、专家或其他工具权限。',
  ],
  tools: [],
  delegationTargets: [],
  budget: chatBudget,
} satisfies AgentDefinition

export interface NativeProductJobs extends Policy {
  readonly model?: NativeProductBrowserOptions
  readonly canExecute: (threadId: string) => boolean
}
export async function readNativeProductJobs(
  environment: Readonly<Record<string, string | undefined>>,
  principal: NativeProfileBinding,
): Promise<NativeProductJobs | undefined> {
  const source = await readProfileManifest(
    environment.HARNESS_NATIVE_JOBS_CONFIG,
    principal,
    (input) => manifest.parse(input),
  )
  if (!source) return
  const { valid } = source
  const { grants, workflows } = source.config
  const model =
    grants.includes('jobs/submit') ||
    (grants.includes('workflow/submit') &&
      workflows.some((x) => x !== 'measure'))
      ? await readLoopModel(environment, 'HARNESS_NATIVE_JOBS', false).catch(
          () => undefined,
        )
      : undefined
  const revision = createHash('sha256')
    .update(
      JSON.stringify([
        principal.profileId,
        principal.subjectId,
        source.config.revision,
        jobDefinition,
        ...(workflows.length ? [{ schema: 1, workflows }] : []),
        model?.provider.providerRevision,
        model?.model.modelId,
      ]),
    )
    .digest('hex')
  const choices = workflows.filter((choice) => {
    if (
      isQueuedWorkflow(choice) &&
      (!grants.includes('jobs/list') ||
        !grants.includes('jobs/read') ||
        !grants.includes('jobs/submit') ||
        !grants.includes('jobs/admission/read'))
    )
      return false
    return choice === 'measure' || !!model
  })
  function allows(method: Method) {
    if (!valid() || !grants.includes(method)) return false
    switch (method) {
      case 'jobs/submit':
        return (
          !!model &&
          grants.includes('jobs/admission/read') &&
          grants.includes('jobs/read') &&
          grants.includes('jobs/list')
        )
      case 'workflow/submit':
        return (
          choices.length > 0 &&
          grants.includes('workflow/list') &&
          grants.includes('workflow/read') &&
          grants.includes('workflow/admission/read')
        )
      case 'workflow/cancel':
        return grants.includes('workflow/read')
      case 'jobs/watch':
        return grants.includes('jobs/list') || grants.includes('workflow/list')
      case 'jobs/cancel':
      case 'jobs/events/read':
        return grants.includes('jobs/read')
      default:
        return true
    }
  }
  return {
    principal,
    revision,
    allows,
    onRevoke: source.onRevoke,
    ...(model && { model }),
    choices,
    canExecute: (threadId) => {
      if (threadId.startsWith(`job.${revision}.`)) return allows('jobs/submit')
      if (!allows('workflow/submit')) return false
      if (threadId.startsWith(`parent.${revision}.`))
        return allows('jobs/submit') && choices.some(isQueuedWorkflow)
      return (
        threadId.startsWith(`flow.${revision}.`) ||
        threadId.startsWith(`side.${revision}.`)
      )
    },
  }
}
export function backgroundGrant(
  jobs: NativeProductJobs | undefined,
  method: CallerAccessMethod,
) {
  if (
    !jobs ||
    !methods.includes(method as Method) ||
    !jobs.allows(method as Method)
  )
    return
  return {
    scopeId: `native-background:${method}`,
    policyRevision: jobs.revision,
  }
}
export function backgroundStorage(
  jobs: NativeProductJobs | undefined,
  grant: { scopeId: string; policyRevision: string },
) {
  return (
    !!jobs &&
    grant.policyRevision === jobs.revision &&
    methods.some(
      (method) =>
        grant.scopeId === `native-background:${method}` && jobs.allows(method),
    )
  )
}

/** 只有当前 Host 的 worker 持有 maintain。换版后允许收尾，Core 不按新路由派发旧执行。 */
export function nativeJobs(
  jobs: NativeProductJobs,
  hostEpoch: string,
): NonNullable<CoreBootstrapOptions['jobs']> {
  return {
    async resolveScope({ caller, threadId, operation }, signal) {
      signal.throwIfAborted()
      if (
        caller.hostEpoch !== hostEpoch ||
        !sameNativeProfileBinding(jobs.principal, caller.principal) ||
        !/^(?:job|flow|side|parent)\.[0-9a-f]{64}\.[a-f0-9-]{36}$/iu.test(
          threadId,
        )
      )
        return null
      if (operation === 'submit' && !jobs.canExecute(threadId)) return null
      const standalone = threadId.startsWith('job.')
      const parent = threadId.startsWith('parent.')
      if (
        operation === 'read' &&
        !(standalone
          ? jobs.allows('jobs/read')
          : jobs.allows('workflow/read') ||
            (parent && jobs.allows('jobs/read')))
      )
        return null
      if (
        operation === 'cancel' &&
        !(standalone
          ? jobs.allows('jobs/cancel')
          : jobs.allows('workflow/cancel') &&
            (!parent || jobs.allows('jobs/cancel')))
      )
        return null
      return {
        hostEpoch,
        principal: caller.principal,
        authorization: jobAuthorization,
        access: operation === 'read' ? 'read' : 'write',
      }
    },
  }
}
