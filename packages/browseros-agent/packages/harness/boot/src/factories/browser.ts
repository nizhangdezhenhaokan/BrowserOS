import { isDeepStrictEqual } from 'node:util'
import { BROWSER_TAB_NAMESPACE } from '@browseros/harness-browser/api'
import type { BrowserService } from '@browseros/harness-browser/service'
import {
  BROWSER_SNAPSHOT,
  createSnapshotTool,
  snapshotDefinition,
} from '@browseros/harness-browser/tools/snapshot'
import { contextDigest } from '@browseros/harness-context/data'
import type {
  AdmissionPlanRequest,
  AdmissionPlanResolver,
} from '@browseros/harness-core/access/admission-resolver'
import type { NativeLoopDriverDependencies } from '@browseros/harness-core/drivers/native-loop-driver'
import type { ToolExecutorDependencies } from '@browseros/harness-core/tools/tool-executor'
import type {
  ExecutionContext,
  ExecutionResourceReference,
} from '@browseros/harness-core-api/execution-context'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { bindBrowserPolicy } from './browser-policy'
import { type BrowserReads, bindBrowserReads, frozenRead } from './browser-read'
import type { bindDelegateAgent, RegisterDelegateAgent } from './delegate-agent'
import type { ResolveToolPolicyDependencies } from './resolve-tool-policy'

export interface BrowserOptions {
  readonly service: BrowserService
  /** Host 只从可信接纳元数据选择当前根执行的一份授予。 */
  readonly selectTab: (
    request: AdmissionPlanRequest,
  ) => ExecutionResourceReference | null
}

function tabReference(references: readonly ExecutionResourceReference[]) {
  const tabs = references.filter(
    ({ namespace }) => namespace === BROWSER_TAB_NAMESPACE,
  )
  return tabs.length === 1 ? tabs[0] : undefined
}

