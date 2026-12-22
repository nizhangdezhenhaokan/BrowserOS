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
import type { AdmissionPlan } from '@browseros/harness-core/access/admission-resolver'
import {
  createNativeLoopDriver,
  NATIVE_LOOP_CAPABILITIES,
  type NativeLoopTurnSetup,
} from '@browseros/harness-core/drivers/native-loop-driver'
import { EXPERT_TURN_AGENT } from '@browseros/harness-core/runtime/expert-turn'
import type { ScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import { DELEGATE_AGENT } from '@browseros/harness-core/tools/delegate-agent'
import type {
  ExecutionAuthorization,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import { EXPERT_TASK_TOOL_NAME } from '@browseros/harness-core-api/ports/expert-task'
import type {
  CredentialRef,
  CredentialSource,
} from '@browseros/harness-credentials/api'
import { createCredentialResolver } from '@browseros/harness-credentials/service'
import { createCatalogModelService } from '@browseros/harness-models/catalog/model-service'
import {
  type CatalogProvider,
  createModelCatalog,
  type ModelCatalog,
} from '@browseros/harness-models/catalog/registry'
import { browserDefinition } from '@browseros/harness-preset/agents/browser'
import { orchestratorDefinition } from '@browseros/harness-preset/agents/orchestrator'
import {
  createPresetRegistry,
  type PresetRegistry,
} from '@browseros/harness-preset/registry'
import { resolveFixedPreset } from '@browseros/harness-preset/resolver'
import { CHAT_TURN_AGENT } from '@browseros/harness-protocol/app/chat-turn'
import { sameCatalogModel } from '@browseros/harness-protocol/app/preset'
import { sameNativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import {
  chatAuthorization,
  chatBudget,
  chatDefinition,
} from './native-product-chat-config'
import {
  type CanSendExpertText,
  expertBudget,
  expertDefinition,
} from './native-product-expert-turn'
import { expertSendAuthorization } from './native-product-experts'
import {
  jobAuthorization,
  jobDefinition,
  type NativeProductJobs,
} from './native-product-jobs-config'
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

/** 只公开产品装配使用的 Boot 契约，避免驱动回调的内部类型进入服务端声明。 */
interface NativeProductLoop extends Pick<CoreBootstrapTools, 'createDrivers'> {
  readonly presets: PresetRegistry
  readonly modelCatalog: ModelCatalog
  readonly delegateAgent: NonNullable<CoreBootstrapOptions['delegateAgent']>
  readonly browserGateway: NativeBrowserGatewayOptions
  readonly readDelegationPolicy: ReadCurrentToolPolicyDependencies['readOwnerPolicy']
  resolveAdmission(request: AdmissionRequest): AdmissionPlan | undefined
  canDispatch(check: DispatchCheck): boolean
}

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

function selectionOf(options: NativeProductBrowserOptions) {
  return {
    providerId: options.provider.providerId,
    providerRevision: options.provider.providerRevision,
    modelId: options.model.modelId,
  }
}

function limitsOf({ provider }: NativeProductBrowserOptions) {
  return {
    maxRequestBytes: provider.maxRequestBytes,
    maxStreamBytes: provider.maxStreamBytes,
    maxParts: provider.maxParts,
  }
}

function validateTextRoutes(
  options: NativeProductBrowserOptions,
  owner: Parameters<typeof createNativeProductLoop>[1],
) {
  const { chat, alternate, jobs, browserEnabled } = owner
  const background = jobs?.model
  const { provider } = options
  // 只有纯对话装配的主路由就是 chat。混合装配即使传入同一对象也必须拒绝共享。
  const chatOnly = !browserEnabled && !owner.canSend && chat === options
  if (
    chat &&
    (typeof chat.estimateTokens !== 'function' ||
      (!chatOnly &&
        (chat.provider.providerId === provider.providerId ||
          chat.credentialRef === options.credentialRef)))
  )
    throw new Error('Native Chat 需要独立的模型与凭据引用')
  if (
    alternate &&
    (!chat ||
      typeof alternate.estimateTokens !== 'function' ||
      [options, chat].some(
        (route) =>
          route.credentialRef === alternate.credentialRef ||
          route.provider.providerId === alternate.provider.providerId,
      ))
  )
    throw new Error('备用对话路由必须独立')
  const chatRoutes = chat ? [chat, ...(alternate ? [alternate] : [])] : []
  if (
    background &&
    [...chatRoutes, ...(browserEnabled || owner.canSend ? [options] : [])].some(
      (route) =>
        route.provider.providerId === background.provider.providerId ||
        route.credentialRef === background.credentialRef,
    )
  )
    throw new Error('后台任务需要独立提供方和凭据')
  const textRoutes = background ? [...chatRoutes, background] : chatRoutes

  return { chatRoutes, chatOnly, textRoutes }
}

/** 与工作区共用原产品 owner；工具定义和派发引用由 Boot 成对贡献。 */
export function createNativeProductLoop(
  options: NativeProductBrowserOptions,
  owner: {
    readonly hostEpoch: string
    readonly principal: ExecutionPrincipal
    readonly authorization: Pick<
      ExecutionAuthorization,
      'scopeId' | 'policyRevision'
    >
    readonly canSend?: CanSendExpertText
    readonly browserEnabled: boolean
    readonly browserReadTool?: string
    readonly jobs?: NativeProductJobs
    readonly chat?: NativeProductBrowserOptions
    readonly alternate?: NativeProductBrowserOptions
    readonly scopes: ScopeRegistry
    readonly scheduleDeadline: Core['scheduleDeadline']
  },
): NativeProductLoop {
  const { hostEpoch, principal, authorization, scopes, scheduleDeadline } =
    owner
  const { provider, estimateTokens, onGrant } = options
  if (typeof estimateTokens !== 'function')
    throw new Error('Native Loop 需要可信模型计量器')
  const { chat, alternate, browserEnabled, jobs } = owner
  const background = jobs?.model
  const model = selectionOf(options)
  const chatModel = chat && selectionOf(chat)
  const { chatRoutes, chatOnly, textRoutes } = validateTextRoutes(
    options,
    owner,
  )
  function chatRoute(reference: ReturnType<typeof selectionOf>) {
    return chatRoutes.find((route) =>
      sameCatalogModel(selectionOf(route), reference),
    )
  }
  function textRoute(reference: ReturnType<typeof selectionOf>) {
    return textRoutes.find((route) =>
      sameCatalogModel(selectionOf(route), reference),
    )
  }
  const owns = (context: {
    hostEpoch: string
    principal: ExecutionPrincipal
  }) =>
    context.hostEpoch === hostEpoch &&
    sameNativeProfileBinding(principal, context.principal)
  const credentials = createCredentialResolver(hostEpoch, (ref, signal) =>
    (
      textRoutes.find((route) => route.credentialRef === ref) ?? options
    ).credentialSource(ref, signal),
  )
  if (background)
    credentials.grant(
      {
        principal,
        authorization: jobAuthorization,
        model: selectionOf(background),
        purpose: MODEL_CREDENTIAL_PURPOSE,
      },
      background.credentialRef,
    )
  for (const route of chatRoutes)
    credentials.grant(
      {
        principal,
        authorization: chatAuthorization,
        model: selectionOf(route),
        purpose: MODEL_CREDENTIAL_PURPOSE,
      },
      route.credentialRef,
    )
  if (owner.canSend)
    credentials.grant(
      {
        principal,
        authorization: expertSendAuthorization,
        model,
        purpose: MODEL_CREDENTIAL_PURPOSE,
      },
      options.credentialRef,
    )
  if (browserEnabled)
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
    [
      { ...provider, models: [options.model] },
      ...(background && background !== options
        ? [{ ...background.provider, models: [background.model] }]
        : []),
      ...(alternate
        ? [{ ...alternate.provider, models: [alternate.model] }]
        : []),
      ...(chat && !chatOnly
        ? [{ ...chat.provider, models: [chat.model] }]
        : []),
    ],
    model,
  )
  const modelService = createCatalogModelService(modelCatalog)
  const presets = createPresetRegistry(hostEpoch)
  presets.publish(principal.profileId, {
    revision: 1,
    defaultRootAgentId: browserEnabled
      ? orchestratorDefinition.agentDefinitionId
      : owner.canSend
        ? EXPERT_TURN_AGENT
        : chat
          ? CHAT_TURN_AGENT
          : jobDefinition.agentDefinitionId,
    ...(alternate && {
      alternatives: [
        {
          presetId: 'native-chat-alternate',
          revision: '1',
          agent: chatDefinition,
          model: selectionOf(alternate),
        },
      ],
    }),
    agents: [
      ...(browserEnabled
        ? [
            orchestratorDefinition,
            owner.browserReadTool
              ? {
                  ...browserDefinition,
                  tools: [...browserDefinition.tools, owner.browserReadTool],
                }
              : browserDefinition,
          ]
        : []),
      ...(owner.canSend ? [expertDefinition] : []),
      ...(chat ? [chatDefinition] : []),
      ...(background ? [jobDefinition] : []),
    ].map((agent) => ({
      presetId: agent.agentDefinitionId,
      revision: '1',
      agent,
      model:
        agent === jobDefinition && background
          ? selectionOf(background)
          : agent === chatDefinition && chatModel
            ? chatModel
            : model,
    })),
  })
  const delegateAgent = { budget: browserBudget, timeoutMs: 30_000 }
  const browserGateway: NativeBrowserGatewayOptions = {
    scopes,
    ...(onGrant && { onGrant }),
  }
  const context = createContextService({
    estimateTokens: (request, signal) =>
      (
        textRoute(request.configuration.model)?.estimateTokens ?? estimateTokens
      )(request, signal),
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
    modelLimits: limitsOf(options),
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
    bindExpertTaskSetup,
    resolvePreset,
  ) => [
    createNativeLoopDriver({
      executor,
      persistence,
      observability,
      ...(stepHooks && { stepHooks }),
      ...(resolvePreset && { resolvePreset }),
      resolveTurnSetup(request, signal) {
        const isJob =
          request.configuration.agent.agentDefinitionId ===
          jobDefinition.agentDefinitionId
        if (
          isJob ||
          request.configuration.agent.agentDefinitionId === CHAT_TURN_AGENT
        ) {
          const { driver } = request.configuration
          const route =
            driver.kind === 'native-loop' &&
            (isJob ? background : chatRoute(driver.model))
          if (!route) throw new Error('普通对话的原模型不可用')
          return {
            ...setup,
            modelLimits: limitsOf(route),
            settings: {
              ...setup.settings,
              maxOutputTokens: Math.min(
                chatBudget.maxOutputTokens,
                route.model.maxOutputTokens,
              ),
            },
            assembly: {
              ...setup.assembly,
              limits: {
                ...setup.assembly.limits,
                maxInputBytes: route.provider.maxRequestBytes,
              },
            },
          }
        }
        if (request.configuration.agent.agentDefinitionId !== EXPERT_TURN_AGENT)
          return setup
        if (!bindExpertTaskSetup || !owner.canSend)
          throw new Error('未启用专家任务')
        return bindExpertTaskSetup(() => ({
          ...setup,
          requiredSingleTool: EXPERT_TASK_TOOL_NAME.send,
          settings: {
            ...setup.settings,
            maxOutputTokens: Math.min(
              options.model.maxOutputTokens,
              expertBudget.maxOutputTokens,
            ),
          },
        }))(request, signal)
      },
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
  // 普通文本与业务任务只共享 Driver 和模型目录，不共享执行范围、工具或路由。
  function role(id: string, child: boolean) {
    if (id === jobDefinition.agentDefinitionId) {
      if (!background || child) return
      return {
        agent: jobDefinition,
        model: selectionOf(background),
        scope: jobAuthorization,
        readOnly: true,
        revision: 'native-background-v1',
        budget: jobDefinition.budget,
      }
    }
    if (id === CHAT_TURN_AGENT) {
      if (!chatModel || child) return
      return {
        agent: chatDefinition,
        model: chatModel,
        scope: chatAuthorization,
        readOnly: true,
        revision: 'native-chat-v1',
        budget: chatBudget,
      }
    }
    if (id === EXPERT_TURN_AGENT) {
      if (!owner.canSend || child) return
      return {
        agent: expertDefinition,
        model,
        scope: expertSendAuthorization,
        readOnly: false,
        revision: 'native-expert-send-v1',
        budget: expertBudget,
      }
    }
    if (!browserEnabled) return
    return {
      agent: agentFor(child ? 'delegation' : 'root'),
      model,
      scope: authorization,
      readOnly: child,
      revision: 'native-browser-v1',
      budget: child ? browserBudget : rootBudget,
    }
  }

  return {
    presets,
    modelCatalog,
    delegateAgent,
    browserGateway,
    createDrivers,
    readDelegationPolicy,
    // 接纳固定的根或子角色。专家只使用本次批准的原版本，Browser 的 Tab 由 Gateway 提供。
    resolveAdmission(request: AdmissionRequest) {
      const { thread } = request.thread
      const child = thread.origin.type === 'delegation'
      const expert = request.expert
      if (
        expert &&
        (child ||
          request.browserTab ||
          !owner.canSend?.(
            { principal, authorization: expertSendAuthorization },
            expert,
          ))
      )
        return
      const selected = role(thread.agentDefinitionId, child)
      if (
        !selected ||
        Boolean(expert) !== (selected.agent === expertDefinition) ||
        (selected.agent === jobDefinition &&
          (!jobs?.canExecute(thread.threadId) ||
            request.browserTab ||
            request.chatSelection)) ||
        (selected.agent === chatDefinition && request.browserTab)
      )
        return
      const { agent } = selected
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
          revision: selected.revision,
          profileId: principal.profileId,
          agent: {
            agentDefinitionId: agent.agentDefinitionId,
            revision: agent.revision,
          },
          driver: { ...driver, model: selected.model },
        },
        authorization: {
          ...selected.scope,
          readOnly: selected.readOnly,
        },
        budget: {
          accountId:
            request.parent?.context.budget.accountId ??
            request.execution.turnId,
          limits: selected.budget,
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
      const selected = role(
        configuration.agent.agentDefinitionId,
        context.lineage.type === 'delegation',
      )
      if (!selected || configuration.driver.kind !== 'native-loop') return false
      const { agent, scope } = selected
      const activeModel = configuration.driver.model
      const route =
        agent === chatDefinition ? chatRoute(activeModel) : undefined
      if (
        agent === jobDefinition &&
        (!jobs?.canExecute(context.execution.threadId) ||
          context.lineage.type !== 'root' ||
          context.resources.references.length ||
          configuration.driver.experts ||
          context.budget.limits.maxToolCalls !== 0)
      )
        return false
      if (agent === expertDefinition) {
        const entries =
          configuration.driver.kind === 'native-loop'
            ? configuration.driver.experts?.entries
            : undefined
        if (
          context.lineage.type !== 'root' ||
          entries?.length !== 1 ||
          !entries[0] ||
          !owner.canSend?.(context, entries[0])
        )
          return false
      } else if (
        agent === chatDefinition &&
        (!route ||
          !resolveFixedPreset(presets, principal.profileId, configuration) ||
          configuration.driver.experts ||
          context.resources.references.length ||
          context.budget.limits.maxToolCalls !== 0)
      )
        return false
      return (
        owns(context) &&
        configuration.profileId === principal.profileId &&
        (agent === chatDefinition ||
          sameCatalogModel(activeModel, selected.model)) &&
        configuration.agent.agentDefinitionId === agent.agentDefinitionId &&
        (agent === chatDefinition ||
          (configuration.preset?.presetId === agent.agentDefinitionId &&
            configuration.preset.revision === '1')) &&
        context.authorization.scopeId === scope.scopeId &&
        context.authorization.policyRevision === scope.policyRevision &&
        context.authorization.readOnly === selected.readOnly &&
        context.resources.workspace === null &&
        modelCatalog.select(principal, activeModel)?.modelId ===
          activeModel.modelId
      )
    },
  }
}
