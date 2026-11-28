import type { ExecutionContext } from '@browseros/harness-core-api/execution-context'
import type {
  ToolDescriptor,
  ToolExecutionResult,
} from '@browseros/harness-core-api/ports/tool-executor'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'

/** 仅提供当前两个消费点；Hook 无权替换执行身份或直接派发工具。 */
export interface HookMap {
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
  /** 精确 Profile 与工具目录 scope；空数组表示该 scope 内所有能力。 */
  readonly profileId: string
  readonly scopeId: string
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
    readonly bind: (context: ExecutionContext) => void
    readonly dispose: () => void
  }
  readonly beginTool: (context: ExecutionContext) => HookToolRun
  readonly drain: () => Promise<void>
  /** 销毁 Fiber 前封闭新快照并排空当前集合，覆盖依赖连带卸载。返回恢复接纳句柄。 */
  readonly retireOwner: (ownerId: string) => Promise<() => void>
}
