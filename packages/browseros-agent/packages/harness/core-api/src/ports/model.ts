/**
 * Core 使用的单次模型调用端口，只声明规范请求、进展和本次调用的生命周期。
 * 模型适配、凭据与网络属于 models 服务；step、重试和工具派发仍由 Core 管理。
 */

import type {
  ToolCallItemPayload,
  ToolInvocationStatus,
} from '@browseros/harness-protocol/app/item'
import type {
  TurnError,
  TurnInputItem,
} from '@browseros/harness-protocol/app/turn'
import type { JsonObject } from '@browseros/harness-protocol/rpc/types'
import type { ModelSelectionReference } from '../configuration'
import type { TurnExecutionContext } from '../execution-context'

/** 仅将 JSON Schema 数据递归改为只读，不转换函数、signal 或 SDK 对象。 */
type ReadonlyData<TData> = TData extends readonly (infer TItem)[]
  ? ReadonlyDataArray<TItem>
  : TData extends object
    ? { readonly [TKey in keyof TData]: ReadonlyData<TData[TKey]> }
    : TData

/** 延迟展开递归 JSON 数组，避免对 protocol 的 JSON 类型无限实例化。 */
interface ReadonlyDataArray<TItem> extends ReadonlyArray<ReadonlyData<TItem>> {}

/** 复用现有文本 DTO；系统指令、消息和工具反馈保留原文及排列顺序。 */
export type ModelTextPart = Readonly<Extract<TurnInputItem, { type: 'text' }>>

/** 仅在模型上下文内部使用的明文推理内容，不直接成为公共助手文本或诊断属性。 */
export interface ModelReasoningPart {
  /** 与可展示文本分开；签名、加密或其他不透明推理状态不在首期契约中。 */
  readonly type: 'reasoning'
  /** 适配器明确支持往返传递的推理原文，按当前策略控制保留和访问。 */
  readonly text: string
}

/** 模型提出的工具请求，不是已授权、已派发或已完成的实际调用。 */
export interface ModelToolCallPart {
  /** 只交给 Core 校验，再进入统一 ToolExecutor。 */
  readonly type: 'tool-call'
  /** 模型响应内的配对身份，不替代 invocationId、Item ID 或 RPC ID。 */
  readonly modelCallId: string
  /** 模型提议的注册名称，可能不存在；执行点仍须查询当前注册和权限。 */
  readonly toolName: ToolCallItemPayload['toolName']
  /** 保留模型原始参数文本，允许尚未通过 JSON/工具 Schema 校验，不能用摘要代替。 */
  readonly argumentsText: string
}

/** 一次模型回复的内部内容，不复用只服务于公共展示的 ThreadItem 投影。 */
export interface ModelAssistantMessage {
  /** 助手角色不能被调用方变为 system 或工具反馈。 */
  readonly role: 'assistant'
  /** 按规范块序排列；失败或取消时可为空，不能据此推断整个 Turn 的状态。 */
  readonly content: readonly (
    | ModelTextPart
    | ModelReasoningPart
    | ModelToolCallPart
  )[]
}

/** Context 组装的模型历史；真实工具反馈保留调用身份和未知结果，不混入公共摘要。 */
export type ModelMessage =
  | {
      /** 首期用户内容仅支持文本，不隐式接受图像、URL、文件路径或任意 JSON。 */
      readonly role: 'user'
      /** 有序用户原文；非空等约束在最终请求组装时检查。 */
      readonly content: readonly ModelTextPart[]
    }
  | ModelAssistantMessage
  | {
      /** 工具反馈只来自可信 Core/Context，不从用户输入伪造。 */
      readonly role: 'tool'
      /** 对应助手消息中的模型调用；配对检查还须考虑请求和消息范围。 */
      readonly modelCallId: ModelToolCallPart['modelCallId']
      /** 保留真实实际调用身份，只有此值用于执行账本核对，适配器不发送给模型。 */
      readonly invocationId: ToolCallItemPayload['invocationId']
      /** 未知仍是未知，不能归一化成失败或已经回滚。 */
      readonly status: Extract<
        ToolInvocationStatus,
        'succeeded' | 'failed' | 'cancelled' | 'indeterminate'
      >
      /** 提供模型所需的受控完整反馈，允许按明确策略裁剪，但不能冒充完整原始输出。 */
      readonly content: readonly ModelTextPart[]
    }

