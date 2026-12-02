/**
 * Core 的尽力观察端口，只传递受控关联和诊断，不承担事实持久化或执行授权。
 * 本文件只声明类型；白名单/脱敏、采样、有界队列与 SDK 接线由 Host 适配器实现。
 */

import type { DriverKind } from '@browseros/harness-protocol/app/capabilities'
import type {
  DiagnosticOperation,
  DiagnosticsReadParams,
  DiagnosticsReadResult,
} from '@browseros/harness-protocol/app/diagnostics'
import type { ItemError } from '@browseros/harness-protocol/app/item'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import type { HarnessEventEnvelope } from '@browseros/harness-protocol/events/envelope'
import type {
  ExecutionContext,
  ExecutionPrincipal,
  TurnExecutionContext,
} from '../execution-context'
import type { ModelCallIdentity } from './model'
import type {
  ToolInvocationIntent,
  ToolInvocationOrigin,
} from './tool-executor'

/** 固定的观察操作目录，动态工具名、模型名、路径或执行 ID 不能变成操作名称。 */
export type ObservationOperation = DiagnosticOperation

/** 仅用于追踪关联的无秘密引用；格式、来源可信度和跨进程传播由边界适配器核对。 */
export interface TraceReference {
  /** 非全零的 32 位小写十六进制追踪 ID，不是 invocationId 或授权凭据。 */
  readonly traceId: string
  /** 非全零的 16 位小写十六进制 span ID，每个本地 span 独立分配。 */
  readonly spanId: string
  /** 采样标记不是导出成功或日志完整性的证明。 */
  readonly sampled: boolean
}

/** 从实际 Turn 投影最少身份，不将授权、预算、signal 或资源句柄送入观察管线。 */
type TurnTraceIdentity = Readonly<
  Pick<TurnExecutionContext, 'principal' | 'execution' | 'lineage'>
>

/** 显式传递的关联联合，Host/Thread、模型 attempt 与独立工具来源分别表达。 */
export type TraceContext = {
  /** 当前 Host 实例，只作受控 trace/log 关联，不作为 metrics 标签。 */
  readonly hostEpoch: ExecutionContext['hostEpoch']
  /** 当前父 span；关闭追踪或尚未开始时为 null，不从环境隐式继承无关 span。 */
  readonly span: TraceReference | null
} & (
  | {
      /** 尚无认证主体的 Host 诊断，不要求伪造 Profile 或 Turn。 */
      readonly scope: 'host'
    }
  | {
      /** 已绑定主体、尚无 Thread 的诊断。 */
      readonly scope: 'profile'
      /** 身份由可信入口捕获，外部 trace context 不能选择主体。 */
      readonly principal: ExecutionPrincipal
    }
  | {
      /** Thread 接纳/读取等尚未获得 Turn 的操作。 */
      readonly scope: 'thread'
      /** 实际主体和 Thread 归属仍须运行时核对。 */
      readonly principal: ExecutionPrincipal
      /** 复用持久 Thread 身份，不用 RPC ID 替代。 */
      readonly threadId: Thread['threadId']
    }
  | (TurnTraceIdentity & {
      /** 当前真实 Turn 及父子委派关联。 */
      readonly scope: 'turn'
    })
  | (TurnTraceIdentity & {
      /** 单次模型 attempt，包含普通 step 或辅助压缩的真实用途。 */
      readonly scope: 'model'
      /** 复用完整模型调用身份，不虚构远端内部步骤。 */
      readonly call: ModelCallIdentity
    })
  | {
      /** 单次实际工具，独立 MCP 通过 origin 保留自己的审计来源。 */
      readonly scope: 'tool'
      /** 本次实际主体，不借用用户交互执行的身份。 */
      readonly principal: ExecutionPrincipal
      /** 实际调用 ID，不用展示 Item、RPC 或模型 call ID 替代。 */
      readonly invocationId: ToolInvocationIntent['invocationId']
      /** 复用三类真实来源，Turn/委派/模型关联只在对应分支存在。 */
      readonly origin: ToolInvocationOrigin
    }
)

/** 观察到的操作结局，不是 Turn/工具状态迁移，也不证明副作用已回滚。 */
export type ObservationOutcome = 'ok' | 'error' | 'cancelled' | 'indeterminate'

