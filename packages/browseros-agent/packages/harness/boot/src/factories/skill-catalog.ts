import { contextDigest } from '@browseros/harness-context/data'
import type { AdmissionPlanResolver } from '@browseros/harness-core/access/admission-resolver'
import type { NativeLoopDriverDependencies } from '@browseros/harness-core/drivers/native-loop-driver'
import type { ScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import { toolBoundaryRejection } from '@browseros/harness-core/tools/tool-executor'
import type { ToolDescriptor } from '@browseros/harness-core-api/ports/tool-executor'
import { renderSkillCatalog } from '@browseros/harness-skill/prompts/catalog'
import type { SkillCatalog } from '@browseros/harness-skill/registry'
import {
  createLoadSkillTool,
  LOAD_SKILL,
  SKILL_RESOURCE_NAMESPACE,
  skillResource,
} from '@browseros/harness-skill/tools/load-skill'

type SetupResolver = NativeLoopDriverDependencies['resolveTurnSetup']

/** 静态登记和 Cordis Fiber 借用同一工具实现及可信 Turn 接线。 */
export function bindSkillCatalog(
  catalog: SkillCatalog,
  scopes: Pick<ScopeRegistry, 'resolve'>,
  now: () => number,
) {
  const tool = createLoadSkillTool({
    catalog,
    reportRejection: toolBoundaryRejection,
    captureOwner(intent) {
      const { origin, context } = intent
      if (origin.source !== 'model' || context.hostEpoch !== catalog.hostEpoch)
        return
      const target = {
        hostEpoch: context.hostEpoch,
        principal: context.principal,
        execution: origin.turn,
        resourceScopeId: context.resources.scopeId,
      }
      const live = scopes.resolve(target)
      return live
        ? () => now() < intent.deadlineAt && scopes.resolve(target) === live
        : undefined
    },
  })
  return Object.freeze({
    hostEpoch: catalog.hostEpoch,
    tool,
    bindAdmission(resolve: AdmissionPlanResolver): AdmissionPlanResolver {
      return async (request, signal) => {
        const result = await resolve(request, signal)
        if (!result.ok) return result
        signal.throwIfAborted()
        const { configuration, resources, authorization } = result.value
        if (configuration.driver.kind !== 'native-loop') return result
        // 域资源只能由目录产生，避免旧版或预填引用从另一条装配路径进入。
        const { skills: _provided, ...driver } = configuration.driver
        const skills = catalog.capture({
          principal: request.principal,
          authorization,
        })
        const references = resources.references.filter(
          (ref) => ref.namespace !== SKILL_RESOURCE_NAMESPACE,
        )
        if (skills) references.push(...skills.entries.map(skillResource))
        return {
          ok: true,
          value: {
            ...result.value,
            configuration: {
              ...configuration,
              driver: { ...driver, ...(skills ? { skills } : {}) },
            },
            resources: { ...resources, references },
          },
        }
      }
    },
    /** 只在可读目录非空时公布本次固定的实际工具注册。 */
    bindTurnSetup(
      resolve: SetupResolver,
      descriptor: ToolDescriptor,
    ): SetupResolver {
      if (descriptor.reference.toolName !== LOAD_SKILL)
        throw new Error('技能工具登记不匹配')
      const definition = {
        name: LOAD_SKILL,
        description: descriptor.description,
        inputSchema: descriptor.inputSchema,
      }
      const contribution = {
        definition,
        source: {
          type: 'tool-definition' as const,
          toolName: LOAD_SKILL,
          revision: descriptor.reference.revision,
          digest: contextDigest(definition),
        },
      }
      return async (request, signal) => {
        const setup = await resolve(request, signal)
        signal.throwIfAborted()
        if (request.context.hostEpoch !== catalog.hostEpoch)
          throw new Error('技能目录与执行 Host 不一致')
        if (
          setup.toolReferences.some(
            (ref) =>
              ref.toolName === LOAD_SKILL &&
              ref.registrationId !== descriptor.reference.registrationId,
          )
        )
          throw new Error('技能工具不能替换原注册')
        const { skills } = request.configuration.driver
        const { principal, authorization } = request.context
        const enabled =
          setup.assembly.toolChoice === 'auto' ||
          setup.assembly.tools.length === 0
        const entries =
          skills && enabled
            ? catalog.describe({ principal, authorization }, skills)
            : []
        const tools = setup.assembly.tools.filter(
          (item) => item.definition.name !== LOAD_SKILL,
        )
        const toolReferences = setup.toolReferences.filter(
          (ref) => ref.toolName !== LOAD_SKILL,
        )
        const data = [...setup.assembly.data]
        if (skills && entries.length) {
          tools.push(contribution)
          toolReferences.push(descriptor.reference)
          data.push(renderSkillCatalog(entries, skills.catalogRevision))
        }
        return {
          ...setup,
          toolReferences,
          assembly: {
            ...setup.assembly,
            data,
            tools,
            toolChoice: enabled && tools.length ? 'auto' : 'none',
          },
        }
      }
    },
  })
}
