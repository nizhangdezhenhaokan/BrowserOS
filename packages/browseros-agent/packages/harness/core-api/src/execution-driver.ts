/**
 * Harness 进程内驱动契约；接纳、持久事件提交与最终结算仍归 Core 的命令服务。
 * 本文件只声明类型，不实现 Loop、ACP、工具派发、取消或资源释放。
 */

import type {
  DriverCapabilities,
  DriverKind,
} from '@browseros/harness-protocol/app/capabilities'
import type {
  AssistantMessageItemPayload,
  ThreadItem,
  ToolCallItemPayload,
} from '@browseros/harness-protocol/app/item'
import type {
  TurnError,
  TurnInput,
  TurnStatus,
  TurnTerminalStatus,
} from '@browseros/harness-protocol/app/turn'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import type {
  DriverConfigurationSnapshot,
  TurnConfigurationSnapshot,
} from './configuration'
import type { TurnExecutionContext } from './execution-context'
import type { ToolRegistrationReference } from './ports/tool-executor'

/** 对本文件使用的 JSON 数据作递归只读映射，不复制、冻结或重新定义 JSON 格式。 */
type ReadonlyJson<T> = T extends readonly (infer TItem)[]
  ? ReadonlyJsonArray<TItem>
  : T extends object
    ? { readonly [TKey in keyof T]: ReadonlyJson<T[TKey]> }
    : T

/** 用接口延迟递归数组展开，避免对 protocol 的递归 JsonValue 无限实例化。 */
interface ReadonlyJsonArray<TItem> extends ReadonlyArray<ReadonlyJson<TItem>> {}

/** native-loop 与 ACP 消费已接纳输入；非空与 JSON 合法性由可信接纳入口检查。 */
export interface DriverTurnInput {
  /** 普通 Turn 输入，与确定性工具任务分开。 */
  readonly type: 'turn'
  /** 复用 protocol 输入，保留顺序和原文，不在 Driver 中追加客户端新输入。 */
  readonly input: ReadonlyJson<TurnInput>
}

/** 内部确定性工具任务的数据，不接收 execute 函数、授权或已完成的工具结果。 */
export interface DriverToolTaskInput {
  /** 确定性任务仅进入统一 ToolExecutor，不再启动模型或 ACP 循环。 */
  readonly type: 'tool-task'
  /** 可信 Host 按精确注册版本选定的工具，执行点仍须验证当前注册与权限。 */
  readonly tool: ToolRegistrationReference
  /** 真实 JSON 参数，不以公共 Item 的 argumentsSummary 代替；Executor 仍须校验。 */
  readonly arguments: ReadonlyJson<JsonValue>
}

/** 驱动与输入按已有种类配对；protocol 扩展种类时须显式补充本映射。 */
type DriverInputMap = {
  'native-loop': DriverTurnInput
  acp: DriverTurnInput
  'tool-task': DriverToolTaskInput
}

/** 将上下文、固定配置与对应输入成组交给一个 Driver，不建立另一套执行身份。 */
export type DriverExecutionRequest<TKind extends DriverKind = DriverKind> = {
  [TDriver in TKind]: {
    /** 顶层判别字段供调度器收窄整个请求；须与固定配置和所选 Driver 一致。 */
    readonly kind: TDriver
    /** 已接纳的实际 Turn；配置 Profile、Driver 和目标关联须由 Core 核对。 */
    readonly context: TurnExecutionContext
    /** 该分支对应的唯一 Driver 配置，保留整份快照版本与 Agent 绑定。 */
    readonly configuration: Omit<TurnConfigurationSnapshot, 'driver'> & {
      /** 固定为当前种类的配置，不能混入另一种 Driver 的选择。 */
      readonly driver: Extract<DriverConfigurationSnapshot, { kind: TDriver }>
    }
    /** native-loop/ACP 使用 Turn 输入，tool-task 使用已接纳的内部工具任务。 */
    readonly input: DriverInputMap[TDriver]
  }
}[TKind]

/** 精确控制目标，包含 Host、主体和实际 Thread/Turn/AgentInstance，不只传 turnId。 */
export type DriverExecutionTarget = Readonly<
  Pick<TurnExecutionContext, 'hostEpoch' | 'principal' | 'execution'>
>

/** 等待或恢复运行的进展；状态迁移及等待条件由 TurnController 核对后提交。 */
export interface DriverStatusEvent {
  /** 进程内进展类型，不是 RPC method 或持久事件名。 */
  readonly type: 'status'
  /** created、cancelling 和终态由 Core 管理，不作为 Driver 的普通进展。 */
  readonly status: Extract<
    TurnStatus,
    'running' | 'waiting_approval' | 'waiting_remote'
  >
}

/** 助手展示进展，不包含模型私有推理；Item 身份从 Core 的 ID 分配设施取得。 */
export type DriverAssistantEvent =
  | {
      /** 请求创建空的、进行中的助手 Item，实际 seq 与时间由 Core/Storage 分配。 */
      readonly type: 'assistant/started'
      /** 当前执行范围内的新助手 Item 身份，不复用 RPC 或模型工具 call id。 */
      readonly itemId: ThreadItem['itemId']
    }
  | {
      /** 仅追加文本，持久 previousSeq 与 UTF-16 位置由 Core 从已提交 Item 计算。 */
      readonly type: 'assistant/text-delta'
      /** 已经开始且尚未收敛的助手 Item。 */
      readonly itemId: ThreadItem['itemId']
      /** 非空原文增量；字节、长度与结束位置上限仍须在运行时检查。 */
      readonly delta: AssistantMessageItemPayload['text']
    }
  | {
      /** 助手 Item 收敛，不代表整个 Turn 已完成。 */
      readonly type: 'assistant/settled'
      /** 对应的助手 Item，完整文本须与已接受的追加内容一致。 */
      readonly itemId: ThreadItem['itemId']
      /** 复用公共助手载荷；收敛时不能继续使用 in_progress。 */
      readonly message: Readonly<AssistantMessageItemPayload> & {
        /** 正常完成或异常打断的展示状态，与 Turn 终态分别判断。 */
        readonly status: Exclude<
          AssistantMessageItemPayload['status'],
          'in_progress'
        >
      }
    }

