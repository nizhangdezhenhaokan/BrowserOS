import { randomUUID } from 'node:crypto'
import type {
  CoreBootstrapOptions,
  CoreBootstrapTools,
} from '@browseros/harness-boot/core-bootstrap'
import type { ReadCurrentToolPolicyDependencies } from '@browseros/harness-boot/factories/read-current-tool-policy'
import {
  createModelCredentialResolver,
  MODEL_CREDENTIAL_PURPOSE,
} from '@browseros/harness-boot/factories/resolve-model-credential'
import {
  CONTEXT_ASSEMBLY_REVISION,
  type ContextServiceDependencies,
  createContextService,
} from '@browseros/harness-context/service'
import {
  createNativeLoopDriver,
  NATIVE_LOOP_CAPABILITIES,
  type NativeLoopTurnSetup,
} from '@browseros/harness-core/drivers/native-loop-driver'
import type { ScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import { DELEGATE_AGENT } from '@browseros/harness-core/tools/delegate-agent'
import type {
  ExecutionAuthorization,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import type {
  CredentialRef,
  CredentialSource,
} from '@browseros/harness-credentials/api'
import { createCredentialResolver } from '@browseros/harness-credentials/service'
import { createCatalogModelService } from '@browseros/harness-models/catalog/model-service'
import {
  type CatalogProvider,
  createModelCatalog,
} from '@browseros/harness-models/catalog/registry'
import { browserDefinition } from '@browseros/harness-preset/agents/browser'
import { orchestratorDefinition } from '@browseros/harness-preset/agents/orchestrator'
import { createPresetRegistry } from '@browseros/harness-preset/registry'
import { sameNativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import type { NativeBrowserGatewayOptions } from './native-stdio'

/** 由可信进程内调用方提供一个精确模型及其原凭据、计量和授予消费入口。 */
export interface NativeProductBrowserOptions
  extends Pick<ContextServiceDependencies, 'estimateTokens'>,
    Pick<NativeBrowserGatewayOptions, 'onGrant'> {
  readonly provider: Omit<CatalogProvider, 'models'>
  readonly model: CatalogProvider['models'][number]
  readonly credentialRef: CredentialRef
  readonly credentialSource: CredentialSource
}

type Core = CoreBootstrapOptions['core']
type AdmissionRequest = Parameters<Core['resolveAdmissionPlan']>[0]
type DispatchCheck = Parameters<Core['authorizeDispatch']>[0]

const driver = {
  kind: 'native-loop',
  capabilities: NATIVE_LOOP_CAPABILITIES,
} as const
const browserBudget = Object.freeze({
  maxSteps: 2,
  maxModelAttempts: 2,
  maxToolCalls: 1,
  maxInputTokens: 24_576,
  maxOutputTokens: 1024,
  timeoutMs: 25_000,
  maxConcurrency: 1,
  maxArtifactBytes: 0,
})
const rootBudget = Object.freeze({
  ...browserBudget,
  maxSteps: 4,
  maxModelAttempts: 4,
  maxToolCalls: 2,
  maxInputTokens: 98_304,
  maxOutputTokens: 4096,
  timeoutMs: 35_000,
})

function agentFor(source: 'root' | 'delegation') {
  return source === 'root' ? orchestratorDefinition : browserDefinition
}

/** 与工作区共用原产品 owner；工具定义和派发引用由 Boot 成对贡献。 */
export function createNativeProductBrowser(
  options: NativeProductBrowserOptions,
  owner: {
    readonly hostEpoch: string
    readonly principal: ExecutionPrincipal
    readonly authorization: Pick<
      ExecutionAuthorization,
      'scopeId' | 'policyRevision'
    >
    readonly scopes: ScopeRegistry
    readonly scheduleDeadline: Core['scheduleDeadline']
  },
) {
  const { hostEpoch, principal, authorization, scopes, scheduleDeadline } =
    owner
  const { provider, estimateTokens, onGrant } = options
  if (typeof estimateTokens !== 'function')
    throw new Error('Browser Preset 需要可信模型计量器')
  const model = {
    providerId: provider.providerId,
    providerRevision: provider.providerRevision,
    modelId: options.model.modelId,
  }
  const owns = (context: {
    hostEpoch: string
    principal: ExecutionPrincipal
  }) =>
    context.hostEpoch === hostEpoch &&
    sameNativeProfileBinding(principal, context.principal)
  const credentials = createCredentialResolver(
    hostEpoch,
    options.credentialSource,
  )
  credentials.grant(
    { principal, authorization, model, purpose: MODEL_CREDENTIAL_PURPOSE },
    options.credentialRef,
  )
  const modelCatalog = createModelCatalog({
    hostEpoch,
    isAllowed: (candidate) => sameNativeProfileBinding(principal, candidate),
    resolveCredential: createModelCredentialResolver(scopes, credentials),
  })
  modelCatalog.publish(
    principal.profileId,
    1,
    [{ ...provider, models: [options.model] }],
    model,
  )
  const modelService = createCatalogModelService(modelCatalog)
  const presets = createPresetRegistry(hostEpoch)
  presets.publish(principal.profileId, {
    revision: 1,
    defaultRootAgentId: orchestratorDefinition.agentDefinitionId,
    agents: [orchestratorDefinition, browserDefinition].map((agent) => ({
      presetId: agent.agentDefinitionId,
      revision: '1',
      agent,
      model,
    })),
  })
  const delegateAgent = { budget: browserBudget, timeoutMs: 30_000 }
  const browserGateway: NativeBrowserGatewayOptions = {
    scopes,
    ...(onGrant && { onGrant }),
  }
  const context = createContextService({
    estimateTokens,
    now: Date.now,
    scheduleDeadline,
  })
  const setup: NativeLoopTurnSetup = {
    settings: {
      maxOutputTokens: Math.min(256, options.model.maxOutputTokens),
      temperature: null,
      reasoningEffort: 'off',
      stop: [],
    },
    modelLimits: {
      maxRequestBytes: provider.maxRequestBytes,
      maxStreamBytes: provider.maxStreamBytes,
      maxParts: provider.maxParts,
    },
    maxHistoryRecords: 32,
    assembly: {
      assemblyRevision: CONTEXT_ASSEMBLY_REVISION,
      instructions: [],
      data: [],
      tools: [],
      toolChoice: 'none',
      limits: {
        maxInputTokens: browserBudget.maxInputTokens,
        maxInputBytes: provider.maxRequestBytes,
        maxMessages: 16,
        maxTools: 1,
        maxInstructionParts: 1,
        maxMetadataBytes: 32_768,
      },
    },
    toolReferences: [],
    toolLimits: {
      maxArgumentsBytes: 8192,
      maxResultBytes: 65_536,
      maxModelContentBytes: 16_384,
      maxArtifacts: 0,
      maxResourceEffects: 0,
    },
  }
  const createDrivers: CoreBootstrapTools['createDrivers'] = (
    executor,
    persistence,
    observability,
    stepHooks,
    _bindExpertTaskSetup,
    resolvePreset,
  ) => [
    createNativeLoopDriver({
      executor,
      persistence,
      observability,
      ...(stepHooks && { stepHooks }),
      ...(resolvePreset && { resolvePreset }),
      resolveTurnSetup: () => setup,
      model: modelService,
      context,
      clock: { now: Date.now },
      nextId: () => randomUUID(),
      nextItemId: randomUUID,
    }),
  ]
  const readDelegationPolicy: ReadCurrentToolPolicyDependencies['readOwnerPolicy'] =
    async (live, { binding, intent }) => {
      const { reference, namespace } = intent.descriptor
      if (
        !owns(live) ||
        intent.origin.source !== 'model' ||
        intent.context.authorization.readOnly ||
        reference.toolName !== DELEGATE_AGENT ||
        namespace !== 'local-delegation'
      )
        return null
      return {
        binding,
        policyRevision: authorization.policyRevision,
        active: true,
        expiresAt: null,
        limits: { readOnly: false, effects: ['write'], capabilities: [] },
        resourceGrants: [],
        approval: {
          reason: '确认本次 Browser 委派',
          argumentsSummary: '委派一次浏览器任务',
          resourceScopeSummary: '读取当前已授予的 Tab',
          expiresAt: intent.deadlineAt,
        },
      }
    }
  return {
    presets,
    modelCatalog,
    delegateAgent,
    browserGateway,
    createDrivers,
    readDelegationPolicy,
    // 接纳固定根/子角色，Tab 由 Gateway 按原审批资源提供。
    resolveAdmission(request: AdmissionRequest) {
      const { thread } = request.thread
      const child = thread.origin.type === 'delegation'
      const agent = agentFor(thread.origin.type)
      if (
        !owns(request) ||
        thread.profileId !== principal.profileId ||
        thread.driver !== driver.kind ||
        thread.agentDefinitionId !== agent.agentDefinitionId ||
        child !== Boolean(request.parent) ||
        (request.parent && !owns(request.parent.context)) ||
        request.workspace
      )
        return
      return {
        configuration: {
          revision: 'native-browser-v1',
          profileId: principal.profileId,
          agent: {
            agentDefinitionId: agent.agentDefinitionId,
            revision: agent.revision,
          },
          driver: { ...driver, model },
        },
        authorization: { ...authorization, readOnly: child },
        budget: {
          accountId:
            request.parent?.context.budget.accountId ??
            request.execution.turnId,
          limits: child ? browserBudget : rootBudget,
        },
        resources: {
          scopeId: request.execution.agentInstanceId,
          workspace: null,
          references: [],
        },
        deadlineAt: null,
        parent: null,
      }
    },
    canDispatch({ context, configuration }: DispatchCheck) {
      const agent = agentFor(context.lineage.type)
      const child = context.lineage.type === 'delegation'
      return (
        owns(context) &&
        configuration.profileId === principal.profileId &&
        configuration.driver.kind === driver.kind &&
        configuration.agent.agentDefinitionId === agent.agentDefinitionId &&
        configuration.preset?.presetId === agent.agentDefinitionId &&
        configuration.preset.revision === '1' &&
        context.authorization.scopeId === authorization.scopeId &&
        context.authorization.policyRevision === authorization.policyRevision &&
        context.authorization.readOnly === child &&
        context.resources.workspace === null &&
        modelCatalog.select(principal, configuration.driver.model)?.modelId ===
          model.modelId
      )
    },
  }
}
