import { isDeepStrictEqual } from 'node:util'
import { contextDigest } from '@browseros/harness-context/data'
import {
  type AdmissionPlanRequest,
  intersectBudgetLimits,
} from '@browseros/harness-core/access/admission-resolver'
import type {
  NativeLoopDriverDependencies,
  NativeLoopTurnSetup,
} from '@browseros/harness-core/drivers/native-loop-driver'
import type {
  ThreadBinding,
  ThreadBindingRequest,
  ThreadBindingResolver,
} from '@browseros/harness-core/runtime/thread-service'
import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { ContextInstruction } from '@browseros/harness-core-api/ports/context'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import { SELECTED_CHAT_CONFIGURATION } from '@browseros/harness-core-api/preset-data'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { PresetRegistry } from '@browseros/harness-preset/registry'
import {
  allowedPresetTools,
  resolveFixedPreset,
} from '@browseros/harness-preset/resolver'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { UnboundPlan } from './model-catalog'
import { selectChatPreset } from './preset-directory'

function denied(): RuntimeResult<never> {
  return {
    ok: false,
    error: {
      message: '当前 Profile 未授权此 Agent 或 Preset 版本',
      data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
    },
  }
}

/** 静态和 Cordis 借用同一 Profile 目录、Driver 描述与实际工具注册。 */
export function bindPresetRegistry(
  registry: PresetRegistry,
  describeTool: ToolRegistry['describe'],
  acpDriver?: {
    readonly kind: 'acp'
    readonly capabilities: ThreadBinding['driver']['capabilities']
  },
  fixedToolTask?: {
    readonly agentDefinitionIds: readonly string[]
    readonly resolveBinding: ThreadBindingResolver
  },
) {
  function select(request: ThreadBindingRequest) {
    if (request.hostEpoch !== registry.hostEpoch) return
    const { profileId } = request.principal
    const entry = registry.select(profileId, request.agentDefinitionId)
    if (entry?.definition.agent.creation !== request.source) return
    if (
      request.source === 'delegation' &&
      !resolveFixedPreset(
        registry,
        profileId,
        request.parentConfiguration,
      )?.definition.agent.delegationTargets.includes(
        entry.definition.agent.agentDefinitionId,
      )
    )
      return
    return entry
  }

  return Object.freeze({
    bindThread(
      drivers: readonly ThreadBinding['driver'][],
    ): ThreadBindingResolver {
      return async (request) => {
        // 固定 ToolTask 仅由原 Host 解析显式根线程，不能作为委派目标。
        if (
          fixedToolTask &&
          request.agentDefinitionId &&
          fixedToolTask.agentDefinitionIds.includes(request.agentDefinitionId)
        ) {
          if (
            request.source !== 'root' ||
            request.hostEpoch !== registry.hostEpoch ||
            !drivers.some(({ kind }) => kind === 'tool-task')
          )
            return denied()
          const result = await fixedToolTask.resolveBinding(request)
          if (!result.ok) return result
          return result.value.agentDefinitionId === request.agentDefinitionId &&
            result.value.driver.kind === 'tool-task'
            ? result
            : denied()
        }
        const entry = select(request)
        if (
          !entry ||
          fixedToolTask?.agentDefinitionIds.includes(
            entry.definition.agent.agentDefinitionId,
          )
        )
          return denied()
        const driver = drivers.find(
          ({ kind }) => kind === entry.definition.agent.driver,
        )
        if (!driver)
          return {
            ok: false,
            error: {
              message: '当前 Host 未装配所选 Driver',
              data: {
                code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
                retryable: false,
              },
            },
          }
        return {
          ok: true,
          value: {
            agentDefinitionId: entry.definition.agent.agentDefinitionId,
            driver: { kind: driver.kind, capabilities: driver.capabilities },
          },
        }
      }
    },
    bindPlan(request: AdmissionPlanRequest, plan: UnboundPlan) {
      const { profileId } = request.principal
      const { thread } = request.thread
      if (
        fixedToolTask?.agentDefinitionIds.includes(thread.agentDefinitionId)
      ) {
        const { configuration } = plan
        // Core 已核对内部 ToolTask 接纳入口，这里保留对应固定 Agent 的计划与预算。
        if (
          request.hostEpoch !== registry.hostEpoch ||
          thread.profileId !== profileId ||
          thread.origin.type !== 'root' ||
          thread.driver !== 'tool-task' ||
          request.parent ||
          plan.parent !== null ||
          configuration.profileId !== profileId ||
          configuration.agent.agentDefinitionId !== thread.agentDefinitionId ||
          configuration.driver.kind !== 'tool-task' ||
          configuration.preset
        )
          return denied()
        return { ok: true as const, value: { plan } }
      }
      const entry = request.chatSelection
        ? selectChatPreset(registry, profileId, request.chatSelection)
        : registry.select(profileId, thread.agentDefinitionId)
      if (
        request.hostEpoch !== registry.hostEpoch ||
        thread.profileId !== profileId ||
        !entry ||
        entry.definition.agent.creation !== thread.origin.type ||
        (thread.origin.type === 'delegation' && !request.parent) ||
        thread.driver !== entry.definition.agent.driver
      )
        return denied()

      const { agent, presetId, revision, budget, model, acp } = entry.definition
      const driver =
        acp && acpDriver
          ? { kind: acpDriver.kind, capabilities: acpDriver.capabilities, acp }
          : plan.configuration.driver
      if (
        agent.driver !== driver.kind ||
        (agent.driver === 'acp' && (!acpDriver || !acp))
      )
        return denied()
      const fixed: UnboundPlan = {
        ...plan,
        configuration: {
          ...plan.configuration,
          ...(request.chatSelection && {
            revision: SELECTED_CHAT_CONFIGURATION,
          }),
          driver,
          agent: {
            agentDefinitionId: agent.agentDefinitionId,
            revision: agent.revision,
          },
          preset: { presetId, revision },
        },
        budget: {
          ...plan.budget,
          limits: intersectBudgetLimits(
            plan.budget.limits,
            agent.budget,
            budget ?? {},
          ),
        },
      }
      return {
        ok: true as const,
        value: { plan: fixed, ...(model ? { model } : {}) },
      }
    },
    resolvePreset: (({ context, configuration }) => {
      if (context.hostEpoch !== registry.hostEpoch) return
      const entry = resolveFixedPreset(
        registry,
        context.principal.profileId,
        configuration,
      )
      if (!entry || entry.definition.agent.creation !== context.lineage.type)
        return
      const allowed = allowedPresetTools(entry.definition)
      // 同一段落的换行进入摘要和模型请求，适配器拼接时保留边界。
      const text = entry.definition.agent.instructions.join('\n')
      const content = [{ type: 'text', text }] as const
      const instruction: ContextInstruction = {
        source: {
          type: 'agent-definition',
          definition: configuration.agent,
          sectionId: 'instructions',
          digest: contextDigest(content),
        },
        content,
      }
      return {
        lifetime: entry.lifetime,
        restrict(setup: NativeLoopTurnSetup) {
          const { assembly } = setup
          const references = new Map(
            setup.toolReferences.map((reference) => [
              reference.toolName,
              reference,
            ]),
          )
          if (references.size !== setup.toolReferences.length)
            throw new Error('Native Loop 工具引用重复')
          const toolReferences: ToolRegistrationReference[] = []
          const tools = assembly.tools.filter(({ definition, source }) => {
            const { name, description, inputSchema } = definition
            const reference = references.get(name)
            if (
              assembly.toolChoice !== 'auto' ||
              !reference ||
              !allowed.has(name)
            )
              return false
            const registered = describeTool(reference)
            if (
              !registered ||
              source.revision !== reference.revision ||
              registered.description !== description ||
              !isDeepStrictEqual(registered.inputSchema, inputSchema)
            )
              return false
            toolReferences.push(reference)
            return true
          })
          return {
            ...setup,
            toolReferences,
            assembly: {
              ...assembly,
              instructions: [
                ...assembly.instructions.filter(
                  ({ source }) => source.type !== 'agent-definition',
                ),
                instruction,
              ],
              tools,
              toolChoice: tools.length ? 'auto' : 'none',
            },
          }
        },
      }
    }) satisfies NonNullable<NativeLoopDriverDependencies['resolvePreset']>,
  })
}
