import { contextDigest } from '@browseros/harness-context/data'
import type { AdmissionPlanResolver } from '@browseros/harness-core/access/admission-resolver'
import type { NativeLoopDriverDependencies } from '@browseros/harness-core/drivers/native-loop-driver'
import type { ScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import {
  activeToolDispatch,
  type ToolExecutorDependencies,
  toolBoundaryRejection,
} from '@browseros/harness-core/tools/tool-executor'
import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { ExpertVersionReference } from '@browseros/harness-core-api/configuration'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import {
  EXPERT_RESOURCE_NAMESPACE,
  type ExpertAccess,
  type ExpertCatalog,
  expertResource,
} from '@browseros/harness-experts/registry/catalog'
import {
  createListExpertAgentsTool,
  LIST_EXPERT_AGENTS,
} from '@browseros/harness-experts/tools/list-expert-agents'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'

import { bindExpertTasks } from './expert-tasks'

type Setup = NativeLoopDriverDependencies['resolveTurnSetup']

/** 同一个只读工具注册供静态与 Cordis 装配借用。 */
export function bindExpertCatalog(
  catalog: ExpertCatalog,
  registry: ToolRegistry,
  scopes: Pick<ScopeRegistry, 'resolve'>,
  now: () => number,
  restoreSettings?: (persistence: HarnessPersistence) => Promise<void>,
) {
  const tool = createListExpertAgentsTool({
    catalog,
    reportRejection: toolBoundaryRejection,
    captureOwner(intent) {
      const proof = activeToolDispatch(intent)
      const { origin, context } = intent
      if (
        !proof ||
        origin.source !== 'model' ||
        context.hostEpoch !== catalog.hostEpoch
      )
        return
      const target = {
        hostEpoch: context.hostEpoch,
        principal: context.principal,
        execution: origin.turn,
        resourceScopeId: context.resources.scopeId,
      }
      const owner = scopes.resolve(target)
      return owner
        ? () =>
            !proof.signal.aborted &&
            now() < proof.expiresAt &&
            scopes.resolve(target) === owner &&
            activeToolDispatch(intent) === proof
        : undefined
    },
  })
  const ownerId = crypto.randomUUID()
  const registration = registry.register(
    {
      toolName: tool.toolName,
      revision: '1',
      scopeId: ownerId,
      ownerId,
      namespace: EXPERT_RESOURCE_NAMESPACE,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      effects: tool.effects,
      schemaVersion: 1,
      requiredCapabilities: [],
      timeoutMs: 5000,
      concurrencyKey: null,
      idempotency: 'none',
    },
    tool,
  )
  const { descriptor } = registration
  const matches = (reference: ToolRegistrationReference) =>
    reference.registrationId === descriptor.reference.registrationId &&
    reference.revision === descriptor.reference.revision &&
    reference.toolName === LIST_EXPERT_AGENTS
  const definition = {
    name: LIST_EXPERT_AGENTS,
    description: descriptor.description,
    inputSchema: descriptor.inputSchema,
  }
  const contribution = {
    definition,
    source: {
      type: 'tool-definition' as const,
      toolName: LIST_EXPERT_AGENTS,
      revision: descriptor.reference.revision,
      digest: contextDigest(definition),
    },
  }
  let stopped = false
  return Object.freeze({
    hostEpoch: catalog.hostEpoch,
    ...(restoreSettings && { restoreSettings }),
    registry,
    readDirectory: catalog.readDirectory,
    // 复用已发布的 Card 摘要，明细只取公开字段，绝不解析任务路由。
    readSkills(
      access: ExpertAccess,
      { expertId, expertRevision }: ExpertVersionReference,
    ) {
      const reference = { expertId, expertRevision }
      const directory = catalog.readDirectory(access)
      if (
        !directory.experts.some(
          (item) =>
            item.expertId === expertId &&
            item.expertRevision === expertRevision,
        )
      )
        return
      const [summary] = catalog.describe(access, [reference])
      if (!summary) return
      return {
        data: {
          ...reference,
          catalogRevision: directory.catalogRevision,
          skills: summary.skills.map(({ name, description, tags }) => ({
            name,
            description,
            tags: [...tags],
          })),
        },
        canDeliver: () =>
          !stopped &&
          catalog.canRead(access, reference) &&
          directory.canDeliver(),
      }
    },
    bindTasks: (options: Parameters<typeof bindExpertTasks>[3]) =>
      bindExpertTasks(catalog, registry, scopes, options),
    bindAdmission(resolve: AdmissionPlanResolver): AdmissionPlanResolver {
      return async (request, signal) => {
        const result = await resolve(request, signal)
        if (
          !result.ok ||
          result.value.configuration.driver.kind !== 'native-loop'
        )
          return result
        signal.throwIfAborted()
        const { configuration, resources, authorization } = result.value
        const { experts: _provided, ...driver } =
          result.value.configuration.driver
        let experts = catalog.capture({
          principal: request.principal,
          authorization,
        })
        // 单次文本任务只带入所选原版本。目录中其他可见专家不贡献资源。
        if (request.expert) {
          const { expertId, expertRevision } = request.expert
          const selected = experts?.entries.find(
            (item) =>
              item.expertId === expertId &&
              item.expertRevision === expertRevision,
          )
          if (
            !experts ||
            !selected ||
            !catalog.resolveTask(
              { principal: request.principal, authorization },
              selected,
            )
          )
            return {
              ok: false,
              error: {
                message: '原专家不支持本次执行',
                data: {
                  code: HARNESS_ERROR_CODES.STALE_RESOURCE,
                  retryable: false,
                },
              },
            }
          experts = { ...experts, entries: [selected] }
        }
        const references = resources.references.filter(
          ({ namespace }) => namespace !== EXPERT_RESOURCE_NAMESPACE,
        )
        if (experts) references.push(...experts.entries.map(expertResource))
        return {
          ok: true,
          value: {
            ...result.value,
            configuration: {
              ...configuration,
              driver: { ...driver, ...(experts ? { experts } : {}) },
            },
            resources: { ...resources, references },
          },
        }
      }
    },
    bindTurnSetup(resolve: Setup): Setup {
      return async (request, signal) => {
        const setup = await resolve(request, signal)
        signal.throwIfAborted()
        if (request.context.hostEpoch !== catalog.hostEpoch)
          throw new Error('专家目录与执行 Host 不一致')
        if (
          setup.toolReferences.some(
            ({ toolName }) => toolName === LIST_EXPERT_AGENTS,
          ) ||
          setup.assembly.tools.some(
            ({ definition }) => definition.name === LIST_EXPERT_AGENTS,
          )
        )
          throw new Error('专家工具与已有贡献重名')
        if (
          stopped ||
          (setup.assembly.tools.length > 0 &&
            setup.assembly.toolChoice === 'none') ||
          !request.configuration.driver.experts?.entries.some((reference) =>
            catalog.canRead(request.context, reference),
          )
        )
          return setup
        return {
          ...setup,
          toolReferences: [...setup.toolReferences, descriptor.reference],
          assembly: {
            ...setup.assembly,
            tools: [...setup.assembly.tools, contribution],
            toolChoice: 'auto',
          },
        }
      }
    },
    resolveScope: ((context, origin, reference) =>
      !stopped &&
      context.hostEpoch === catalog.hostEpoch &&
      origin.source === 'model' &&
      context.resources.references.some(
        ({ namespace }) => namespace === EXPERT_RESOURCE_NAMESPACE,
      ) &&
      matches(reference)
        ? descriptor.scopeId
        : undefined) satisfies ToolExecutorDependencies['resolveScope'],
    resolveAction: ((registered, args, context) =>
      !stopped && matches(registered.reference)
        ? tool.resolveAction(args, context)
        : undefined) satisfies ToolExecutorDependencies['resolveAction'],
    stop() {
      stopped = true
      registration.dispose()
      catalog.stop()
    },
    drain: catalog.drain,
  })
}
