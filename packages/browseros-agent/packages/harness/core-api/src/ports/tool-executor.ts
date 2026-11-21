/**
 * Core 的统一工具调用契约，供内置 Loop、确定性任务与独立外部 MCP 调用复用。
 * 这里只声明类型；注册、强制策略/审批、事务、派发和资源清理由具体运行时实现。
 */

import type {
  ApprovalRespondResult,
  PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import type {
  ItemError,
  ThreadItem,
  ToolCallItemPayload,
  ToolInvocationStatus,
} from '@browseros/harness-protocol/app/item'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import type {
  CallerContext,
  ExecutionContext,
  ExecutionResourceReference,
  TurnExecutionContext,
  TurnExecutionIdentity,
  TurnExecutionLineage,
} from '../execution-context'
import type {
  ModelCallIdentity,
  ModelTextPart,
  ModelToolCallPart,
  ModelToolDefinition,
} from './model'

/** 只把参数/结果 JSON 数据递归改成只读，不转换函数、signal 或活动句柄。 */
type ReadonlyData<TData> = TData extends readonly (infer TItem)[]
  ? ReadonlyDataArray<TItem>
  : TData extends object
    ? { readonly [TKey in keyof TData]: ReadonlyData<TData[TKey]> }
    : TData

/** 延迟展开递归 JSON 数组，避免无限实例化。 */
interface ReadonlyDataArray<TItem> extends ReadonlyArray<ReadonlyData<TItem>> {}

/** 受信任工具策略使用的能力类别，不接受 MCP readOnlyHint 作为最终分类。 */
export type ToolEffect = 'read' | 'write' | 'external' | 'process'

/** Core 注册表解析的固定工具引用，不是执行函数或权限凭据。 */
export interface ToolRegistrationReference {
  /** 注册实例身份，撤销/重注册后不得悄悄把旧调用转交给新实例。 */
  readonly registrationId: string
  /** 本次固定的注册版本，不能在实际派发时改读最新实现。 */
  readonly revision: string
  /** 复用现有工具名称，兼容别名仍须解析并核对唯一注册。 */
  readonly toolName: ToolCallItemPayload['toolName']
}

/** Core 保存的纯数据描述，实际实现与 owner/disposer 留在注册表中。 */
export interface ToolDescriptor {
  /** 与调用和版本化模型工具描述绑定的固定引用。 */
  readonly reference: ToolRegistrationReference
  /** 工具命名空间，不作为任意服务查找路径。 */
  readonly namespace: string
  /** 注册 owner 的身份，卸载时由 owner 停止接纳并排空本注册的在途调用。 */
  readonly ownerId: string
  /** 注册可见范围；实际 Profile/主体/资源权限仍须逐次检查。 */
  readonly scopeId: string
  /** 工具输入/输出契约的正安全整数版本，独立于包、RPC 与事件版本。 */
  readonly schemaVersion: number
  /** 复用模型工具描述字段，不携带 SDK 或底层浏览器实现。 */
  readonly description: ModelToolDefinition['description']
  /** 复用纯 JSON Schema 类型，参数仍须在执行点校验和规范化。 */
  readonly inputSchema: ModelToolDefinition['inputSchema']
  /** 输出也有明确 Schema，派发后的校验失败不能证明工具没有副作用。 */
  readonly outputSchema: ModelToolDefinition['inputSchema']
  /** 工具可能具有的非空效果类别；聚合工具还须按真实 action/参数判定本次效果。 */
  readonly effects: readonly [ToolEffect, ...ToolEffect[]]
  /** 受信任能力目录中的要求标识，不是原生 grants、秘密或自动放行开关。 */
  readonly requiredCapabilities: readonly string[]
  /** 包含审批/排队等待的正安全整数毫秒上限，只能被有效预算和父期限收紧。 */
  readonly timeoutMs: number
  /** 额外串行组或 null；null 不取消 Thread 互斥、预算并发及适配器自身约束。 */
  readonly concurrencyKey: string | null
  /** 只描述执行边界是否支持按 invocationId 去重，不授予自动重试或跨重启保证。 */
  readonly idempotency: 'none' | 'invocation-keyed'
}

/** 持久来源关联，模型 call ID、实际 invocationId、Item ID 与外部审计身份分别管理。 */
export type ToolInvocationOrigin =
  | {
      /** 普通本地模型 step 的提议；辅助压缩不能借此执行工具。 */
      readonly source: 'model'
      /** 当前实际 Turn/Agent 实例，不能用父执行或 RPC ID 替代。 */
      readonly turn: TurnExecutionIdentity
      /** 保留真实父委派关联，须与执行上下文一致。 */
      readonly lineage: TurnExecutionLineage
      /** 原模型请求/attempt/step，不因工具执行而创建新模型调用身份。 */
      readonly call: ModelCallIdentity & {
        /** 工具请求只能来自普通 step。 */
        readonly purpose: Extract<
          ModelCallIdentity['purpose'],
          { type: 'step' }
        >
      }
      /** 与模型提议配对，但不作为实际执行去重键。 */
      readonly modelCallId: ModelToolCallPart['modelCallId']
      /** 对应本 Thread 的展示 Item，实际序号由 Core/Storage 分配。 */
      readonly itemId: ThreadItem['itemId']
    }
  | {
      /** 已接纳的内部确定性工具任务，不启动模型推理。 */
      readonly source: 'tool-task'
      /** 任务实际 Turn 与 Agent 实例。 */
      readonly turn: TurnExecutionIdentity
      /** 真实来源/父委派，不能用工具任务绕开祖先权限和预算。 */
      readonly lineage: TurnExecutionLineage
      /** 任务的展示 Item，与 invocationId 分开。 */
      readonly itemId: ThreadItem['itemId']
    }
  | {
      /** 无用户 Thread 的独立 MCP 调用，不借用交互 Agent 的活动租约。 */
      readonly source: 'external-mcp'
      /** 已认证 MCP 入口绑定的调用方身份，不从工具参数自选。 */
      readonly clientId: string
      /** Core/入口分配的持久审计关联，不拿连接请求 ID 充当幂等键。 */
      readonly auditId: string
    }

/** 本次调用的完整容量上限，可信 Core 解析后给出，不能由模型或外部 MCP 自选。 */
export interface ToolExecutionLimits {
  /** 真实参数紧凑 JSON 的 UTF-8 字节上限，规范化/变换后仍须重新检查。 */
  readonly maxArgumentsBytes: number
  /** 完整 ToolOutput 紧凑 JSON 的 UTF-8 字节上限，包含值、模型文本及全部元数据。 */
  readonly maxResultBytes: number
  /** modelContent 数组紧凑 JSON 的 UTF-8 字节上限，含包装，不只数 text.length。 */
  readonly maxModelContentBytes: number
  /** 返回 artifact 引用数量上限；实际 artifact 字节仍受共享预算与领域服务约束。 */
  readonly maxArtifacts: number
  /** 已观察资源变化的数量上限，不允许靠丢失变化事实来伪称完整覆盖。 */
  readonly maxResourceEffects: number
}

/** 三种入口的上下文配对；独立 MCP 不能通过结构兼容借入一个活动 Turn。 */
type ToolContextMap = {
  model: TurnExecutionContext
  'tool-task': TurnExecutionContext
  'external-mcp': ExecutionContext & {
    /** 独立入口不伪造或借用 Turn 身份。 */
    readonly execution?: never
    /** 独立入口不伪造委派祖先。 */
    readonly lineage?: never
  }
}

/** 可信调用者提供的数据，按顶层 source 收窄完整请求，不接受授权决定或执行函数。 */
export type ToolExecutionRequest<
  TSource extends
    ToolInvocationOrigin['source'] = ToolInvocationOrigin['source'],
> = {
  [TOrigin in TSource]: Extract<ToolInvocationOrigin, { source: TOrigin }> & {
    /** Core 分配的真实持久调用身份，同一 ID 不能成为再次派发的入口。 */
    readonly invocationId: ToolCallItemPayload['invocationId']
    /** 与来源配对的实际执行上下文，不能从普通工具参数选择主体或 Profile。 */
    readonly context: ToolContextMap[TOrigin]
    /** 可信注册表捕获的固定版本，执行点仍须核对当前有效性。 */
    readonly tool: ToolRegistrationReference
    /** 已解析的真实 JSON 数据；仍不是已通过工具 Schema 的参数或授权。 */
    readonly arguments: ReadonlyData<JsonValue>
    /** 本 invocation 的独立取消；与 context.signal 任一取消都停止本次新派发。 */
    readonly signal: AbortSignal
    /** Unix 毫秒安全整数，由 Core 解析且只能被上下文/注册超时进一步收紧。 */
    readonly deadlineAt: number
    /** 完整输入/输出容量限制，不通过放宽请求重试同一调用。 */
    readonly limits: ToolExecutionLimits
  }
}[TSource]

/** 参数变换后由受信任管线形成的持久 intent，策略和审批绑定这份稳定内容。 */
export interface ToolInvocationIntent {
  /** 与来源、授权、派发和结果始终使用同一实际调用身份。 */
  readonly invocationId: ToolCallItemPayload['invocationId']
  /** 本份 intent 的不可变版本，参数/目标变化须建立新版本并重新判定。 */
  readonly revision: string
  /** 捕获真实来源，不允许 Hook 替换调用身份或委派关联。 */
  readonly origin: ToolInvocationOrigin
  /** 保存非秘密上下文，不持久化 AbortSignal、控制器或活动资源句柄。 */
  readonly context: Readonly<
    Pick<
      ExecutionContext,
      | 'hostEpoch'
      | 'principal'
      | 'authorization'
      | 'budget'
      | 'resources'
      | 'deadlineAt'
    >
  >
  /** 本次使用的完整固定描述，撤销后也不能改写历史 Schema/版本。 */
  readonly descriptor: ToolDescriptor
  /** 最终规范化参数，落盘、摘要、授权和实际派发必须是同一份数据。 */
  readonly arguments: ReadonlyData<JsonValue>
  /** 复用公共绑定摘要类型，计算规则随规范化/Schema 版本固定，非调用者自报。 */
  readonly argumentsDigest: ToolCallItemPayload['argumentsDigest']
  /** 按本次 action/参数解析的非空效果，不能直接信任 MCP hints 或模型声明。 */
  readonly effects: readonly [ToolEffect, ...ToolEffect[]]
  /** 实际目标资源引用，仍须由资源所有者/原生网关在操作点授权。 */
  readonly resources: readonly ExecutionResourceReference[]
  /** 包含审批等待的有效截止时间，不得放宽注册、上下文或父期限。 */
  readonly deadlineAt: number
  /** 最终有效容量限制，不因参数变换或回退而增加。 */
  readonly limits: ToolExecutionLimits
}

/** 一次审批消费的历史记录，不是客户端决定凭据本身，也不是可转交的执行 grant。 */
export interface ToolApprovalConsumption {
  /** 消费记录身份，唯一性和一次性消费由 Core/Storage 事务保证。 */
  readonly consumptionId: string
  /** 复用原提交凭据，仅允许 approve_once；其归属、有效期及原绑定仍须查询核对。 */
  readonly decision: Readonly<ApprovalRespondResult> & {
    /** reject 不能成为已消费的批准。 */
    readonly decision: Extract<
      ApprovalRespondResult['decision'],
      'approve_once'
    >
  }
  /** 绑定实际最终 intent，而非仅绑定工具名称或展示摘要。 */
  readonly intentRevision: ToolInvocationIntent['revision']
  /** Unix 毫秒安全整数；必须在有效期及本次截止时间内。 */
  readonly consumedAt: number
}

/** 已持久记录的派发授权关联，不能仅凭这个普通对象跳过执行边界最终检查。 */
export interface ToolDispatchAuthorization {
  /** Core 授权记录身份，不是 bearer token。 */
  readonly authorizationId: string
  /** 与实际调用身份完全匹配。 */
  readonly invocationId: ToolCallItemPayload['invocationId']
  /** 对应同一最终 intent 的版本。 */
  readonly intentRevision: ToolInvocationIntent['revision']
  /** 本次实际判定的当前策略版本，可晚于上下文接纳时版本。 */
  readonly policyRevision: PendingApproval['policyRevision']
  /** 当前授权范围关联，不扩大 ExecutionContext 捕获的最大范围。 */
  readonly scopeId: ExecutionContext['authorization']['scopeId']
  /** 实际授权决定时间，使用 Unix 毫秒安全整数。 */
  readonly authorizedAt: number
  /** null 仅表示当前策略无需人工审批；不能解释为允许复用会话批准。 */
  readonly approval: ToolApprovalConsumption | null
}

/** 已观察的受控资源变化，不是要求再次执行的命令或任意 UI effects 回调。 */
export interface ToolResourceEffect {
  /** 对应领域服务拥有的资源身份。 */
  readonly resource: ExecutionResourceReference
  /** 已观察变化，记录失败/取消时已发生的变化也不能丢失。 */
  readonly operation: 'created' | 'updated' | 'deleted'
}

/** 适配器可观察范围内的效果覆盖，不宣称覆盖不可见远端活动或所有外部副作用。 */
export interface ToolEffects {
  /** complete 仅针对本适配器声明的可观察范围；空数组不证明没有副作用。 */
  readonly coverage: 'complete' | 'partial' | 'unknown'
  /** 有界的已知变化；丢弃或裁剪后不能继续声称完整覆盖。 */
  readonly resources: readonly ToolResourceEffect[]
}

/** 工具真实结构化输出及其模型投影，不用公共 resultSummary 代替完整数据。 */
export interface ToolOutput {
  /** 通过严格 JSON 与 outputSchema 校验的完整值，JSON null 也是合法成功值。 */
  readonly value: ReadonlyData<JsonValue>
  /** 按明确策略生成的有界模型文本，可裁剪但不能冒充完整原始输出。 */
  readonly modelContent: readonly ModelTextPart[]
  /** 复用公共 artifact 身份类型，实际访问与字节预算由对应服务检查。 */
  readonly artifactIds: readonly ToolCallItemPayload['artifactIds'][number][]
  /** 本地委派保留真实子身份；详细摘要/未决事项由相应工具 outputSchema 约束。 */
  readonly delegation: ReadonlyData<
    NonNullable<ToolCallItemPayload['delegation']>
  > | null
  /** 即使请求失败/取消，已经观察到的资源变化仍须保留。 */
  readonly effects: ToolEffects
}

/** 已确认是否派发的失败/取消载荷，派发前不能伪造工具输出。 */
type KnownDispatch =
  | { readonly dispatch: 'not-dispatched'; readonly output: null }
  | { readonly dispatch: 'dispatched'; readonly output: ToolOutput | null }

/** 实际操作的观察结果，独立于该观察是否已经成功落库。 */
export type ToolInvocationOutcome =
  | {
      /** 已确认成功，不能因稍后取消或观察者失败被改报为失败。 */
      readonly status: Extract<ToolInvocationStatus, 'succeeded'>
      /** 成功必须对应已进入执行边界的实际调用。 */
      readonly dispatch: 'dispatched'
      /** 完整稳定输出，不用缺失值代表成功。 */
      readonly output: ToolOutput
      /** 与公共工具成功错误约定一致。 */
      readonly error: null
    }
  | (KnownDispatch &
      (
        | {
            /** 明确验证/权限拒绝或已确认工具失败，不包括发送后结果未知。 */
            readonly status: Extract<ToolInvocationStatus, 'failed'>
            /** 复用脱敏错误摘要；不授予自动重做副作用的权限。 */
            readonly error: Readonly<ItemError>
          }
        | {
            /** 派发前取消，或执行边界已权威确认本次取消；不代表副作用回滚。 */
            readonly status: Extract<ToolInvocationStatus, 'cancelled'>
            /** 复用公共取消错误约定，不原样暴露 AbortSignal.reason。 */
            readonly error: null
          }
      ))
  | {
      /** 已派发或不能确认是否发出的结果未知，必须保留待核对状态。 */
      readonly status: Extract<ToolInvocationStatus, 'indeterminate'>
      /** 未到执行边界时可以确认未派发；未知窗口不能冒充已确认失败。 */
      readonly dispatch: 'dispatched' | 'unknown'
      /** 已观察的部分输出；不代表最终结果或远端已停止。 */
      readonly output: ToolOutput | null
      /** 必须说明未知原因，但不能据此自动重复调用。 */
      readonly error: Readonly<ItemError>
    }

/** 将每种终态与实际派发位置关联，便于按顶层 status/dispatch 收窄完整快照。 */
type SettledSnapshot<
  TOutcome extends ToolInvocationOutcome = ToolInvocationOutcome,
> = TOutcome extends { dispatch: 'not-dispatched' }
  ? TOutcome & {
      readonly intent: ToolInvocationIntent | null
      readonly authorization: ToolDispatchAuthorization | null
    }
  : TOutcome & {
      readonly intent: ToolInvocationIntent
      readonly authorization: ToolDispatchAuthorization
    }

/** 分别保留已授权/已派发分支，支持按单一状态提取完整快照类型。 */
type ActiveAuthorizedSnapshot = {
  [TStatus in Extract<ToolInvocationStatus, 'authorized' | 'dispatched'>]: {
    /** 授权完成不等于已发出，进入派发窗口也不保证远端已接收。 */
    readonly status: TStatus
    /** 进入这两个阶段前必须已有完整稳定 intent。 */
    readonly intent: ToolInvocationIntent
    /** 已提交的授权与所需的一次性消费，边界处仍须最终检查。 */
    readonly authorization: ToolDispatchAuthorization
  }
}[Extract<ToolInvocationStatus, 'authorized' | 'dispatched'>]

/** Core 权威账本的已提交快照，查询或回放此数据不会重新派发工具。 */
export type ToolInvocationSnapshot = {
  /** 真实调用身份，与 intent/来源/授权中的身份仍须核对。 */
  readonly invocationId: ToolCallItemPayload['invocationId']
  /** 保留实际原 Turn 或独立 MCP 来源，不能用当前活跃执行替换。 */
  readonly origin: ToolInvocationOrigin
  /** 已解析请求的固定注册引用，拒绝路径也保留原目标。 */
  readonly tool: ToolRegistrationReference
  /** 账本快照的不可变版本，不是 Thread seq 或数组下标。 */
  readonly revision: string
  /** Core 接纳该调用的 Unix 毫秒安全整数时间。 */
  readonly requestedAt: number
  /** 本快照提交的时间，不作为全局递增时钟。 */
  readonly updatedAt: number
} & (
  | {
      /** 已接纳、尚未获准派发。 */
      readonly status: Extract<ToolInvocationStatus, 'prepared'>
      /** 验证完成前可以没有完整 intent，不能因此派发。 */
      readonly intent: ToolInvocationIntent | null
      /** 没有已提交的派发授权。 */
      readonly authorization: null
    }
  | ActiveAuthorizedSnapshot
  | SettledSnapshot
)

/** 按真实派发位置保留提交未确认的证据，outcome 缺失也不能抹去已跨过的执行边界。 */
type UnconfirmedObservation = {
  [TDispatch in ToolInvocationOutcome['dispatch']]: {
    /** 顶层位置供 Core 直接收窄；非空观察的 dispatch 必须与此字段一致。 */
    readonly dispatch: TDispatch
    /** 规范观察无法形成时为 null，不表示未派发或获准重做。 */
    readonly outcome:
      | (ToolInvocationOutcome & { readonly dispatch: TDispatch })
      | null
  } & (TDispatch extends 'not-dispatched'
    ? {
        /** 仅确认未派发的准备失败允许尚无完整 intent。 */
        readonly intent: ToolInvocationIntent | null
        /** 未派发时可以没有完整授权，已知关联也不能丢弃或用于再次消费。 */
        readonly authorization: ToolDispatchAuthorization | null
      }
    : {
        /** 已派发/发送窗口未知，即使没有规范观察也必须保留完整参数与目标。 */
        readonly intent: ToolInvocationIntent
        /** 保留原派发授权及一次消费关联，不以提交未知为由重发或重新批准。 */
        readonly authorization: ToolDispatchAuthorization
      })
}[ToolInvocationOutcome['dispatch']]

/** 操作结果与持久化结果分别表达，提交失败/未知不能被误报为工具已失败或可重试。 */
export type ToolExecutionResult =
  | {
      /** 只有确认结果记录提交后才可返回 recorded。 */
      readonly status: 'recorded'
      /** 权威工具终态；活跃态不能伪装成已结算。 */
      readonly snapshot: Extract<
        ToolInvocationSnapshot,
        { status: ToolInvocationOutcome['status'] }
      >
    }
  | ({
      /** 尚未确认结果记录提交；即使观察到成功，也必须按同一身份核对账本。 */
      readonly status: 'unconfirmed'
      /** 原调用身份，不为补写结果创建新调用。 */
      readonly invocationId: ToolCallItemPayload['invocationId']
      /** 原真实来源，便于核对和隔离，不能当作新的命令。 */
      readonly origin: ToolInvocationOrigin
      /** 原固定工具引用，不静默转给新注册重做。 */
      readonly tool: ToolRegistrationReference
      /** 有界脱敏诊断，不能携带原始数据库/Provider 异常。 */
      readonly error: Readonly<ItemError>
      /** 无法形成完整输出时，交付原边界观察及已通过容量校验的效果。 */
      readonly partialObservation?: Readonly<{
        readonly observedStatus: ToolInvocationOutcome['status']
        readonly effects: ToolEffects | null
        readonly error: Readonly<ItemError>
      }>
    } & UnconfirmedObservation)

/** 本 invocation 的封闭进展，持久事件、订阅广播与观察者执行由 Core 另行负责。 */
export type ToolExecutionEvent =
  | {
      /** 仅在对应账本记录提交后报告，不能用来抢先发布未提交 intent。 */
      readonly type: 'snapshot'
      /** 活跃阶段快照，终态统一由 settled 报告。 */
      readonly snapshot: Extract<
        ToolInvocationSnapshot,
        { status: 'prepared' | 'authorized' | 'dispatched' }
      >
    }
  | {
      /** 已提交的待决审批；独立 MCP 无 Thread 时不能伪造审批或等待不可用通道。 */
      readonly type: 'approval-required'
      /** 复用公共审批数据；决定记录、消费与实际派发仍是不同步骤。 */
      readonly approval: Readonly<PendingApproval>
    }
  | {
      /** 恰好一次且位于流尾，普通 EOF/异常/iterator 返回值不等于已结算。 */
      readonly type: 'settled'
      /** 明确区分已记录终态与提交未确认，不改变实际操作观察。 */
      readonly result: ToolExecutionResult
    }

/** 单个调用的事件与本地退出屏障，不用于关闭整个 Executor 或其他调用。 */
export interface ToolRun {
  /** Core 单消费者持续读取的有界流；提前 return 须触发本次取消/清理，不能直接释放槽位。 */
  readonly events: AsyncIterable<ToolExecutionEvent>
  /**
   * 本次不再派发、拥有的本地活动/租约已收尾后 fulfill；清理不明时 reject。
   * Core 须同时消费流并监督此 Promise，避免背压死锁；结果提交与本地退出分别确认。
   * 本地已观察的证据无法完成移交时 reject，原 owner 须保留拒绝携带的证据。
   * 它不证明远端停止、副作用回滚、结果落库或其他 invocation 已退出。
   */
  readonly finished: Promise<void>
}

/** 独立只读核对入口，取消信号不借用已取消 Turn 的执行信号。 */
export interface ToolInvocationReadRequest {
  /** 已认证连接或可信内部调用者，查询仍须验证实际主体/Profile/原调用访问权。 */
  readonly caller: CallerContext
  /** 需要核对的真实调用，不用工具名或模型 call ID 猜测。 */
  readonly invocationId: ToolCallItemPayload['invocationId']
  /** 只取消这次账本读取；不能中断工具或恢复旧 Turn。 */
  readonly signal: AbortSignal
}

/** Core 实现的统一执行门面，内部显式调用强制 Policy/Approval 与注册/存储服务。 */
export interface ToolExecutor {
  /**
   * 接纳后返回本次句柄，不代表 intent/授权已经提交；提交确认前绝不越过执行边界。
   * 稳定参数、重判策略、消费审批、持久 intent/授权后才派发；边界处仍须最终授权。
   * 同 invocationId 不重复接纳/派发，重复 execute 明确拒绝，调用者使用 read 核对。
   * 返回句柄后才确认重复时，由事件流交付接纳错误，finished 继续确认本地收尾。
   * 返回前抛错须回收本次资源且不影响已存在调用；返回后异常也须收尾并结算 finished。
   */
  readonly execute: (request: ToolExecutionRequest) => ToolRun
  /**
   * 只读当前已提交账本快照，不修复记录、不重发工具，也不自动联系远端执行边界。
   * null 只表示授权范围内未找到记录，不能据此证明没有副作用或允许重新 execute。
   * 旧 hostEpoch 的历史记录可在当前认证/授权下读取，但不能恢复旧 owner 执行资格。
   */
  readonly read: (
    request: ToolInvocationReadRequest,
  ) => Promise<ToolInvocationSnapshot | null>
}