/** 仅确认本地观察队列接纳或丢弃，queued 不代表已写盘、已导出或业务已提交。 */
export type ObservationDelivery =
  | {
      /** 适配器接纳一个有限的稳定观察记录。 */
      readonly status: 'queued'
    }
  | {
      /** 丢弃只降低观测能力，不触发模型/工具重试或修改执行结果。 */
      readonly status: 'dropped'
      /** 必须计入适当丢弃/采样统计，不能递归写同一个失败 sink。 */
      readonly reason:
        | 'disabled'
        | 'sampled-out'
        | 'capacity'
        | 'invalid'
        | 'closed'
        | 'sink-unavailable'
    }

/** span 收尾的最少观察，成功不带错误，未知不能自动归为失败。 */
export type TraceSpanEnd =
  | {
      /** 已知正常完成的观察。 */
      readonly outcome: Extract<ObservationOutcome, 'ok'>
      /** 正常结果没有错误。 */
      readonly error: null
    }
  | {
      /** 已识别的操作错误。 */
      readonly outcome: Extract<ObservationOutcome, 'error'>
      /** 仅接受脱敏/有界摘要，不收原始 Error、堆栈或响应体。 */
      readonly error: Readonly<ItemError>
    }
  | {
      /** 保留取消观察，不推导远端停止或回滚。 */
      readonly outcome: Extract<ObservationOutcome, 'cancelled'>
      /** 没有安全摘要时为 null，不能直接复制 AbortSignal.reason。 */
      readonly error: Readonly<ItemError> | null
    }
  | {
      /** 结果未知独立成分支，不能自动改为错误或确认取消。 */
      readonly outcome: Extract<ObservationOutcome, 'indeterminate'>
      /** 保留可安全报告的摘要，没有摘要不伪造错误。 */
      readonly error: Readonly<ItemError> | null
    }

/** 单个观察 span 的 owner 句柄，不拥有被观察的 Turn、工具或资源。 */
export interface TraceSpan {
  /** 保留原业务关联，只将当前 span 替换为本适配器创建的引用。 */
  readonly context: TraceContext & { readonly span: TraceReference }
  /**
   * 同步、有界地收尾并投递，适配器以本地单调时钟计算耗时，不等待 exporter。
   * 首次 end 即释放本 span，重复 end 返回 closed 丢弃，不重复记录操作结果或执行业务。
   */
  readonly end: (result: TraceSpanEnd) => ObservationDelivery
}

/** 启动追踪只接受固定操作与显式父关联，links 不携带 baggage、headers 或任意属性。 */
export interface TraceSpanStart {
  /** 调用点明确选择的有限操作名称。 */
  readonly operation: ObservationOperation
  /** 当前关联；span 为父引用，空引用表示新 trace，不隐式读取全局活动上下文。 */
  readonly context: TraceContext
  /** 有界的因果/父子链接，不因链接存在就取得另一执行的权限。 */
  readonly links: readonly TraceReference[]
}

/** 同步尽力追踪端口；返回 null 表示关闭、采样或容量/适配器不可用，并记录缺口。 */
export interface Tracer {
  /** 不等待网络/磁盘；活动 span 数和 links 有界，失败不阻止业务继续。 */
  readonly start: (request: TraceSpanStart) => TraceSpan | null
}

/** 同形状耗时名称分别生成联合成员，允许按任一具体名称提取完整分支。 */
type LatencyMetricName =
  | 'model.first-output.duration'
  | 'approval.wait.duration'
  | 'turn.cancel.duration'

