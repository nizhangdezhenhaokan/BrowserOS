import { isDeepStrictEqual } from 'node:util'
import { contextDigest } from '@browseros/harness-context/data'
import type { AdmissionPlanResolver } from '@browseros/harness-core/access/admission-resolver'
import type { NativeLoopDriverDependencies } from '@browseros/harness-core/drivers/native-loop-driver'
import {
  EXPERT_TURN_AGENT,
  expertTextDigest,
} from '@browseros/harness-core/runtime/expert-turn'
import type { ScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import {
  activeToolDispatch,
  type ToolExecutorDependencies,
  toolBoundaryRejection,
} from '@browseros/harness-core/tools/tool-executor'
import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import {
  type ExpertTaskAction,
  isTerminalExpertTask,
  type RemoteTaskBinding,
  type RemoteTaskRepository,
} from '@browseros/harness-core-api/ports/expert-task'
import type {
  HarnessPersistence,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolInvocationIntent,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  type ExpertTaskClientOptions,
  exchangeExpertTask,
} from '@browseros/harness-experts/a2a-client/task'
import {
  EXPERT_RESOURCE_NAMESPACE,
  type ExpertAccess,
  type ExpertCatalog,
  expertReference,
} from '@browseros/harness-experts/registry/catalog'
import {
  EXPERT_TASK_NAMESPACE,
  EXPERT_TASK_OUTPUT_SCHEMA,
  EXPERT_TASK_TOOLS,
  taskArguments,
} from '@browseros/harness-experts/tools/expert-tasks'
import type { ExpertTurnSelection } from '@browseros/harness-protocol/app/expert-turn'
import { createExpertTaskReader, readerRevision } from './expert-task-reader'

export type BindExpertTaskSetup = (
  base: NativeLoopDriverDependencies['resolveTurnSetup'],
) => NativeLoopDriverDependencies['resolveTurnSetup']

function persistenceScope<A extends 'read' | 'write'>(
  { hostEpoch, principal, authorization }: ToolInvocationIntent['context'],
  access: A,
) {
  const { scopeId, policyRevision } = authorization
  return {
    hostEpoch,
    principal,
    authorization: { scopeId, policyRevision },
    access,
  }
}

async function commitTask(
  persistence: HarnessPersistence,
  scope: Extract<PersistenceScope, { access: 'write' }>,
  expected: RemoteTaskBinding,
  work: (repository: RemoteTaskRepository) => Promise<boolean>,
  signal: AbortSignal,
) {
  const result = await persistence.write(
    scope,
    async ({ writeExpertTasks }) => {
      const changed = !!writeExpertTasks && (await work(writeExpertTasks))
      return { action: changed ? 'commit' : 'rollback', value: changed }
    },
    { signal },
  )
  if (result.status === 'committed') return result.value
  if (result.status !== 'indeterminate') return false
  // 使用同一条绑定和写入版本，只读核对原提交，绝不重做写入或网络操作。
  return persistence.read(
    { ...scope, access: 'read' },
    async ({ expertTasks }) =>
      isDeepStrictEqual(
        await expertTasks?.find(expected.threadId, expected.taskId),
        expected,
      ),
    { signal: AbortSignal.timeout(3000) },
  )
}

function taskOutput(
  action: ExpertTaskAction,
  taskId: string,
  { text, observation }: Awaited<ReturnType<typeof exchangeExpertTask>>,
  limits: ToolInvocationIntent['limits'],
): ToolOutput {
  const value = {
    source: 'external-agent-data',
    text: text,
    ...(observation.type === 'task'
      ? {
          kind: 'task',
          taskId: taskId,
          state: observation.state,
        }
      : { kind: 'message' }),
  }
  const output: ToolOutput = {
    value,
    modelContent: [{ type: 'text', text: JSON.stringify(value) }],
    artifactIds: [],
    delegation: null,
    effects: {
      coverage: action === 'read' ? 'complete' : 'unknown',
      resources: [],
    },
  }
  if (
    Buffer.byteLength(JSON.stringify(output)) > limits.maxResultBytes ||
    Buffer.byteLength(JSON.stringify(output.modelContent)) >
      limits.maxModelContentBytes
  )
    throw new Error('远端任务结果超出本轮限额')
  return output
}

export function bindExpertTasks(
  catalog: ExpertCatalog,
  registry: ToolRegistry,
  scopes: Pick<ScopeRegistry, 'resolve'>,
  {
    persistence,
    client,
    now,
    singleSendOnly = false,
    signedRead = false,
    signedCancel,
  }: {
    readonly singleSendOnly?: boolean
    readonly signedRead?: boolean
    readonly signedCancel?: ExpertAccess['authorization'] | undefined
    readonly persistence: HarnessPersistence
    readonly client: ExpertTaskClientOptions
    readonly now: () => number
  },
) {
  const lifetime = new AbortController()
  const pending = new Set<Promise<ToolOutput>>()
  const managing = new Set<string>()
  const links = new Set<(binding: RemoteTaskBinding) => void>()
  const ownerId = crypto.randomUUID()
  function canManage(
    access: ExpertAccess,
    binding: RemoteTaskBinding,
    action: 'read' | 'cancel',
  ) {
    return (
      (action === 'read' ? signedRead : !!signedCancel) &&
      !lifetime.signal.aborted &&
      access.principal.profileId === binding.profileId &&
      access.principal.subjectId === binding.subjectId &&
      binding.observation?.type === 'task' &&
      binding.revision === readerRevision(binding) &&
      isDeepStrictEqual(
        catalog.resolveTask(access, binding.route),
        binding.route,
      ) &&
      client.isAllowed(access, binding.route, action) === true
    )
  }
  const reader =
    singleSendOnly && (signedRead || signedCancel)
      ? createExpertTaskReader(persistence, canManage, signedCancel)
      : undefined
  const actions: ExpertTaskAction[] = ['send']
  if (!singleSendOnly || signedRead) actions.push('read')
  if (!singleSendOnly || signedCancel) actions.push('cancel')

  function canSend(
    access: Parameters<ExpertCatalog['resolveTask']>[0],
    reference: ExpertTurnSelection,
  ) {
    const route = catalog.resolveTask(access, reference)
    return (
      !lifetime.signal.aborted &&
      !!route &&
      client.isAllowed(access, route, 'send') === true
    )
  }

  function resolveAction(
    action: ExpertTaskAction,
    args: ToolInvocationIntent['arguments'],
    context: ToolInvocationIntent['context'],
  ) {
    const target = taskArguments(action, args)
    if (
      !target ||
      lifetime.signal.aborted ||
      context.hostEpoch !== catalog.hostEpoch
    )
      return
    if (reader && target.action !== 'send') {
      const task = context.resources.references.find(
        (ref) =>
          ref.namespace === EXPERT_TASK_NAMESPACE &&
          ref.resourceId === target.taskId,
      )
      return task && context.authorization.readOnly === (action === 'read')
        ? { effects: EXPERT_TASK_TOOLS[action].effects, resources: [task] }
        : undefined
    }
    // 登记和执行边界都比较原文，模型提议不得替换内容或目标。
    if (
      singleSendOnly &&
      (target.action !== 'send' ||
        context.authorization.readOnly ||
        !context.resources.references.some(
          (ref) =>
            ref.namespace === EXPERT_TASK_NAMESPACE &&
            ref.resourceId === expertTextDigest(target.text),
        ))
    )
      return
    const resource = context.resources.references.find(
      ({ namespace, resourceId }) => {
        if (target.action !== 'send') return namespace === EXPERT_TASK_NAMESPACE
        if (namespace !== EXPERT_RESOURCE_NAMESPACE) return false
        const reference = expertReference(resourceId)
        if (!reference || reference.expertId !== target.expertId) return false
        return canSend(context, reference)
      },
    )
    return resource
      ? { effects: EXPERT_TASK_TOOLS[action].effects, resources: [resource] }
      : undefined
  }

  function captureIntent(
    action: ExpertTaskAction,
    intent: ToolInvocationIntent,
    signal: AbortSignal,
  ) {
    const proof = activeToolDispatch(intent)
    const { origin, context } = intent
    const args = taskArguments(action, intent.arguments)
    const reference = intent.resources[0]
    const manager = context.resources.references.find(
      ({ namespace }) => namespace === EXPERT_TASK_NAMESPACE,
    )
    if (
      !proof ||
      !args ||
      !reference ||
      !manager ||
      origin.source !== (reader && action !== 'send' ? 'tool-task' : 'model') ||
      intent.resources.length !== 1 ||
      !isDeepStrictEqual(
        resolveAction(action, intent.arguments, context)?.resources,
        intent.resources,
      )
    )
      throw new Error('远端任务调用绑定无效')

    const ownerTarget = {
      hostEpoch: context.hostEpoch,
      principal: context.principal,
      execution: origin.turn,
      resourceScopeId: context.resources.scopeId,
    }
    const owner = scopes.resolve(ownerTarget)
    const current = () =>
      !!owner &&
      !signal.aborted &&
      now() < proof.expiresAt &&
      activeToolDispatch(intent) === proof &&
      scopes.resolve(ownerTarget) === owner
    if (!current()) throw new Error('远端任务所有权已失效')
    return {
      args,
      context,
      origin,
      manager,
      reference,
      proof,
      current,
      scope: persistenceScope(context, 'write'),
    }
  }

  async function prepareSend(
    captured: ReturnType<typeof captureIntent>,
    text: string,
    signal: AbortSignal,
  ) {
    const { context, origin, manager, reference, proof, scope } = captured
    const expert = expertReference(reference.resourceId)
    const route = expert && catalog.resolveTask(context, expert)
    if (!route) throw new Error('远端任务版本不可用')
    const binding: RemoteTaskBinding = {
      taskId: crypto.randomUUID(),
      ...context.principal,
      threadId: origin.turn.threadId,
      agentInstanceId: origin.turn.agentInstanceId,
      turnId: origin.turn.turnId,
      managerResourceId: manager.resourceId,
      itemId: origin.itemId,
      invocationId: proof.snapshot.invocationId,
      claimRevision: proof.snapshot.revision,
      messageId: crypto.randomUUID(),
      route,
      revision: crypto.randomUUID(),
      observation: null,
    }
    if (
      !(await commitTask(
        persistence,
        scope,
        binding,
        (repository) => repository.reserve(binding),
        signal,
      ))
    )
      throw new Error('远端任务提交占用未确认')
    return {
      binding,
      request: { action: 'send' as const, messageId: binding.messageId, text },
    }
  }

  async function prepareManagement(
    captured: ReturnType<typeof captureIntent>,
    action: 'read' | 'cancel',
    taskId: string,
    signal: AbortSignal,
  ) {
    const { origin, context, manager } = captured
    if (reader) {
      const binding = await reader.resolve(
        context,
        origin.turn.threadId,
        taskId,
        action,
        signal,
      )
      if (binding?.observation?.type !== 'task')
        throw new Error('原任务管理授权已失效')
      return { binding, request: { action, task: binding.observation } }
    }
    const binding = await persistence.read(
      persistenceScope(context, 'read'),
      async ({ expertTasks }) =>
        expertTasks?.find(origin.turn.threadId, taskId),
      { signal },
    )
    const task = binding?.observation
    if (
      !binding ||
      binding.managerResourceId !== manager.resourceId ||
      task?.type !== 'task' ||
      (action === 'cancel' && isTerminalExpertTask(task.state))
    )
      throw new Error('远端任务句柄不可用')
    return { binding, request: { action, task } }
  }

  async function revalidateDispatch(
    captured: ReturnType<typeof captureIntent>,
    binding: RemoteTaskBinding,
    signal: AbortSignal,
  ) {
    const { args, context, origin, proof } = captured
    // 网络授权、取凭据可能跨越撤权或换版。进入 fetch 前重读私有绑定和派发许可。
    if (reader && args.action !== 'send') {
      const current = await reader.resolve(
        context,
        origin.turn.threadId,
        binding.taskId,
        args.action,
        signal,
      )
      if (!isDeepStrictEqual(binding, current)) return false
    }
    return proof.revalidate()
  }

  async function finishExchange(
    { args: { action }, context, scope }: ReturnType<typeof captureIntent>,
    binding: RemoteTaskBinding,
    result: Awaited<ReturnType<typeof exchangeExpertTask>>,
    limits: ToolInvocationIntent['limits'],
  ) {
    // 签名管理操作只写各自的工具结算，不能覆盖首次发送证据。
    if (reader && action !== 'send') {
      if (
        !result.canDeliver() ||
        result.observation.type !== 'task' ||
        !canManage(context, binding, action)
      )
        throw new Error('远端管理结果授权已失效')
      return taskOutput(action, binding.taskId, result, limits)
    }
    const observed = { ...binding, observation: result.observation }
    const revision = reader ? readerRevision(observed) : crypto.randomUUID()
    const updated = { ...observed, revision }
    // 已收到的 Task 标识需要留下，即使并行发生本地 interrupt。
    if (
      !(await commitTask(
        persistence,
        scope,
        updated,
        (repository) =>
          repository.observe(binding, result.observation, revision),
        AbortSignal.timeout(3000),
      ))
    )
      throw new Error('远端任务回执提交未确认')

    if (!result.canDeliver()) throw new Error('远端任务结果授权已失效')
    return taskOutput(action, binding.taskId, result, limits)
  }

  async function execute(
    action: ExpertTaskAction,
    intent: ToolInvocationIntent,
    originalSignal: AbortSignal,
  ): Promise<ToolOutput> {
    const signal = AbortSignal.any([originalSignal, lifetime.signal])
    let dispatched = false
    let managementKey: string | undefined
    try {
      const captured = captureIntent(action, intent, signal)
      const { args, context, proof, current } = captured
      if (args.action !== 'send') {
        const key = JSON.stringify([
          context.principal.profileId,
          context.principal.subjectId,
          captured.origin.turn.threadId,
          args.taskId,
        ])
        if (managing.has(key)) throw new Error('远端任务已在查询或取消')
        managing.add(key)
        managementKey = key
      }
      const { binding, request } =
        args.action === 'send'
          ? await prepareSend(captured, args.text, signal)
          : await prepareManagement(captured, args.action, args.taskId, signal)
      const { route } = binding
      const result = await exchangeExpertTask(client, {
        access: context,
        route,
        request,
        signal,
        revalidate: () => revalidateDispatch(captured, binding, signal),
        isCurrent: () =>
          current() &&
          (args.action !== 'send' ||
            catalog.resolveTask(context, route) === route),
        onDispatched() {
          dispatched = true
          proof.markEntered()
        },
      })
      return await finishExchange(captured, binding, result, intent.limits)
    } catch {
      if (dispatched) {
        if (action === 'read' && !signal.aborted)
          throw toolBoundaryRejection(intent, {
            status: 'failed',
            dispatch: 'dispatched',
            output: null,
            error: {
              code: 'expert-task-read-failed',
              message: '远端任务查询失败',
            },
          })
        throw new Error('远端任务派发后未能确认结果')
      }
      throw toolBoundaryRejection(
        intent,
        signal.aborted
          ? {
              status: 'cancelled',
              dispatch: 'not-dispatched',
              output: null,
              error: null,
            }
          : {
              status: 'failed',
              dispatch: 'not-dispatched',
              output: null,
              error: {
                code: 'expert-task-unavailable',
                message: '远端任务调用不可用',
              },
            },
      )
    } finally {
      if (managementKey) managing.delete(managementKey)
    }
  }

  const entries = actions.map((action) => {
    const spec = EXPERT_TASK_TOOLS[action]
    const inputSchema = {
      type: 'object',
      additionalProperties: false,
      properties: spec.properties,
      required: spec.required,
    }
    const registration = registry.register(
      {
        toolName: spec.name,
        description: spec.description,
        inputSchema,
        outputSchema: EXPERT_TASK_OUTPUT_SCHEMA,
        scopeId: ownerId,
        ownerId,
        revision: '1',
        namespace: EXPERT_TASK_NAMESPACE,
        schemaVersion: 1,
        effects: spec.effects,
        requiredCapabilities: [],
        timeoutMs: singleSendOnly && action !== 'read' ? 90_000 : 10_000,
        concurrencyKey: null,
        idempotency: 'none',
      },
      {
        reportsDispatch: true,
        execute(intent, signal) {
          const run = execute(action, intent, signal)
          pending.add(run)
          return run.finally(() => pending.delete(run))
        },
      },
    )
    const definition = {
      name: spec.name,
      description: spec.description,
      inputSchema,
    }
    return {
      registration,
      action,
      name: spec.name,
      contribution: {
        definition,
        source: {
          type: 'tool-definition' as const,
          toolName: spec.name,
          revision: '1',
          digest: contextDigest(definition),
        },
      },
    }
  })
  const matches = (
    reference: ToolInvocationIntent['descriptor']['reference'],
  ) =>
    entries.find(({ registration }) =>
      isDeepStrictEqual(registration.descriptor.reference, reference),
    )

  const readTool = entries.find((entry) => entry.action === 'read')
    ?.registration.descriptor.reference
  const cancelTool = entries.find((entry) => entry.action === 'cancel')
    ?.registration.descriptor.reference
  return {
    singleSendOnly,
    canSend,
    /** 在原执行和管理线程首次建立持久关联时补查。标识不越过 Boot。 */
    watchBinding(
      profileId: string,
      target: { threadId: string; turnId: string },
      wake: () => void,
    ) {
      const release = catalog.watchPublication(profileId, wake)
      const notify = (binding: RemoteTaskBinding) => {
        if (
          binding.profileId === profileId &&
          binding.threadId === target.threadId &&
          binding.turnId === target.turnId
        )
          wake()
      }
      links.add(notify)
      return () => {
        links.delete(notify)
        release()
      }
    },
    reader: reader && {
      canManage,
      admit: reader.admit,
      agent: reader.agent,
      readTool,
      cancelTool,
      signedCancel,
      async link(
        scope: Extract<PersistenceScope, { access: 'write' }>,
        binding: RemoteTaskBinding,
        readerThreadId: string,
        signal: AbortSignal,
        action: 'read' | 'cancel',
      ) {
        const linked = { ...binding, readerThreadId }
        const revision = readerRevision(linked)
        const updated = { ...linked, revision }
        if (
          canManage(scope, binding, action) &&
          (await commitTask(
            persistence,
            scope,
            updated,
            (repository) =>
              repository.linkReader(
                binding,
                readerThreadId,
                revision,
                reader.agent,
              ),
            signal,
          ))
        ) {
          for (const notify of [...links]) notify(updated)
          return updated
        }
        return undefined
      },
    },
    matchesBinding: (
      access: Parameters<ExpertCatalog['resolveTask']>[0],
      route: RemoteTaskBinding['route'],
    ) =>
      isDeepStrictEqual(catalog.resolveTask(access, route), route) &&
      canSend(access, route),
    matches: (reference: ToolInvocationIntent['descriptor']['reference']) =>
      !!matches(reference),
    matchesSend: (reference: ToolInvocationIntent['descriptor']['reference']) =>
      matches(reference)?.action === 'send',
    bindAdmission(base: AdmissionPlanResolver): AdmissionPlanResolver {
      const resolve = reader?.bind(base) ?? base
      return async (request, signal) => {
        const result = await resolve(request, signal)
        if (
          !result.ok ||
          result.value.configuration.driver.kind !== 'native-loop' ||
          (singleSendOnly &&
            (!request.expert ||
              result.value.configuration.agent.agentDefinitionId !==
                EXPERT_TURN_AGENT))
        )
          return result
        signal.throwIfAborted()
        const { resources } = result.value
        return {
          ok: true,
          value: {
            ...result.value,
            resources: {
              ...resources,
              references: [
                ...resources.references.filter(
                  ({ namespace }) => namespace !== EXPERT_TASK_NAMESPACE,
                ),
                {
                  namespace: EXPERT_TASK_NAMESPACE,
                  resourceId:
                    singleSendOnly && request.expert
                      ? request.expert.textDigest
                      : contextDigest([
                          request.execution.threadId,
                          result.value.configuration.agent.agentDefinitionId,
                        ]),
                },
              ],
            },
          },
        }
      }
    },
    bindTurnSetup: ((resolve) => async (request, signal) => {
      const setup = await resolve(request, signal)
      signal.throwIfAborted()
      if (
        lifetime.signal.aborted ||
        request.context.hostEpoch !== catalog.hostEpoch ||
        (setup.assembly.tools.length > 0 &&
          setup.assembly.toolChoice === 'none')
      )
        return setup
      const selected = entries.filter(({ action }) => {
        // 管理工具只能经签名 ToolTask 入口抵达，始终从模型定义和 references 中排除。
        if (singleSendOnly && action !== 'send') return false
        if (request.context.authorization.readOnly && action !== 'read')
          return false
        return action === 'send'
          ? request.configuration.driver.experts?.entries.some((reference) => {
              return canSend(request.context, reference)
            })
          : request.context.resources.references.some(
              ({ namespace }) => namespace === EXPERT_TASK_NAMESPACE,
            )
      })
      if (!selected.length) return setup
      if (
        selected.some(
          ({ name }) =>
            setup.toolReferences.some(({ toolName }) => toolName === name) ||
            setup.assembly.tools.some(
              ({ definition }) => definition.name === name,
            ),
        )
      )
        throw new Error('远端任务工具与已有贡献重名')
      return {
        ...setup,
        toolReferences: [
          ...setup.toolReferences,
          ...selected.map(
            ({ registration }) => registration.descriptor.reference,
          ),
        ],
        assembly: {
          ...setup.assembly,
          tools: [
            ...setup.assembly.tools,
            ...selected.map(({ contribution }) => contribution),
          ],
          toolChoice: 'auto',
        },
      }
    }) satisfies BindExpertTaskSetup,
    resolveScope: ((context, origin, reference) =>
      !lifetime.signal.aborted &&
      origin.source ===
        (reader && matches(reference)?.action !== 'send'
          ? 'tool-task'
          : 'model') &&
      context.hostEpoch === catalog.hostEpoch &&
      context.resources.references.some(
        ({ namespace }) => namespace === EXPERT_TASK_NAMESPACE,
      )
        ? matches(reference)?.registration.descriptor.scopeId
        : undefined) satisfies ToolExecutorDependencies['resolveScope'],
    resolveAction: ((registered, args, context) => {
      const entry = matches(registered.reference)
      return entry && resolveAction(entry.action, args, context)
    }) satisfies ToolExecutorDependencies['resolveAction'],
    stop() {
      lifetime.abort()
      for (const { registration } of entries) registration.dispose()
    },
    async drain() {
      await Promise.allSettled(pending)
    },
  }
}