/** 发送给模型的工具描述，不包含 execute 函数、资源 grants 或已获授权的断言。 */
export interface ModelToolDefinition {
  /** 与注册工具配对的名称，名称唯一性及当前可用性由运行时核对。 */
  readonly name: ToolCallItemPayload['toolName']
  /** 面向模型的用途说明，不放入本地实现细节或秘密。 */
  readonly description: string
  /** 真实 JSON Schema 对象；models 检查适配器支持的子集，不接受 Zod/SDK 对象。 */
  readonly inputSchema: ReadonlyData<JsonObject>
}

/** 由 Context 完成组装的模型输入，系统指令与历史角色分别表达。 */
export interface ModelInput {
  /** 已确定顺序的系统/Agent/技能指令，不允许适配器自行加载或追加历史。 */
  readonly instructions: readonly ModelTextPart[]
  /** 受同一上下文边界约束的历史与本轮输入，不含 live 仓库或读取回调。 */
  readonly messages: readonly ModelMessage[]
  /** 当前请求可见的工具描述；可见不代表获准执行。 */
  readonly tools: readonly ModelToolDefinition[]
  /** auto 只允许模型提议；none 不允许工具请求，空工具列表须使用 none。 */
  readonly toolChoice: 'none' | 'auto'
}

/** 本次请求的显式生成设置；没有通用的任意 SDK/provider options 逃生口。 */
export interface ModelGenerationSettings {
  /** 正安全整数；Core 结合模型能力、上下文和剩余预算确定，不能由适配器放宽。 */
  readonly maxOutputTokens: number
  /** 有限数字或 null；null 明确不发送该控制，合法范围由所选模型解释。 */
  readonly temperature: number | null
  /** 所选模型支持的 effort 标识或 null；不支持的非空值须在准备阶段拒绝。 */
  readonly reasoningEffort: string | null
  /** 显式停止序列；空数组表示不发送，不能在派发时读取其他默认值。 */
  readonly stop: readonly string[]
}

/** 精确所选模型的能力快照，不是调用权限，也不表示目录外模型必然不可用。 */
export interface ModelCapabilities {
  /** 输入和输出合计的上下文 token 上限；未知为 null，不能当作无限。 */
  readonly contextWindowTokens: number | null
  /** 模型输出上限，未知为 null；Core 仍须使用明确的本次输出预算。 */
  readonly maxOutputTokens: number | null
  /** 是否支持本契约的工具提议与配对反馈；不能替代 ToolExecutor。 */
  readonly toolCalls: boolean
  /** 是否支持本契约的明文 reasoning；需要其他推理状态的路由须明确拒绝。 */
  readonly reasoning: boolean
}

/** 准备时固定的非秘密配置，与实际使用的适配器注册绑定。 */
export interface ModelConfigurationSnapshot {
  /** 复用本轮 Provider/配置版本/模型引用，不能在 execute 时改选默认模型。 */
  readonly model: ModelSelectionReference
  /** models 注册目录中的适配器身份，不是 SDK 对象。 */
  readonly adapterId: string
  /** 当前注册的不可变版本；替换和撤销不能悄悄将已准备调用转给新注册。 */
  readonly adapterRevision: string
  /** 准备时校验并固定的设置，保留明确省略语义；远端内部默认行为不因此可重放。 */
  readonly settings: ModelGenerationSettings
  /** 与同一注册和精确模型一起解析，不能从另一个目录快照拼接。 */
  readonly capabilities: ModelCapabilities
}