/** 固定指标及其单位/种类/低基数标签；不接收 TraceContext 或任意标签字典。 */
export type MetricSample = {
  /** 有限非负数；计数器/数量须为安全整数，未知用量不补成 0。 */
  readonly value: number
} & (
  | {
      /** 模型、工具、持久化和其他固定操作的本地可见耗时。 */
      readonly name: 'operation.duration'
      /** 耗时分布，不是累计计数器。 */
      readonly kind: 'histogram'
      /** 全部耗时统一毫秒，可保留有限小数。 */
      readonly unit: 'ms'
      /** 只用固定操作和观察结局分组。 */
      readonly labels: Readonly<{
        operation: ObservationOperation
        outcome: ObservationOutcome
      }>
    }
  | {
      [TName in LatencyMetricName]: {
        /** 首个输出、审批等待或取消收尾的具体耗时，不虚构远端阶段。 */
        readonly name: TName
        /** 耗时分布。 */
        readonly kind: 'histogram'
        /** 耗时统一毫秒。 */
        readonly unit: 'ms'
        /** 固定结局，不添加 Profile/Thread/模型名称。 */
        readonly labels: Readonly<{ outcome: ObservationOutcome }>
      }
    }[LatencyMetricName]
  | {
      /** 从已结算用量投影的观测计数，不作为预算或计费账本。 */
      readonly name: 'model.tokens'
      /** 每份 attempt 结算至多计一次已知总数，不能累加多次累计快照。 */
      readonly kind: 'counter'
      /** token 数，缓存/推理子集不能再加一次。 */
      readonly unit: 'tokens'
      /** 仅区分输入和输出，不提供请求/Provider/模型 ID 标签。 */
      readonly labels: Readonly<{ direction: 'input' | 'output' }>
    }
  | {
      /** 当前 Host 按 Driver 汇总的活跃数量，不是增减指令。 */
      readonly name: 'turn.active'
      /** 绝对数量快照。 */
      readonly kind: 'gauge'
      /** Turn 数量。 */
      readonly unit: 'turns'
      /** 复用有限 Driver 枚举，不能用 agentInstanceId 区分。 */
      readonly labels: Readonly<{ driver: DriverKind }>
    }
  | {
      /** 接纳拒绝次数，原因聚合不包含原始参数或动态错误文本。 */
      readonly name: 'turn.admission.rejected'
      /** 单调累计的非负增量。 */
      readonly kind: 'counter'
      /** 被拒请求数量。 */
      readonly unit: 'requests'
      /** 有限原因目录，不把错误消息作为维度。 */
      readonly labels: Readonly<{
        reason: 'busy' | 'unauthorized' | 'invalid' | 'unavailable' | 'budget'
      }>
    }
  | {
      /** 事件投递背压次数，不替代 EventStore 或客户端应用水位。 */
      readonly name: 'events.backpressure'
      /** 非负增量。 */
      readonly kind: 'counter'
      /** 背压观察次数。 */
      readonly unit: 'events'
      /** 只报告有界的原因类别。 */
      readonly labels: Readonly<{ reason: 'queue-full' | 'consumer-slow' }>
    }
  | {
      /** 诊断丢弃的可选聚合投影，权威缺口统计由独立 readStats 返回。 */
      readonly name: 'observability.dropped'
      /** 非负增量，投递自身失败不能递归生成同类指标。 */
      readonly kind: 'counter'
      /** 逻辑观察记录数，不是 Thread 事件数或丢失 token 数。 */
      readonly unit: 'records'
      /** 仅按通道和有限丢弃原因聚合。 */
      readonly labels: Readonly<{
        channel: 'trace' | 'metric' | 'diagnostic'
        reason: 'capacity' | 'invalid' | 'closed' | 'sink-unavailable'
      }>
    }
)

/** 指标只作观察；实现须校验有限值、单位/种类、标签白名单及总序列数量上限。 */
export interface MetricRecorder {
  /** 同步有界入队，不能查询预算、持久化 usage 或等待 exporter。 */
  readonly record: (sample: MetricSample) => ObservationDelivery
}

/** 只引用已提交事件的最少元数据，不复制 payload，也不形成另一份事件事实。 */
export type DiagnosticEventReference = Readonly<
  Pick<
    HarnessEventEnvelope,
    'schemaVersion' | 'eventId' | 'profileId' | 'threadId' | 'seq'
  >
>

/** 结构化诊断的字段白名单，不允许原始 prompt、DOM、参数/结果、headers 或任意属性。 */
export interface DiagnosticRecord {
  /** 源观察的 Unix 毫秒安全整数，跨服务顺序仍取自事实日志而非此时间。 */
  readonly observedAt: number
  /** 诊断严重性不改变操作结果或控制流。 */
  readonly level: 'debug' | 'info' | 'warn' | 'error'
  /** 固定操作名称，动态定位信息只放受控关联。 */
  readonly operation: ObservationOperation
  /** 最少业务关联，不把整个 ExecutionContext 当日志元数据。 */
  readonly context: TraceContext
  /** 调用点的静态说明或已脱敏有界文本，不插入原始内容、URL、路径或凭据。 */
  readonly message: string
  /** 仅安全错误摘要；原始 Error、异常 reason 和堆栈不能直接传入。 */
  readonly error: Readonly<ItemError> | null
  /** 无对应已提交事实时为 null；不能把诊断排队成功当作事件提交。 */
  readonly event: DiagnosticEventReference | null
}

/** 尽力诊断入口；进队列前执行严格物化、白名单、脱敏及真实字节/数量检查。 */
export interface DiagnosticSink {
  /** 同步有界入队，失败或丢弃不能回滚事实、重试工具或阻塞 Turn。 */
  readonly emit: (record: DiagnosticRecord) => ObservationDelivery
}