/** 静态和 Cordis 共用一个租约服务，同一工具版本同时控制描述和派发。 */
export function bindBrowser(
  { service, selectTab }: BrowserOptions,
  delegate: ReturnType<typeof bindDelegateAgent>,
  register: RegisterDelegateAgent,
  readCurrent: ResolveToolPolicyDependencies['readCurrent'],
  now: () => number,
  reads?: BrowserReads,
) {
  const scopeId = `${service.hostEpoch}:browser-snapshot`
  const registration = register(
    { ...snapshotDefinition, ownerId: 'browser', scopeId },
    createSnapshotTool(service),
  )
  const { reference } = registration.descriptor
  const matches = (candidate: ToolRegistrationReference) =>
    isDeepStrictEqual(candidate, reference)
  const bound = bindBrowserReads(reads, delegate.reference)
  const policy = bindBrowserPolicy(
    service,
    readCurrent,
    now,
    delegate.reference,
    reference,
    bound,
  )
  function selected(
    context: Pick<ExecutionContext, 'principal' | 'resources'>,
  ) {
    const ref = tabReference(context.resources.references)
    return ref &&
      (!context.resources.references.some(bound.marker) ||
        reads?.owns(context.principal)) &&
      bound.resolve(context.resources.references, ref) !== undefined
      ? service.resolve(ref, context.principal)?.reference
      : undefined
  }
  delegate.attachBrowser({
    select(context) {
      const resource = selected(context)
      return resource
        ? { effects: ['write'], resources: [resource] }
        : undefined
    },
    track: policy.track,
  })

  function childChoice(
    request: AdmissionPlanRequest,
    original: Parameters<typeof bound.plan>[0],
  ) {
    if (!request.parent) return
    const ref = tabReference(request.parent.approvedResources ?? [])
    const grant = ref && service.resolve(ref, request.principal)
    const card = request.parent.item.payload
    const parent =
      card.type === 'tool_call'
        ? policy.parentResources(card.invocationId)
        : undefined
    return (
      grant &&
      parent &&
      bound.plan(original, grant.reference, undefined, parent)
    )
  }
  function toolFor(
    context: Pick<ExecutionContext, 'principal' | 'resources'>,
    parentId: string,
  ) {
    const tab = selected(context)
    if (!tab) return
    const parent = policy.parentResources(parentId)
    if (!parent) return
    const current = bound.resolve(parent, tab)
    if (current === undefined) return
    return (
      current ?? {
        definition: snapshotDefinition,
        scopeId,
        reference,
        binding: undefined,
      }
    )
  }
  return {
    matches: (candidate: ToolRegistrationReference) =>
      matches(candidate) || candidate.toolName === reads?.name,
    matchesSnapshot: matches,
    reads,
    accepts: (selection: NonNullable<AdmissionPlanRequest['browserRead']>) =>
      isDeepStrictEqual(selection, reads?.current()?.selection),
    grantFor: policy.grantFor,
    readCurrent: policy.readCurrent,
    bindAdmission(resolvePlan: AdmissionPlanResolver): AdmissionPlanResolver {
      return async (request, signal) => {
        const plan = await resolvePlan(request, signal)
        if (!plan.ok) return plan
        const { thread } = request.thread
        const { resources } = plan.value
        const remaining = resources.references.filter(
          ({ namespace }) => namespace !== BROWSER_TAB_NAMESPACE,
        )
        if (request.parent && thread.agentDefinitionId === 'browser') {
          const choice = childChoice(request, plan.value)
          if (
            !choice ||
            (frozenRead(choice.configuration) &&
              !reads?.owns(request.principal))
          )
            return {
              ok: false,
              error: {
                message: 'Browser 委派缺少当前 Tab 授予',
                data: {
                  code: HARNESS_ERROR_CODES.PERMISSION_DENIED,
                  retryable: false,
                },
              },
            }
          return {
            ok: true,
            value: {
              ...plan.value,
              configuration: choice.configuration,
              authorization: { ...plan.value.authorization, readOnly: true },
              resources: {
                scopeId: `browser:${request.execution.agentInstanceId}`,
                workspace: null,
                references: choice.references,
              },
            },
          }
        }
        if (request.parent || thread.agentDefinitionId !== 'orchestrator')
          return plan
        // 可信 Browser Turn 一旦指定原 Tab，换授后不能退回当前选择。
        const ref = request.browserTab ?? selectTab(request)
        const grant = ref && service.resolve(ref, request.principal)
        const choice =
          grant && bound.plan(plan.value, grant.reference, request.browserRead)
        if (
          request.browserTab &&
          (!grant ||
            !choice ||
            (request.browserRead && !reads?.owns(request.principal)))
        )
          return {
            ok: false,
            error: {
              message: '原 Browser Tab 授予已失效',
              data: {
                code: HARNESS_ERROR_CODES.STALE_RESOURCE,
                retryable: false,
              },
            },
          }
        return {
          ok: true,
          value: {
            ...plan.value,
            ...(choice && { configuration: choice.configuration }),
            resources: {
              ...resources,
              references: choice
                ? [...remaining, ...choice.references]
                : remaining,
            },
          },
        }
      }
    },
    bindPreset(
      resolve: NativeLoopDriverDependencies['resolvePreset'],
    ): NativeLoopDriverDependencies['resolvePreset'] {
      return (request) => {
        const fixed = resolve?.(request)
        const { context, configuration } = request
        const { lineage } = context
        if (
          !fixed ||
          lineage.type !== 'delegation' ||
          configuration.agent.agentDefinitionId !== 'browser'
        )
          return fixed
        return {
          ...fixed,
          async openResources(signal) {
            const parent = await policy.readParent(context, lineage, signal)
            const resource = selected(context)
            if (
              !parent ||
              !resource ||
              !isDeepStrictEqual(parent.grant.reference, resource)
            )
              throw new Error('Browser 子实例缺少有效父派发与 Tab 授予')
            return service.open(
              {
                hostEpoch: context.hostEpoch,
                principal: context.principal,
                execution: context.execution,
                resourceScopeId: context.resources.scopeId,
              },
              parent.target,
              resource,
              parent.signal,
              Math.min(parent.expiresAt, context.deadlineAt ?? Infinity),
            )
          },
          restrict(setup) {
            if (
              setup.assembly.toolChoice === 'none' &&
              setup.assembly.tools.length
            )
              return fixed.restrict(setup)
            const tool = toolFor(context, lineage.parentInvocationId)
            if (
              !tool ||
              !isDeepStrictEqual(frozenRead(configuration), tool.binding)
            )
              throw new Error('原只读工具已失效')
            const { reference } = tool
            const definition = {
              name: reference.toolName,
              description: tool.definition.description,
              inputSchema: tool.definition.inputSchema,
            }
            const contribution = {
              definition,
              source: {
                type: 'tool-definition' as const,
                toolName: reference.toolName,
                revision: reference.revision,
                digest: contextDigest(definition),
              },
            }
            if (
              setup.toolReferences.some(
                (r) =>
                  r.toolName === BROWSER_SNAPSHOT || r.toolName === reads?.name,
              ) ||
              setup.assembly.tools.some(
                (r) =>
                  r.definition.name === BROWSER_SNAPSHOT ||
                  r.definition.name === reads?.name,
              )
            )
              throw new Error('Browser 只读工具与已有贡献重名')
            return fixed.restrict({
              ...setup,
              toolReferences: tool.binding
                ? [reference]
                : [...setup.toolReferences, reference],
              assembly: {
                ...setup.assembly,
                tools: tool.binding
                  ? [contribution]
                  : [...setup.assembly.tools, contribution],
                toolChoice: 'auto',
              },
            })
          },
        }
      }
    },
    resolveScope: ((context, origin, candidate) => {
      if (origin.source !== 'model' || origin.lineage.type !== 'delegation')
        return
      const tool = toolFor(context, origin.lineage.parentInvocationId)
      return tool &&
        isDeepStrictEqual(tool.reference, candidate) &&
        service.lease({
          hostEpoch: context.hostEpoch,
          principal: context.principal,
          execution: origin.turn,
          resourceScopeId: context.resources.scopeId,
        })
        ? tool.scopeId
        : undefined
    }) satisfies ToolExecutorDependencies['resolveScope'],
    resolveAction: ((_registered, _args, context) => {
      const resource = selected(context)
      return resource ? { effects: ['read'], resources: [resource] } : undefined
    }) satisfies ToolExecutorDependencies['resolveAction'],
    dispose: registration.dispose,
  }
}