/** Core 分配的逻辑模型请求与尝试关联，不使用 RPC、Item 或 Provider 请求 ID。 */
export interface ModelCallIdentity {
  /** 同一固定逻辑请求的重试沿用此值；输入/语义改变应建立新请求。 */
  readonly modelRequestId: string
  /** 从 1 开始的安全整数；每次实际尝试由 Core 独立接纳、计量和监督。 */
  readonly attempt: number
  /** 压缩属于同一 Turn 的受监督辅助请求，不自行启动第二个 Agent Loop。 */
  readonly purpose:
    | {
        /** 普通 Loop step，step 从 1 开始，不随重试增加。 */
        readonly type: 'step'
        /** 所属 step 的正安全整数序号。 */
        readonly step: number
      }
    | {
        /** 辅助压缩与主 step 分开计量，仍共享上下文中的预算和取消。 */
        readonly type: 'compaction'
      }
}

/** 准备一个 attempt；允许能力/凭据解析 I/O，但不得在此发送生成请求。 */
export interface ModelPrepareRequest {
  /** 已接纳 Turn 的真实主体、预算、执行及资源作用域。 */
  readonly context: TurnExecutionContext
  /** 准备、最终快照、进展与用量使用同一组 Core 身份。 */
  readonly call: ModelCallIdentity
  /** Core 明确选择的模型，服务核对 Profile、固定版本与当前权限。 */
  readonly model: ModelSelectionReference
  /** 请求设置在准备时校验，非法/不支持的控制不能静默丢弃或放宽。 */
  readonly settings: ModelGenerationSettings
  /** 本 attempt 的独立取消；与 context.signal 任一触发都须停止本次准备/派发。 */
  readonly signal: AbortSignal
}

/** Core 在派发前保存的完整非秘密请求数据；不保存 signal、凭据或活动句柄。 */
export interface ModelRequestSnapshot {
  /** 必须与准备句柄捕获的逻辑请求、attempt 和用途完全一致。 */
  readonly call: ModelCallIdentity
  /** 必须与准备句柄发布的配置一致，不允许混入另一注册或临时覆盖设置。 */
  readonly configuration: ModelConfigurationSnapshot
  /** 稳定数据输入；Core 持久记录的值必须就是最终派发的值。 */
  readonly input: ModelInput
}

/** 一次 attempt 的累计用量，不是增量或整个 Turn 的汇总。 */
export interface ModelUsage {
  /** 输入总 token，包含缓存命中；未知为 null，不能补成 0。 */
  readonly inputTokens: number | null
  /** 输出总 token，包含 reasoning；未知为 null，不能补成 0。 */
  readonly outputTokens: number | null
  /** inputTokens 内的缓存读取子集，未知为 null，不能再次加到输入总量。 */
  readonly cacheReadInputTokens: number | null
  /** outputTokens 内的推理子集，未知为 null，不能再次加到输出总量。 */
  readonly reasoningOutputTokens: number | null
}

/** 复用已有错误摘要，只增加重试等待提示；它不授予重试权限或透传原始 Error。 */
export type ModelFailure = Readonly<TurnError> & {
  /** 服务端确认有效的非负安全整数毫秒或 null；是否重试由 Core 结合预算决定。 */
  readonly retryAfterMs: number | null
}

/** 单次模型请求的明确结果，completed 仅表示模型正常结束，不是 Turn 完成。 */
export type ModelResult = {
  /** 与本次流的块及增量完全一致；失败/取消保留已观察内容，不能派发其中工具。 */
  readonly response: ModelAssistantMessage
  /** 正常、失败或取消均保留已知用量，数值及子集关系仍须运行时校验。 */
  readonly usage: ModelUsage
  /** Provider 的诊断关联，未报告为 null；不能替代 Core 的 modelRequestId。 */
  readonly providerRequestId: string | null
} & (
  | {
      /** 仅明确的 Provider 正常结束；缺失完成消息或普通 EOF 不算完成。 */
      readonly status: 'completed'
      /** length/filter 仍可能是截断；只有 tool-calls 的完整提议可交给 Core 后续校验。 */
      readonly finishReason: 'stop' | 'tool-calls' | 'length' | 'content-filter'
      /** 正常结束不混入失败摘要。 */
      readonly error: null
    }
  | {
      /** 已识别的本次模型失败，不替代 Core 的最终 Turn 结算。 */
      readonly status: 'failed'
      /** 脱敏失败与等待提示，不能携带凭据、原始响应体或堆栈。 */
      readonly error: ModelFailure
      /** 失败不冒充 Provider 正常完成原因。 */
      readonly finishReason?: never
    }
  | {
      /** 本 attempt 因本地取消终止；不保证远端停止计算、停止计费或副作用回滚。 */
      readonly status: 'cancelled'
      /** 不从 AbortSignal.reason 原样构造公开错误。 */
      readonly error: null
      /** 取消不能混入正常完成原因。 */
      readonly finishReason?: never
    }
)