/** 明确的驱动结果；它不是已提交 Turn 快照，控制器仍须收尾并持久化唯一终态。 */
export type DriverResult = {
  /** 已知结果未知的实际调用引用；空数组不证明 ACP 隐藏工具已被平台覆盖。 */
  readonly indeterminateInvocationIds: readonly ToolCallItemPayload['invocationId'][]
} & (
  | {
      /** 正常结束；不由工具的 indeterminate 自动推导 Turn 失败。 */
      readonly status: Extract<TurnTerminalStatus, 'completed'>
      /** 与 protocol 的完成错误约定保持一致。 */
      readonly error: null
    }
  | {
      /** 完成取消独立成分支，允许按单一终态提取结算载荷。 */
      readonly status: Extract<TurnTerminalStatus, 'cancelled'>
      /** 取消不混入错误，也不证明副作用已回滚。 */
      readonly error: null
    }
  | {
      /** 已识别的执行失败，必须给出脱敏错误摘要。 */
      readonly status: Extract<TurnTerminalStatus, 'failed'>
      /** 复用公共错误摘要，不传递 Error 对象、凭据或原始堆栈。 */
      readonly error: Readonly<TurnError>
    }
  | {
      /** 异常中断，与用户显式取消分开。 */
      readonly status: Extract<TurnTerminalStatus, 'interrupted'>
      /** 可选摘要以 null 表示无摘要，不省略字段。 */
      readonly error: Readonly<TurnError> | null
    }
)

/** 闭合的最小驱动进展联合；不接收持久 envelope、任意 SDK chunk 或未知事件。 */
export type DriverEvent =
  | DriverStatusEvent
  | DriverAssistantEvent
  | {
      /** 每次执行必须且只能报告一次，作为流的最后一条消息。 */
      readonly type: 'settled'
      /** 明确结果；EOF、异常抛出或 IteratorReturnResult.value 不能替代本条消息。 */
      readonly result: DriverResult
    }

/** requested 仅确认取消请求已发出；其余值也不代表已提交的 Turn 终态。 */
export type DriverInterruptResult = 'requested' | 'not-active' | 'unsupported'

/** 一次 execute 独立拥有的进展与退出屏障，不代表整个 Driver 实例的生命周期。 */
export interface DriverRun {
  /**
   * Core 单独持续消费的进展流；正常路径仍须恰好一条末尾 settled 并读到 EOF。
   * 流结束、报错或消费者停止读取都不能代替 finished，也不能直接释放活跃槽位。
   */
  readonly events: AsyncIterable<DriverEvent>
  /**
   * 仅在本轮不再派发、其拥有的活动已收尾且租约/资源已释放后 fulfill。
   * 缓冲进展可能尚未读完；Core 须同时监督事件消费和此 Promise，不能先等它而停止读流。
   * 业务 failed/cancelled 仍可正常完成清理；无法确认收尾时 reject，由 Core 继续限时监督。
   * 它不代表外部副作用回滚、持久终态或其他轮次退出；未知调用仍须核对权威账本。
   */
  readonly finished: Promise<void>
}

/**
 * 可替换驱动，按 kind 保持 execute 入参与固定配置配对，不接受通用服务容器。
 * 使用函数属性保留严格参数检查；注册、并发互斥与调用监督由 Core 负责。
 */
export type ExecutionDriver<TKind extends DriverKind = DriverKind> = {
  [TDriver in TKind]: {
    /** 实例唯一种类，不在 execute 期间切换。 */
    readonly kind: TDriver
    /** 实例实际能力；Core 须与本轮捕获配置核对并检查当前可用性。 */
    readonly capabilities: Readonly<DriverCapabilities>
    /**
     * 执行一个已接纳 Turn；Core 持有本轮句柄，Client 断连不关闭该迭代器。
     * 缺失/重复结果或结果后仍产出进展属于驱动协议异常，不能当作成功。
     * 返回句柄前抛错须收回本次准备资源；返回后即使读流失败也须响应 signal 并结算 finished。
     * @param request - 同一执行的上下文、固定配置与输入。
     * @returns 独立进展流与退出屏障；Core 收齐明确结果、EOF 和退出确认后再完成持久结算。
     */
    readonly execute: (request: DriverExecutionRequest<TDriver>) => DriverRun
    /**
     * 请求停止精确匹配的活动执行，不能改为停止当前另一个 Turn。
     * @param target - 原执行的 Host、主体与 Thread/Turn/AgentInstance 定位。
     * @returns 请求确认；停止须另等本轮 finished，不能据此释放活跃槽位或声称回滚。
     */
    readonly interrupt: (
      target: DriverExecutionTarget,
    ) => Promise<DriverInterruptResult>
    /**
     * 由注册 owner 停止新执行，取消/等待本实例各轮 finished 并释放其拥有的资源；须幂等。
     * 单轮收尾使用 DriverRun，不能调用本方法等待一轮而连带停止其他 Thread。
     * @returns 本实例回收完成；不负责关闭共享存储或替代 Core 提交执行终态。
     */
    readonly dispose: () => Promise<void>
  }
}[TKind]
