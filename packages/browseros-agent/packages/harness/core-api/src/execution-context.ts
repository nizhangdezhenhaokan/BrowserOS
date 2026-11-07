/**
 * Harness 进程内执行上下文，只声明类型，不创建授权、预算或运行资源。
 * 可信入口负责构造上下文；类型与只读声明不能代替认证、授权和运行时校验。
 */

import type { PendingApproval } from '@browseros/harness-protocol/app/approval'
import type {
  InitializeResult,
  InitializeSession,
} from '@browseros/harness-protocol/app/initialize'
import type {
  ThreadItem,
  ToolCallItemPayload,
} from '@browseros/harness-protocol/app/item'
import type { ThreadOrigin } from '@browseros/harness-protocol/app/thread'
import type {
  Turn,
  TurnBudgetLimits,
} from '@browseros/harness-protocol/app/turn'

/** 可信主体，复用协议身份字段；内部任务也必须绑定明确的 Profile 与主体。 */
export type ExecutionPrincipal = Readonly<
  Pick<InitializeSession, 'profileId' | 'subjectId'>
>

/** 调用入口身份，由认证连接或可信内部服务提供，不接收客户端自选身份。 */
export type CallerContext = {
  /** 当前 Host 启动实例；旧实例的上下文须由运行时拒绝。 */
  readonly hostEpoch: InitializeResult['hostEpoch']
} & (
  | {
      /** 已认证且完成初始化的控制连接。 */
      readonly type: 'connection'
      /** 连接绑定的完整身份，重连后重新建立。 */
      readonly session: Readonly<InitializeSession>
    }
  | {
      /** 调度、委派等可信内部入口，不伪造连接身份。 */
      readonly type: 'internal'
      /** 内部服务代表的实际主体，不因内部调用自动获得额外权限。 */
      readonly principal: ExecutionPrincipal
    }
)

/** 授权范围的只读关联；它不是审批凭据、原生 grant 或可直接派发的许可。 */
export interface ExecutionAuthorization {
  /** 策略服务解析的范围引用，须核对其主体、执行和资源绑定。 */
  readonly scopeId: string
  /** 接纳时绑定的策略版本；决定审批和实际派发前仍须检查当前策略。 */
  readonly policyRevision: PendingApproval['policyRevision']
  /** 有效只读约束；false 仍须经过逐次工具与资源授权。 */
  readonly readOnly: boolean
}

/**
 * 已解析的预算上限，复用协议的全部预算字段并要求显式给值。
 * null 表示本层未设置该项上限，其他层配额仍有效；不在此定义默认额度。
 */
export type ExecutionBudgetLimits = {
  readonly [TLimit in keyof TurnBudgetLimits]-?:
    | Required<TurnBudgetLimits>[TLimit]
    | null
}

/** 有效预算与权威账本的关联，不包含可由 Driver 自行修改的用量计数。 */
export interface ExecutionBudget {
  /** 运行时预算账本引用；本地子委派沿用根任务账本，不能通过新建账户重置额度。 */
  readonly accountId: string
  /** 服务端、Agent 和调用请求求交后的上限；子执行还受父剩余额度约束。 */
  readonly limits: ExecutionBudgetLimits
}

/** 受控资源的非秘密定位引用，具体含义和访问检查属于对应领域服务。 */
export interface ExecutionResourceReference {
  /** 对应资源解析器的命名空间，不在接口包中枚举具体平台后端。 */
  readonly namespace: string
  /** 不透明资源身份；不能把本地路径、凭据或原生授权 token 填入此字段。 */
  readonly resourceId: string
}

/** 本次执行的资源作用域；作用域拥有本次取得的租约与清理登记。 */
export interface ExecutionResources {
  /** 运行时资源所有者的作用域引用，不是授权范围或 OS 沙箱。 */
  readonly scopeId: string
  /** 已解析工作区引用；无需工作区时为 null，路径由文件服务解析。 */
  readonly workspace: ExecutionResourceReference | null
  /** 其他可供本次执行解析的资源引用，引用存在不代表已获访问授权。 */
  readonly references: readonly ExecutionResourceReference[]
}

/**
 * 通用执行上下文，也可用于没有用户 Thread 的外部工具调用。
 * 只传递 signal；取消控制器、资源释放句柄和具体服务实例由运行 owner 持有。
 */
export interface ExecutionContext {
  /** 当前执行所属 Host 实例，不随 Client 重连改变。 */
  readonly hostEpoch: InitializeResult['hostEpoch']
  /** 可信入口绑定的实际主体，不能从普通业务参数构造。 */
  readonly principal: ExecutionPrincipal
  /** 接纳后固定的最大授权范围关联，撤权和有效性仍由执行点检查。 */
  readonly authorization: ExecutionAuthorization
  /** 已解析预算及共享账本关联，预留、扣减和归还由运行时负责。 */
  readonly budget: ExecutionBudget
  /** 执行级取消信号；已接纳 Turn 不绑定请求或订阅的断开信号。 */
  readonly signal: AbortSignal
  /** Unix 毫秒安全整数；运行时按 timeout 与父时限收紧，无适用时限时为 null。 */
  readonly deadlineAt: number | null
  /** 本次执行的资源引用与清理 ownership，不能提供绕过 Executor 的执行能力。 */
  readonly resources: ExecutionResources
}

/** 持久 Thread/Turn 定位与本次 Agent 实例；不复用 RPC、Item 或 ACP session 身份。 */
export type TurnExecutionIdentity = Readonly<
  Pick<Turn, 'threadId' | 'turnId'>
> & {
  /** 本次运行实例身份；实例重建不改变已有持久 Thread/Turn 的含义。 */
  readonly agentInstanceId: string
}

/**
 * 根执行或真实的直接父委派关联，复用协议的来源判别字段和已有引用。
 * 子执行身份位于 execution；同 Profile、父子独立及单层串行限制由运行时检查。
 */
export type TurnExecutionLineage =
  | Readonly<Extract<ThreadOrigin, { type: 'root' }>>
  | (Readonly<Extract<ThreadOrigin, { type: 'delegation' }>> & {
      /** 委派发起时的实际父 Turn，不以当前活跃 Turn 替代。 */
      readonly parentTurnId: Turn['turnId']
      /** 父委派工具的展示 Item，与工具调用身份分别保存。 */
      readonly parentItemId: ThreadItem['itemId']
      /** 父工具实际调用身份，用于委派去重和结果关联。 */
      readonly parentInvocationId: ToolCallItemPayload['invocationId']
    })

/** 已持久接纳的 Turn 上下文，由 TurnController 构造并交给选定 Driver。 */
export interface TurnExecutionContext extends ExecutionContext {
  /** 当前实际执行定位，Profile 与主体来自 principal。 */
  readonly execution: TurnExecutionIdentity
  /** 服务端确认的来源与父执行关联，不能由公共 thread/create 参数指定。 */
  readonly lineage: TurnExecutionLineage
}
