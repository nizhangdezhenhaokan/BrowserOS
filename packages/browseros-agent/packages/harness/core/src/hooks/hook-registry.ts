import { addAbortListener } from 'node:events'
import type { ExecutionContext } from '@browseros/harness-core-api/execution-context'
import type { ContextDataContribution } from '@browseros/harness-core-api/ports/context'
import {
  modelCount,
  modelFields,
  modelString,
  parseModelPart,
  parseModelSelection,
  parseModelSettings,
} from '@browseros/harness-core-api/ports/model-data'
import type { ToolDescriptor } from '@browseros/harness-core-api/ports/tool-executor'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import {
  captureExecution,
  capturePrincipal,
  identity,
} from '../access/execution-data'
import { captureToolJson, snapshotToolJson } from '../tools/tool-json'
import type {
  HookDefinition,
  HookDiagnostic,
  HookMap,
  HookName,
  HookRegistry,
  HookToolRun,
} from './hook-types'

type Entry = {
  definition: HookDefinition
  handler: HookMap[HookName]
  leases: number
  running: number
  withdrawn: boolean
  idle: Set<() => void>
}
type Snapshot = {
  readonly entries: readonly Entry[]
  active: boolean
  identity?: string
  agentDefinitionId?: string
}

const hookNames = [
  'turn/started',
  'turn/settled',
  'context/assemble',
  'model/prepare-request',
  'tool/before-execute',
  'tool/after-execute',
] as const satisfies readonly HookName[]

type AgentHookName = Exclude<
  HookName,
  'tool/before-execute' | 'tool/after-execute'
>
type Observation =
  | Pick<Parameters<HookMap['tool/after-execute']>[0], 'result'>
  | {
      readonly event: Parameters<
        HookMap['turn/started' | 'turn/settled']
      >[0]['event']
    }

function isAgentHook(name: HookName): name is AgentHookName {
  return name !== 'tool/before-execute' && name !== 'tool/after-execute'
}

/** 信号只定位快照；主体和执行身份也必须与接纳时绑定一致。 */
function executionKey(context: ExecutionContext) {
  const principal = capturePrincipal(context.principal)
  const execution =
    'execution' in context ? captureExecution(context.execution) : null
  return JSON.stringify([
    identity(context.hostEpoch),
    principal.profileId,
    principal.subjectId,
    identity(context.resources.scopeId),
    identity(context.authorization.scopeId),
    execution?.threadId ?? null,
    execution?.turnId ?? null,
    execution?.agentInstanceId ?? null,
  ])
}

