import type {
  ExecutionContext,
  TurnExecutionContext,
} from '@browseros/harness-core-api/execution-context'
import type { ContextDataContribution } from '@browseros/harness-core-api/ports/context'
import type {
  ModelGenerationSettings,
  ModelPrepareRequest,
} from '@browseros/harness-core-api/ports/model'
import type {
  ToolDescriptor,
  ToolExecutionResult,
} from '@browseros/harness-core-api/ports/tool-executor'
import type {
  TurnSettledEvent,
  TurnStartedEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'

/** 处理器提供物化文本；贡献者身份来自实际注册。 */
export type HookContextContribution = Pick<ContextDataContribution, 'content'> &
  Pick<ContextDataContribution['source'], 'revision' | 'digest'>

type ModelPrepareHookInput = Pick<ModelPrepareRequest, 'model' | 'settings'> & {
  readonly step: number
}

/** 与运行时深冻结对应，回调不能改写协议事实的嵌套字段。 */
type ReadonlyFact<T> = { readonly [K in keyof T]: ReadonlyFact<T[K]> }
type TurnObserver<T extends TurnStartedEvent | TurnSettledEvent> = (input: {
  readonly event: ReadonlyFact<T>
  readonly signal: AbortSignal
}) => void | Promise<void>

/** Hook 仅使用当前消费点的窄视图。 */
export interface HookMap {
  'turn/started': TurnObserver<TurnStartedEvent>
  'turn/settled': TurnObserver<TurnSettledEvent>
  'context/assemble': (input: {
    readonly step: number
    readonly signal: AbortSignal
  }) =>
    | readonly HookContextContribution[]
    | Promise<readonly HookContextContribution[]>
  'model/prepare-request': (
    input: ModelPrepareHookInput & { readonly signal: AbortSignal },
  ) => ModelGenerationSettings | Promise<ModelGenerationSettings>
  'tool/before-execute': (input: {
    readonly descriptor: ToolDescriptor
    readonly arguments: JsonValue
    readonly signal: AbortSignal
  }) => unknown | Promise<unknown>
  'tool/after-execute': (input: {
    readonly result: Extract<ToolExecutionResult, { status: 'recorded' }>
    readonly signal: AbortSignal
  }) => void | Promise<void>
}

export type HookName = keyof HookMap
export type HookDefinition<K extends HookName = HookName> = {
  readonly hookName: K
  readonly handlerId: string
  readonly ownerId: string
  /** 精确 Profile 与 scope。步骤和 Turn 使用已接纳的 Agent 定义 ID，工具使用目录 scope。 */
  readonly profileId: string
  readonly scopeId: string
  /** 工具按描述中的能力匹配。步骤和 Turn 注册使用空列表。 */
  readonly capabilities: readonly string[]
  readonly priority: number
  readonly timeoutMs: number
}
export interface HookDiagnostic {
  readonly hookName: HookName
  readonly handlerId: string
  readonly ownerId: string
  readonly code:
    | 'failed'
    | 'timeout'
    | 'cancelled'
    | 'invalid-output'
    | 'capacity'
}
export interface HookToolRun {
  readonly transform: (
    descriptor: ToolDescriptor,
    args: JsonValue,
    signal: AbortSignal,
    maxBytes: number,
  ) => Promise<JsonValue>
  readonly observe: (result: ToolExecutionResult) => void
  /** 等待变换原任务真正退出；观察任务由 Registry 独立排空。 */
  readonly finished: () => Promise<void>
}
export interface HookRegistry {
  readonly hostEpoch: string
  readonly register: <K extends HookName>(
    definition: HookDefinition<K>,
    handler: HookMap[K],
  ) => { readonly dispose: () => Promise<void> }
  /** 接纳开始即固定 revision；撤销只影响新快照。 */
  readonly captureTurn: (signal: AbortSignal) => {
    readonly revision: number
    /** 接纳成功后只绑定一次原主体及执行范围；不能挪作其他执行。 */
    readonly bind: (
      context: ExecutionContext,
      agentDefinitionId?: string,
    ) => void
    readonly dispose: () => void
  }
  readonly beginTool: (context: ExecutionContext) => HookToolRun
  /** Controller 确认原批次后投递，观察任务独立于 Turn 的取消和结算。 */
  readonly observeTurn: (
    context: TurnExecutionContext,
    event: TurnStartedEvent | TurnSettledEvent,
  ) => void
  /** 使用本 Turn 的固定集合，等待实际处理器退出后交付有序贡献。 */
  readonly assembleContext: (
    context: TurnExecutionContext,
    step: number,
    signal: AbortSignal,
    maxBytes: number,
  ) => Promise<readonly ContextDataContribution[]>
  /** 普通模型步骤在适配器准备前固定生成设置，逐个处理器收紧输出上限。 */
  readonly prepareModelRequest: (
    context: TurnExecutionContext,
    input: ModelPrepareHookInput,
    signal: AbortSignal,
    maxBytes: number,
  ) => Promise<ModelGenerationSettings>
  readonly drain: () => Promise<void>
  /** 销毁 Fiber 前封闭新快照并排空当前集合，覆盖依赖连带卸载。返回恢复接纳句柄。 */
  readonly retireOwner: (ownerId: string) => Promise<() => void>
}