/**
 * 注入 Core/领域服务的观察面，不授予关闭后端、读取日志或导出文件的能力。
 * 适配器先校验并稳定物化；隔离层兜底意外观察异常，不能把关键事务失败一并忽略。
 */
export interface Observability {
  /** 显式追踪，未配置时也要提供安全的关闭实现。 */
  readonly tracer: Tracer
  /** 固定低基数指标，无 Collector 时仍可运行 Core。 */
  readonly metrics: MetricRecorder
  /** 脱敏诊断投递，与权威持久化设施分开。 */
  readonly diagnostics: DiagnosticSink
}

/** 当前 owner 自启动以来的缺口快照，计数为非负安全整数，不从原 sink/指标反查。 */
export interface ObservabilityStats {
  /** 快照观察时间，不是 Thread seq 或投递确认水位。 */
  readonly observedAt: number
  /** 已知丢弃的逻辑记录数下界，含关闭/拒收/容量/适配器失败，不含采样排除。 */
  readonly droppedRecords: number
  /** 明确被采样排除的逻辑记录数下界，采样不能删除权威业务事实。 */
  readonly sampledOutRecords: number
  /** 后端覆盖不明、计数溢出或无法核实尾部时为 true，零计数不代表完整。 */
  readonly lossUnknown: boolean
}

/** 仅 Host owner 使用的收尾约束，不能直接沿用已取消的 Turn signal。 */
export interface ObservabilityDrainOptions {
  /** 独立的 Host 收尾取消，不反向取消业务执行。 */
  readonly signal: AbortSignal
  /** 明确的 Unix 毫秒安全整数期限，包含排队和整个 SDK flush/shutdown 等待。 */
  readonly deadlineAt: number
}

/** 本次收尾边界的本地处理结果；drained 不证明历史无丢弃或远端已耐久接收。 */
export type ObservabilityDrainResult = {
  /** 返回时的累计缺口，不能靠一次成功 flush 清零并宣称 trace 完整。 */
  readonly stats: ObservabilityStats
} & (
  | {
      /** 本次捕获边界内的队列/后端本地处理已结束，之后入队不在本次保证内。 */
      readonly status: 'drained'
      /** 本次边界内没有尚待本地处理的记录，丢弃另见 stats。 */
      readonly remainingRecords: 0
    }
  | {
      /** 到期/取消/失败后及时返回，不虚构已静止、已送达或清理完成。 */
      readonly status: 'incomplete'
      /** 整个收尾失败的有限原因，详细安全诊断不能递归写失败后端。 */
      readonly reason: 'deadline' | 'cancelled' | 'sink-unavailable'
      /** 本次边界的未完成记录数；无法确定为 null，不能补成 0。 */
      readonly remainingRecords: number | null
    }
)

/** 仅由已核对 Thread 的 Host 读取入口调用。 */
export type RecentDiagnosticsReader = (
  scope: Readonly<Pick<ExecutionContext, 'hostEpoch' | 'principal'>>,
  params: Readonly<DiagnosticsReadParams>,
) => DiagnosticsReadResult

/** 仅 boot/Host 持有的后端 owner，Core 只取得 observability 观察面。 */
export interface ObservabilityController {
  /** 向 Core 注入的窄观察面，不将本控制器本身交给普通消费者。 */
  readonly observability: Observability
  /** 同步读取有界累计统计，统计自身失败也不能递归依赖原 sink。 */
  readonly readStats: () => ObservabilityStats
  readonly readRecentDiagnostics?: RecentDiagnosticsReader
  /**
   * 捕获调用时已接纳记录的有限边界并在期限内处理，不等待后续持续生产的记录。
   * owner 串行化 flush/shutdown，防止 SDK 并发收尾丢尾；失败不影响关键事实提交。
   */
  readonly flush: (
    options: ObservabilityDrainOptions,
  ) => Promise<ObservabilityDrainResult>
  /**
   * Host 先完成必要事实提交；调用时停止新观察接纳，再限时排空，拒收计入独立统计。
   * 未收尾 span 只标记观察缺口并释放自身状态，不代替 Core 结算或取消业务。
   * 重复关闭不重开后端或重复导出；超时后仍观察后台 Promise，避免未处理 reject。
   * incomplete 不保证后台已退出；最终进程资源处置归 Host，不影响已确认业务结果。
   */
  readonly shutdown: (
    options: ObservabilityDrainOptions,
  ) => Promise<ObservabilityDrainResult>
}
