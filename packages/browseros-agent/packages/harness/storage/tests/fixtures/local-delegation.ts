import type {
  DriverEvent,
  DriverExecutionTarget,
} from '@browseros/harness-core-api/execution-driver'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { ToolInvocationIntent } from '@browseros/harness-core-api/ports/tool-executor'
import type { ModelCatalog } from '@browseros/harness-models/catalog/registry'
import type { PresetRegistry } from '@browseros/harness-preset/registry'
import {
  type CoreBootstrap,
  type CoreBootstrapOptions,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import {
  caller,
  nativeDriver,
  requireSuccess,
  scope,
} from './core-sqlite-harness'
import { loopFixture, modelFixture } from './native-loop'
import { toolPlugin } from './tool-plugin'

export type Composition = 'static' | 'cordis'
export const childTask = {
  targetAgentId: 'delegated-test-agent',
  task: '处理子任务',
  input: [{ type: 'text' as const, text: '原始业务输入' }],
  budget: {
    maxModelAttempts: 1,
    maxToolCalls: 1,
    maxSteps: 1,
    timeoutMs: 8_000,
  },
}
export const shutdown = () => ({
  signal: AbortSignal.timeout(5_000),
  deadlineAt: Date.now() + 5_000,
})

export async function openDelegationFixture(
  path: string,
  composition: Composition,
  host: string,
  options: {
    readonly tool: (
      boot: CoreBootstrap,
      intent: ToolInvocationIntent,
    ) => Promise<void>
    readonly prepareChild?: () => Promise<void>
    readonly allowDispatch?: CoreBootstrapOptions['core']['authorizeDispatch']
    readonly startup?: CoreBootstrapOptions['core']['checkStartup']
    readonly verifyPreviousHost?: NonNullable<
      CoreBootstrapOptions['storage']['verifyPreviousHost']
    >
    readonly nativeChild?: boolean
    readonly canReadTurn?: (threadId: string) => boolean
    readonly presetAssembly?: {
      readonly presets: PresetRegistry
      readonly modelCatalog: ModelCatalog
    }
  },
) {
  let boot: CoreBootstrap
  let storage: HarnessPersistence
  const model = modelFixture(
    options.presetAssembly
      ? {
          finalStep: ({ context }) =>
            context.lineage.type === 'delegation' ? 1 : 3,
        }
      : undefined,
  )
  const fixture = loopFixture(
    path,
    model,
    false,
    undefined,
    host,
    composition === 'static' ? 'static' : 'plugin',
    {
      inputSchema: { type: 'integer' },
      async execute(intent) {
        if (
          intent.arguments === 1 &&
          intent.origin.source === 'model' &&
          intent.origin.lineage.type === 'root'
        )
          await options.tool(boot, intent)
        return {
          value: 4,
          modelContent: [],
          artifactIds: [],
          delegation: null,
          effects: { coverage: 'complete', resources: [] },
        }
      },
    },
  )
  const base = fixture.options.core
  const originalScope = scope(host, 'read')
  const childScopeId = 'controlled-child-tool-policy'
  const tools = fixture.options.tools
  if (!tools) throw new Error('委派测试缺少真实 ToolExecutor')
  const childEntered = Promise.withResolvers<DriverExecutionTarget>()
  const childFinished = Promise.withResolvers<void>()
  const interrupts: DriverExecutionTarget[] = []
  const contexts: Parameters<
    ReturnType<typeof nativeDriver>['execute']
  >[0]['context'][] = []
  const config: CoreBootstrapOptions = {
    ...fixture.options,
    ...(options.presetAssembly
      ? { presets: options.presetAssembly.presets }
      : {}),
    core: {
      ...base,
      ...(options.presetAssembly
        ? { modelCatalog: options.presetAssembly.modelCatalog }
        : {}),
      callerAccess: {
        hostEpoch: host,
        resolve(who, request, query) {
          if (
            request.method === 'turn/read' &&
            options.canReadTurn?.(request.params.threadId) === false
          )
            return Promise.resolve({
              ok: false,
              error: {
                message: '测试拒绝读取此 Turn',
                data: { code: 'PERMISSION_DENIED', retryable: false },
              },
            })
          return base.callerAccess.resolve(who, request, query)
        },
      },
      checkStartup: options.startup ?? base.checkStartup,
      authorizeDispatch: options.allowDispatch ?? base.authorizeDispatch,
      async resolveBinding(request) {
        const bound = await base.resolveBinding(request)
        return bound.ok && request.agentDefinitionId === childTask.targetAgentId
          ? {
              ok: true,
              value: {
                ...bound.value,
                agentDefinitionId: childTask.targetAgentId,
              },
            }
          : bound
      },
      async resolveAdmissionPlan(request, signal) {
        const plan = await base.resolveAdmissionPlan(request, signal)
        if (!plan.ok || !request.parent) return plan
        await options.prepareChild?.()
        return {
          ok: true,
          value: {
            ...plan.value,
            configuration: {
              ...plan.value.configuration,
              agent: {
                agentDefinitionId: childTask.targetAgentId,
                revision: 'child-fixed-v1',
              },
            },
            budget: {
              ...plan.value.budget,
              accountId: request.parent.context.budget.accountId,
            },
            authorization: {
              ...plan.value.authorization,
              readOnly: false,
              scopeId: options.nativeChild
                ? childScopeId
                : plan.value.authorization.scopeId,
            },
          },
        }
      },
    },
    storage: {
      ...fixture.options.storage,
      resolveAccess(input, query) {
        // 测试授权器只给该固定子策略读写其测试 Profile。
        return fixture.options.storage.resolveAccess(
          input.authorization.scopeId === childScopeId
            ? {
                ...input,
                authorization: {
                  ...input.authorization,
                  scopeId: originalScope.authorization.scopeId,
                },
              }
            : input,
          query,
        )
      },
      ...(options.verifyPreviousHost
        ? { verifyPreviousHost: options.verifyPreviousHost }
        : {}),
    },
    tools: {
      ...tools,
      async readCurrent(request) {
        const { binding } = request
        const { origin, principal, resourceScopeId } = binding
        if (origin.source !== 'model' || origin.lineage.type !== 'delegation')
          return tools.readCurrent(request)
        const { lineage } = origin
        if (!options.nativeChild) return null
        const link = await storage.read(originalScope, async (view) => {
          const edge = await view.delegations?.find(
            lineage.parentThreadId,
            lineage.parentInvocationId,
          )
          const invocation = await view.toolInvocations.read(
            lineage.parentInvocationId,
          )
          return edge && invocation?.intent
            ? { edge, intent: invocation.intent }
            : null
        })
        if (!link) return null
        const parentScope = link.intent.context.resources.scopeId
        if (
          !fixture.scopes.resolve({
            hostEpoch: host,
            principal,
            resourceScopeId,
            execution: origin.turn,
          }) ||
          !fixture.scopes.resolve({
            hostEpoch: host,
            principal,
            resourceScopeId: parentScope,
            execution: link.edge.parent,
          })
        )
          return null
        const shared = {
          hostEpoch: host,
          principal,
          active: true,
          expiresAt: null,
          limits: {
            readOnly: true,
            effects: ['read'] as const,
            capabilities: [],
          },
          resourceGrants: [],
          approval: null,
        }
        return {
          invocationId: binding.invocationId,
          intentRevision: binding.intentRevision,
          policyRevision: request.intent.context.authorization.policyRevision,
          scopes: [
            {
              ...shared,
              scopeId: binding.scopeId,
              resourceScopeId,
              owner: { type: 'turn', turn: origin.turn, lineage },
              parentScopeId: originalScope.authorization.scopeId,
            },
            {
              ...shared,
              scopeId: originalScope.authorization.scopeId,
              resourceScopeId: parentScope,
              owner: {
                type: 'turn',
                turn: link.edge.parent,
                lineage: { type: 'root' },
              },
              parentScopeId: null,
            },
          ],
        }
      },
      createDrivers(
        executor,
        persistence,
        observability,
        stepHooks,
        bindExpertTasks,
        resolvePreset,
      ) {
        storage = persistence
        const [parent] = tools.createDrivers(
          executor,
          persistence,
          observability,
          stepHooks,
          bindExpertTasks,
          resolvePreset,
        )
        if (parent?.kind !== 'native-loop') throw new Error('缺少 Native Loop')
        return [
          nativeDriver({
            execute(request) {
              const { context } = request
              if (context.lineage.type === 'root')
                return parent.execute(request)
              contexts.push(context)
              const { hostEpoch, principal, execution } = context
              childEntered.resolve({ hostEpoch, principal, execution })
              if (options.nativeChild) return parent.execute(request)
              return {
                events: (async function* (): AsyncGenerator<DriverEvent> {
                  await childFinished.promise
                  yield {
                    type: 'settled',
                    result: {
                      status: context.signal.aborted
                        ? 'cancelled'
                        : 'completed',
                      error: null,
                      indeterminateInvocationIds: [],
                    },
                  }
                })(),
                finished: childFinished.promise,
              }
            },
            async interrupt(target) {
              if (
                !contexts.some(
                  (context) =>
                    context.execution.turnId === target.execution.turnId,
                )
              )
                return parent.interrupt(target)
              interrupts.push(target)
              return options.nativeChild
                ? parent.interrupt(target)
                : 'requested'
            },
          }),
        ]
      },
    },
  }
  boot = await (composition === 'static'
    ? createCoreBootstrap(config)
    : createPluginBootstrap(config, toolPlugin(fixture)))
  try {
    await boot.start()
  } catch (cause) {
    await boot.shutdown(shutdown())
    throw cause
  }
  const who = caller(host)
  async function startParent(
    budget = { maxModelAttempts: 8, maxToolCalls: 6, maxSteps: 6 },
  ) {
    const thread = requireSuccess(await boot.facade.createThread(who, {}))
    return requireSuccess(
      await boot.facade.startTurn(who, {
        threadId: thread.thread.threadId,
        clientRequestId: 'parent-start',
        input: [{ type: 'text', text: '父任务' }],
        budget,
      }),
    )
  }
  return {
    boot,
    who,
    startParent,
    model,
    childEntered,
    childFinished,
    contexts,
    interrupts,
  }
}