/** 闭合的本次调用进展，属于模型内部流，不是持久 envelope 或可展示 DriverEvent。 */
export type ModelEvent =
  | {
      /** 按 0 开始的连续序号打开一个块，每个序号只能开始一次。 */
      readonly type: 'part/started'
      /** 规范块位置，不使用 Provider 工具 call id 或 Thread seq。 */
      readonly index: number
      /** 首份稳定内容；工具 ID/名称先完整确定，参数文本随后只可追加。 */
      readonly part: ModelAssistantMessage['content'][number]
    }
  | {
      /** 追加已打开块的 text 或 argumentsText，不能修改工具 ID/名称或块种类。 */
      readonly type: 'part/delta'
      /** 先前已打开的块位置；交错增量仍按块位置重建最终内容。 */
      readonly index: number
      /** 非空原文；UTF-16 长度累积、安全整数及整个流的字节上限由运行时检查。 */
      readonly delta: string
    }
  | {
      /** 必须恰好一次并位于流尾；不能用迭代器返回值、异常或 EOF 代替。 */
      readonly type: 'settled'
      /** 完整结果；工具参数即使拼接完成也必须等本结果确认后才进入验证。 */
      readonly result: ModelResult
    }

/** 单个 attempt 的进展和本地退出屏障，不用于等待整个模型服务或其他请求。 */
export interface ModelRun {
  /**
   * 单消费者有界进展流；Core 持续消费，核对唯一 settled、块重建一致性及 EOF。
   * 迭代器提前 return 须触发本次本地取消/清理，不能将停止读取当作已经退出。
   */
  readonly events: AsyncIterable<ModelEvent>
  /**
   * 本次准备/执行所拥有的本地活动、连接和租约收尾后 fulfill；清理不明时 reject。
   * Core 同时消费 events 并监督此 Promise，不能先等退出而堵住有背压的流。
   * 它不证明远端计算已停、usage 精确或持久终态；读流错误/停止也不能替代它。
   */
  readonly finished: Promise<void>
}

/** 一次准备绑定一个 attempt 和注册，Core 是该句柄的 owner，不对插件公开执行能力。 */
export interface PreparedModelCall {
  /** 非秘密配置的稳定快照，供 Context 组装及 Core 记录最终请求。 */
  readonly configuration: ModelConfigurationSnapshot
  /**
   * 最多调用一次，包括同步失败；先核对 call/configuration 与捕获值及当前权限。
   * 不隐式重试、回退模型/注册或执行工具；一次 attempt 至多派发一次生成请求。
   * 跨等待前校验并物化稳定 JSON 数据，不得在落盘后重新读取可变别名或 getter。
   * 返回前抛错须收尾本次资源；返回后即使读流失败也须响应取消并结算 finished。
   */
  readonly execute: (request: ModelRequestSnapshot) => ModelRun
  /**
   * 幂等释放本句柄；未执行则撤销准备，执行中则取消并等待这次 finished。
   * 正常退出也须释放准备租约；不能关闭其他 attempt 或整个共享模型服务。
   */
  readonly dispose: () => Promise<void>
}

/** models 实现的窄端口；不接受服务容器，也不包含完整 Agent Loop 或目录管理 API。 */
export interface ModelService {
  /**
   * 在同一适配器注册下解析固定版本、设置、能力和凭据；不产生模型生成请求。
   * 已取消时不启动准备；准备失败/取消 reject，并收回尚未移交的本次资源。
   * 成功后两个 signal 继续约束该句柄，直至 dispose 或 finished，不在移交时解绑。
   * 准备/派发均须检查撤权；Core 负责 attempt/预算、请求持久记录和限时清理监督。
   */
  readonly prepare: (request: ModelPrepareRequest) => Promise<PreparedModelCall>
}
