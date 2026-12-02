import { isDeepStrictEqual } from 'node:util'
import { contextDigest } from '@browseros/harness-context/data'
import type { NativeLoopDriverDependencies } from '@browseros/harness-core/drivers/native-loop-driver'
import {
  createDelegateAgentTool,
  DELEGATE_AGENT,
  type DelegateAgentOptions,
} from '@browseros/harness-core/tools/delegate-agent'
import type { ToolExecutorDependencies } from '@browseros/harness-core/tools/tool-executor'
import type {
  ToolImplementation,
  ToolRegistration,
  ToolRegistrationDefinition,
  ToolRegistry,
} from '@browseros/harness-core/tools/tool-registry'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import type { PresetRegistry } from '@browseros/harness-preset/registry'
import { resolveFixedPreset } from '@browseros/harness-preset/resolver'

export type RegisterDelegateAgent = (
  definition: ToolRegistrationDefinition,
  implementation: ToolImplementation,
) => ToolRegistration

type DelegateResources = {
  readonly select: (
    context: Parameters<ToolExecutorDependencies['resolveAction']>[2],
  ) => ReturnType<ToolExecutorDependencies['resolveAction']>
  readonly track: (
    execute: ToolImplementation['execute'],
  ) => ToolImplementation['execute']
}

export function isDelegateRegistry(
  registry: Partial<ToolRegistry> | undefined,
): registry is ToolRegistry {
  return (
    typeof registry?.register === 'function' &&
    typeof registry.find === 'function' &&
    typeof registry.resolve === 'function' &&
    typeof registry.describe === 'function'
  )
}

/** 先登记工具，Core 构造完成后以窄命令绑定实际执行 owner。 */
export function bindDelegateAgent(
  presets: PresetRegistry,
  options: DelegateAgentOptions,
  register: RegisterDelegateAgent,
) {
  let owner:
    | ReturnType<Parameters<typeof createDelegateAgentTool>[1]>
    | undefined
  let browser: DelegateResources | undefined
  let execute: ToolImplementation['execute']
  const { definition, implementation } = createDelegateAgentTool(
    options,
    () => {
      if (!owner) throw new Error('委派工具尚未绑定 Core')
      return owner
    },
  )
  const scopeId = `${presets.hostEpoch}:delegate-agent`
  execute = implementation.execute
  const registration = register(
    { ...definition, scopeId, ownerId: 'delegate-agent' },
    { ...implementation, execute: (intent, signal) => execute(intent, signal) },
  )
  const { reference } = registration.descriptor
  const modelDefinition = {
    name: DELEGATE_AGENT,
    description: definition.description,
    inputSchema: definition.inputSchema,
  }
  const contribution = {
    definition: modelDefinition,
    source: {
      type: 'tool-definition' as const,
      toolName: reference.toolName,
      revision: reference.revision,
      digest: contextDigest(modelDefinition),
    },
  }
  const matches = (candidate: ToolRegistrationReference) =>
    isDeepStrictEqual(candidate, reference)
  return {
    reference,
    matches,
    attachBrowser(resources: DelegateResources) {
      if (browser) throw new Error('委派工具不能重新绑定 Browser')
      browser = resources
      execute = resources.track(implementation.execute)
    },
    attach(commands: NonNullable<typeof owner>) {
      if (owner) throw new Error('委派工具不能重新绑定 Core')
      owner = commands
    },
    resolvePreset(
      resolve: NativeLoopDriverDependencies['resolvePreset'],
    ): NativeLoopDriverDependencies['resolvePreset'] {
      return (request) => {
        const fixed = resolve?.(request)
        const { context, configuration } = request
        if (
          !fixed ||
          context.lineage.type !== 'root' ||
          context.authorization.readOnly ||
          (browser && !browser.select(context))
        )
          return fixed
        const { profileId } = context.principal
        const parent = resolveFixedPreset(presets, profileId, configuration)
        if (
          !parent?.definition.agent.delegationTargets.includes('browser') ||
          presets.select(profileId, 'browser')?.definition.agent.creation !==
            'delegation'
        )
          return fixed
        return {
          lifetime: fixed.lifetime,
          restrict(setup) {
            if (
              setup.assembly.toolChoice === 'none' &&
              setup.assembly.tools.length
            )
              return fixed.restrict(setup)
            if (
              setup.toolReferences.some(
                ({ toolName }) => toolName === DELEGATE_AGENT,
              ) ||
              setup.assembly.tools.some(
                ({ definition }) => definition.name === DELEGATE_AGENT,
              )
            )
              throw new Error('委派工具与已有贡献重名')
            // 贡献与精确注册成对进入 Preset 的最后一次筛选。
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
      origin.lineage.type === 'root' &&
      context.hostEpoch === presets.hostEpoch &&
      matches(candidate)
        ? scopeId
        : undefined) satisfies ToolExecutorDependencies['resolveScope'],
    // Browser 模式下，已识别的委派必须携带原 Tab 引用。
    resolveAction: ((descriptor, _args, context) =>
      matches(descriptor.reference)
        ? browser
          ? browser.select(context)
          : { effects: definition.effects, resources: [] }
        : undefined) satisfies ToolExecutorDependencies['resolveAction'],
    dispose: registration.dispose,
  }
}
