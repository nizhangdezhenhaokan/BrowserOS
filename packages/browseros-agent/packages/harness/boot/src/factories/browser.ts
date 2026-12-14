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
) {
  const scopeId = `${service.hostEpoch}:browser-snapshot`
  const registration = register(
    { ...snapshotDefinition, ownerId: 'browser', scopeId },
    createSnapshotTool(service),
  )
  const { reference } = registration.descriptor
  const matches = (candidate: ToolRegistrationReference) =>
    isDeepStrictEqual(candidate, reference)
  const policy = bindBrowserPolicy(
    service,
    readCurrent,
    now,
    delegate.reference,
    reference,
  )
  function selected(
    context: Pick<ExecutionContext, 'principal' | 'resources'>,
  ) {
    const ref = tabReference(context.resources.references)
    return ref && service.resolve(ref, context.principal)?.reference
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

  const definition = {
    name: BROWSER_SNAPSHOT,
    description: snapshotDefinition.description,
    inputSchema: snapshotDefinition.inputSchema,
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
  return {
    matches,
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
          const ref = tabReference(request.parent.approvedResources ?? [])
          const grant = ref && service.resolve(ref, request.principal)
          if (!grant)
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
              authorization: { ...plan.value.authorization, readOnly: true },
              resources: {
                scopeId: `browser:${request.execution.agentInstanceId}`,
                workspace: null,
                references: [grant.reference],
              },
            },
          }
        }
        if (request.parent || thread.agentDefinitionId !== 'orchestrator')
          return plan
        // 可信 Browser Turn 一旦指定原 Tab，换授后不能退回当前选择。
        const ref = request.browserTab ?? selectTab(request)
        const grant = ref && service.resolve(ref, request.principal)
        if (request.browserTab && !grant)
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
            resources: {
              ...resources,
              references: grant ? [...remaining, grant.reference] : remaining,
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
            if (
              setup.toolReferences.some(
                ({ toolName }) => toolName === BROWSER_SNAPSHOT,
              ) ||
              setup.assembly.tools.some(
                ({ definition }) => definition.name === BROWSER_SNAPSHOT,
              )
            )
              throw new Error('Browser 快照与已有贡献重名')
            return fixed.restrict({
              ...setup,
              toolReferences: [...setup.toolReferences, reference],
              assembly: {
                ...setup.assembly,
                tools: [...setup.assembly.tools, contribution],
                toolChoice: 'auto',
              },
            })
          },
        }
      }
    },
    resolveScope: ((context, origin, candidate) =>
      origin.source === 'model' &&
      origin.lineage.type === 'delegation' &&
      matches(candidate) &&
      service.lease({
        hostEpoch: context.hostEpoch,
        principal: context.principal,
        execution: origin.turn,
        resourceScopeId: context.resources.scopeId,
      })
        ? scopeId
        : undefined) satisfies ToolExecutorDependencies['resolveScope'],
    resolveAction: ((_registered, _args, context) => {
      const resource = selected(context)
      return resource ? { effects: ['read'], resources: [resource] } : undefined
    }) satisfies ToolExecutorDependencies['resolveAction'],
    dispose: registration.dispose,
  }
}