/** 为数据追加可信注册身份，原 ContextService 校验文本摘要并计量最终请求。 */
function captureContextContribution(
  value: JsonValue,
  contributorId: string,
): ContextDataContribution {
  const { content, revision, digest } = modelFields(value, [
    'content',
    'revision',
    'digest',
  ])
  if (
    !Array.isArray(content) ||
    content.length === 0 ||
    typeof digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    throw new Error('上下文 Hook 贡献字段无效')
  for (const value of content) {
    const part = parseModelPart(value)
    if (part.type !== 'text' || part.text.length === 0)
      throw new Error('上下文 Hook 贡献需要非空文本')
  }
  return Object.freeze({
    source: Object.freeze({
      type: 'runtime-fact' as const,
      contributorId,
      revision: modelString(revision),
      digest,
    }),
    content: content as unknown as ContextDataContribution['content'],
  })
}

/** 使用原 JSON 捕获和冻结边界；错误诊断只含注册身份，不带参数或原异常。 */
export function createHookRegistry(options: {
  readonly hostEpoch: string
  readonly maxRegistrations: number
  readonly maxPendingObservers: number
  readonly onDiagnostic?: (diagnostic: HookDiagnostic) => void
}): HookRegistry {
  const { hostEpoch, maxRegistrations, maxPendingObservers, onDiagnostic } =
    options
  identity(hostEpoch)
  for (const limit of [maxRegistrations, maxPendingObservers])
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error('Hook 容量必须为正整数')
  const entries = new Map<string, Entry>()
  const retained = new Set<Entry>()
  const snapshots = new WeakMap<AbortSignal, Snapshot>()
  const tasks = new Set<Promise<void>>()
  const retiring = new Set<string>()
  let revision = 0
  let observers = 0

  function report(entry: Entry, code: HookDiagnostic['code']) {
    const { hookName, handlerId, ownerId } = entry.definition
    try {
      // 即使接入方误返回 Promise，也隔离拒绝，避免诊断递归影响执行。
      void Promise.resolve(
        onDiagnostic?.(Object.freeze({ hookName, handlerId, ownerId, code })),
      ).catch(() => {})
    } catch {
      /* 诊断不得修改原结果。 */
    }
  }
  function idle(entry: Entry) {
    if (entry.leases || entry.running) return
    for (const done of entry.idle) done()
    entry.idle.clear()
    if (entry.withdrawn) retained.delete(entry)
  }
  function wait(entry: Entry): Promise<void> {
    if (!entry.leases && !entry.running) return Promise.resolve()
    return new Promise((resolve) => entry.idle.add(resolve))
  }
  function withdraw(entry: Entry) {
    if (entry.withdrawn) return
    entry.withdrawn = true
    for (const [key, value] of entries) if (value === entry) entries.delete(key)
    revision++
    idle(entry)
  }
  function track(task: Promise<unknown>) {
    const finished = task.then(
      () => {},
      () => {},
    )
    tasks.add(finished)
    void finished.then(() => tasks.delete(finished))
    return finished
  }
  function selected(
    snapshot: Snapshot,
    profileId: string,
    descriptor: ToolDescriptor,
    name: HookName,
  ) {
    return snapshot.entries.filter(
      ({ definition: d }) =>
        d.hookName === name &&
        d.profileId === profileId &&
        d.scopeId === descriptor.scopeId &&
        d.capabilities.every((capability) =>
          descriptor.requiredCapabilities.includes(capability),
        ),
    )
  }

  function boundSnapshot(context: ExecutionContext) {
    const snapshot = snapshots.get(context.signal)
    if (
      context.hostEpoch !== hostEpoch ||
      !snapshot ||
      snapshot.identity === undefined ||
      snapshot.identity !== executionKey(context)
    )
      throw new Error('执行缺少本 Turn 固定的 Hook 快照')
    return snapshot
  }

  function agentEntries(
    snapshot: Snapshot,
    context: ExecutionContext,
    name: AgentHookName,
  ) {
    const agentDefinitionId = identity(snapshot.agentDefinitionId)
    return snapshot.entries.filter(
      ({ definition }) =>
        definition.hookName === name &&
        definition.profileId === context.principal.profileId &&
        definition.scopeId === agentDefinitionId,
    )
  }

  // 超时只终止报告等待；原 Promise 始终计入 running、owner 释放与 Host 排空。
  function invoke(
    entry: Entry,
    parent: AbortSignal | undefined,
    call: (signal: AbortSignal) => unknown,
  ) {
    const abort = new AbortController()
    const interrupted = Promise.withResolvers<never>()
    let failed = false
    const stop = (code: 'timeout' | 'cancelled') => {
      if (failed) return
      failed = true
      report(entry, code)
      abort.abort(new Error(`Hook ${code}`))
      interrupted.reject(abort.signal.reason)
    }
    const listener = parent
      ? addAbortListener(parent, () => stop('cancelled'))
      : undefined
    const timer = setTimeout(() => stop('timeout'), entry.definition.timeoutMs)
    entry.running++
    const raw = Promise.resolve().then(() => {
      if (parent?.aborted) stop('cancelled')
      abort.signal.throwIfAborted()
      return call(abort.signal)
    })
    const finished = track(
      raw.finally(() => {
        entry.running--
        idle(entry)
      }),
    )
    const result = Promise.race([raw, interrupted.promise])
      .catch((error) => {
        if (!failed) report(entry, 'failed')
        throw error
      })
      .finally(() => {
        clearTimeout(timer)
        listener?.[Symbol.dispose]()
      })
    return { result, finished }
  }

  /** 每条已提交事实占一个共享槽，入队即持有整组租约，超时只推进下一位观察者。 */
  function enqueueObservation(hooks: readonly Entry[], input: Observation) {
    if (!hooks.length) return
    if (observers >= maxPendingObservers) {
      for (const entry of hooks) report(entry, 'capacity')
      return
    }
    observers++
    for (const entry of hooks) entry.leases++
    const observation = (async () => {
      const runs: Promise<void>[] = []
      try {
        const captured = snapshotToolJson(input) as unknown as Observation
        for (const entry of hooks) {
          const handler = entry.handler as (
            input: Observation & {
              readonly signal: AbortSignal
            },
          ) => unknown
          const run = invoke(entry, undefined, (signal) =>
            handler(Object.freeze({ ...captured, signal })),
          )
          runs.push(run.finished)
          await run.result.catch(() => {})
        }
      } finally {
        await Promise.all(runs)
        observers--
        for (const entry of hooks) {
          entry.leases--
          idle(entry)
        }
      }
    })()
    track(observation)
  }

  async function runStepHook(
    snapshot: Snapshot,
    entry: Entry,
    signal: AbortSignal,
    call: (signal: AbortSignal) => unknown,
  ) {
    if (!snapshot.active) throw new Error('Turn Hook 快照已释放')
    signal.throwIfAborted()
    const run = invoke(entry, signal, call)
    // 即使处理器忽略取消，原步骤仍持有它，直到处理器实际退出。
    try {
      return await run.result
    } finally {
      await run.finished
      signal.throwIfAborted()
    }
  }

  const registry: HookRegistry = {
    hostEpoch,
    register(input, handler) {
      const definition = snapshotToolJson(input) as unknown as HookDefinition
      for (const value of [
        definition.handlerId,
        definition.ownerId,
        definition.profileId,
        definition.scopeId,
      ])
        identity(value)
      if (
        !hookNames.includes(definition.hookName) ||
        !Number.isSafeInteger(definition.priority) ||
        !Number.isSafeInteger(definition.timeoutMs) ||
        definition.timeoutMs <= 0 ||
        definition.timeoutMs > 2_147_483_647 ||
        !Array.isArray(definition.capabilities) ||
        !definition.capabilities.every(
          (value) => typeof value === 'string' && value.length > 0,
        ) ||
        (isAgentHook(definition.hookName) &&
          definition.capabilities.length !== 0) ||
        typeof handler !== 'function'
      )
        throw new Error('Hook 注册元数据无效')
      if (retiring.has(definition.ownerId))
        throw new Error('Hook owner 正在释放')
      if (retained.size >= maxRegistrations)
        throw new Error('Hook 注册容量已满')
      const key = JSON.stringify([
        definition.hookName,
        definition.profileId,
        definition.scopeId,
        definition.handlerId,
      ])
      if (entries.has(key)) throw new Error('同一 Hook 范围的 handlerId 重复')
      const entry: Entry = {
        definition,
        handler,
        leases: 0,
        running: 0,
        withdrawn: false,
        idle: new Set(),
      }
      entries.set(key, entry)
      retained.add(entry)
      revision++
      return Object.freeze({
        dispose() {
          withdraw(entry)
          return wait(entry)
        },
      })
    },
    captureTurn(signal) {
      if (!(signal instanceof AbortSignal) || snapshots.has(signal))
        throw new Error('Hook 快照需要独立的 Turn signal')
      if (retiring.size) throw new Error('插件释放期间暂停 Hook 接纳')
      const captured = [...entries.values()].sort(
        (a, b) =>
          a.definition.priority - b.definition.priority ||
          (a.definition.handlerId < b.definition.handlerId
            ? -1
            : a.definition.handlerId > b.definition.handlerId
              ? 1
              : 0),
      )
      for (const entry of captured) entry.leases++
      const snapshot: Snapshot = { entries: captured, active: true }
      snapshots.set(signal, snapshot)
      let active = true
      return Object.freeze({
        revision,
        bind(context, agentDefinitionId) {
          if (
            !active ||
            context.signal !== signal ||
            context.hostEpoch !== hostEpoch ||
            snapshot.identity !== undefined
          )
            throw new Error('Hook 快照绑定无效')
          const target = executionKey(context)
          if (agentDefinitionId !== undefined)
            snapshot.agentDefinitionId = identity(agentDefinitionId)
          snapshot.identity = target
        },
        dispose() {
          if (!active) return
          active = false
          snapshot.active = false
          snapshots.delete(signal)
          for (const entry of captured) {
            entry.leases--
            idle(entry)
          }
        },
      })
    },
    beginTool(context) {
      const snapshot = boundSnapshot(context)
      const profileId = context.principal.profileId
      const pending: Promise<void>[] = []
      return Object.freeze<HookToolRun>({
        async transform(descriptor, args, signal, maxBytes) {
          if (!snapshot.active) throw new Error('Turn Hook 快照已释放')
          let value = args
          for (const entry of selected(
            snapshot,
            profileId,
            descriptor,
            'tool/before-execute',
          )) {
            if (!snapshot.active) throw new Error('Turn Hook 快照已释放')
            signal.throwIfAborted()
            const run = invoke(entry, signal, (hookSignal) =>
              (entry.handler as HookMap['tool/before-execute'])(
                Object.freeze({
                  descriptor,
                  arguments: value,
                  signal: hookSignal,
                }),
              ),
            )
            pending.push(run.finished)
            const result = captureToolJson(await run.result, maxBytes)
            if (result.status !== 'captured') {
              report(entry, 'invalid-output')
              throw new Error('Hook 变换结果无效或超过容量')
            }
            value = result.value
          }
          signal.throwIfAborted()
          return value
        },
        observe(result) {
          if (!snapshot.active) return
          if (result.status !== 'recorded' || !result.snapshot.intent) return
          const hooks = selected(
            snapshot,
            profileId,
            result.snapshot.intent.descriptor,
            'tool/after-execute',
          )
          enqueueObservation(hooks, { result })
        },
        async finished() {
          await Promise.all(pending)
        },
      })
    },
    observeTurn(context, event) {
      const snapshot = boundSnapshot(context)
      if (
        event.profileId !== context.principal.profileId ||
        event.threadId !== context.execution.threadId ||
        event.turnId !== context.execution.turnId
      )
        throw new Error('Turn 观察事实与已接纳执行不符')
      enqueueObservation(agentEntries(snapshot, context, event.type), { event })
    },
    async assembleContext(context, step, operationSignal, maxBytes) {
      const snapshot = boundSnapshot(context)
      const signal = AbortSignal.any([context.signal, operationSignal])
      modelCount(step, 1)
      let remaining = modelCount(maxBytes)
      const data: ContextDataContribution[] = []
      for (const entry of agentEntries(snapshot, context, 'context/assemble')) {
        const raw = await runStepHook(snapshot, entry, signal, (hookSignal) =>
          (entry.handler as HookMap['context/assemble'])(
            Object.freeze({ step, signal: hookSignal }),
          ),
        )
        signal.throwIfAborted()
        const captured = captureToolJson(raw, Math.max(2, remaining))
        if (captured.status === 'too-large') {
          report(entry, 'capacity')
          throw new Error('上下文 Hook 贡献超过容量')
        }
        try {
          if (captured.status !== 'captured' || !Array.isArray(captured.value))
            throw new Error('上下文 Hook 需要有序贡献列表')
          if (captured.value.length) {
            for (const value of captured.value)
              data.push(
                captureContextContribution(value, entry.definition.handlerId),
              )
            remaining -= captured.bytes ?? 0
          }
        } catch (cause) {
          report(entry, 'invalid-output')
          throw cause
        }
      }
      signal.throwIfAborted()
      return Object.freeze(data)
    },
    async prepareModelRequest(context, input, operationSignal, maxBytes) {
      const snapshot = boundSnapshot(context)
      const signal = AbortSignal.any([context.signal, operationSignal])
      signal.throwIfAborted()
      const entries = agentEntries(snapshot, context, 'model/prepare-request')
      if (!entries.length) return input.settings

      const step = modelCount(input.step, 1)
      const seed = captureToolJson(
        { model: input.model, settings: input.settings },
        modelCount(maxBytes),
      )
      if (seed.status !== 'captured')
        throw new Error('模型 Hook 输入无效或超过容量')
      const initial = modelFields(seed.value, ['model', 'settings'])
      const model = parseModelSelection(initial.model)
      let settings = parseModelSettings(initial.settings)
      for (const entry of entries) {
        const raw = await runStepHook(snapshot, entry, signal, (hookSignal) =>
          (entry.handler as HookMap['model/prepare-request'])(
            Object.freeze({ step, model, settings, signal: hookSignal }),
          ),
        )
        signal.throwIfAborted()
        const captured = captureToolJson(raw, maxBytes)
        if (captured.status === 'too-large') {
          report(entry, 'capacity')
          throw new Error('模型 Hook 设置超过容量')
        }
        try {
          if (captured.status !== 'captured')
            throw new Error('模型 Hook 设置无效')
          const next = parseModelSettings(captured.value)
          if (next.maxOutputTokens > settings.maxOutputTokens)
            throw new Error('模型 Hook 不得提高输出上限')
          settings = next
        } catch (cause) {
          report(entry, 'invalid-output')
          throw cause
        }
      }
      return settings
    },
    async drain() {
      while (tasks.size) await Promise.all([...tasks])
    },
    async retireOwner(ownerId) {
      identity(ownerId)
      if (retiring.has(ownerId)) throw new Error('Hook owner 已在释放')
      retiring.add(ownerId)
      const captured = [...retained].filter(
        (entry) => entry.definition.ownerId === ownerId,
      )
      for (const entry of captured) withdraw(entry)
      // Cordis 会连带卸载依赖消费者，因此卸载任一 Fiber 前保守排空全部已固定集合。
      await Promise.all([...retained].map(wait))
      return () => {
        retiring.delete(ownerId)
      }
    },
  }
  return Object.freeze(registry)
}
