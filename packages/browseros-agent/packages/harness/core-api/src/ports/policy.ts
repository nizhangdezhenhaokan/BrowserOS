/**
 * 工具执行的强制策略端口，区分准备评估与持久授权后的派发前复核。
 * 这里只声明类型；策略读取、审批消费事务和资源点最终授权由各自 owner 实现。
 */

import type { PendingApproval } from '@browseros/harness-protocol/app/approval'
import type { ItemError } from '@browseros/harness-protocol/app/item'
import type {
  ToolDispatchAuthorization,
  ToolExecutionRequest,
  ToolInvocationIntent,
  ToolInvocationOrigin,
} from './tool-executor'

/** 尚未创建审批的脱敏展示与最晚有效时间，不包含审批身份、决定或授权凭据。 */
export type ToolPolicyApprovalRequirement = Readonly<
  Pick<
    PendingApproval,
    'reason' | 'argumentsSummary' | 'resourceScopeSummary' | 'expiresAt'
  >
>

/** 复用公共错误字段并封闭本端口的拒绝原因，message 必须脱敏且有界。 */
export type ToolPolicyDenial = Readonly<ItemError> & {
  /** 拒绝不能通过缺少插件、异常降级或一次人工批准变成放行。 */
  readonly code:
    | 'invalid-context'
    | 'invalid-intent'
    | 'scope-unavailable'
    | 'tool-unavailable'
    | 'read-only'
    | 'capability-denied'
    | 'resource-denied'
    | 'policy-changed'
    | 'approval-invalid'
    | 'cancelled'
    | 'deadline-exceeded'
    | 'policy-unavailable'
}

/** 一次实际策略读取的关联记录；普通数据不构成原生 grant 或可复用的执行许可。 */
export interface ToolPolicyEvaluation {
  /** 明确评估所处阶段，准备结论不能结构兼容为派发复核结论。 */
  readonly phase: 'preparation' | 'dispatch'
  /** 服务分配的本次评估身份，派发复核使用新的身份，不复用旧缓存回执。 */
  readonly evaluationId: string
  /** 与完整不可变 intent 绑定的实际调用，不能用 RPC 或模型 call ID 替代。 */
  readonly invocationId: ToolInvocationIntent['invocationId']
  /** 指向整份稳定内容；运行时仍核对主体、来源、工具、参数、效果和目标等关联。 */
  readonly intentRevision: ToolInvocationIntent['revision']
  /** 本次查验的最大授权范围，不允许在派发时选择更宽的 scope。 */
  readonly scopeId: ToolDispatchAuthorization['scopeId']
  /** 实际读到的有效策略版本；无法确定版本时为 null，且只能返回拒绝。 */
  readonly policyRevision: PendingApproval['policyRevision'] | null
  /** Unix 毫秒安全整数，只表示本次检查时间，不建立跨服务的全局时序。 */
  readonly evaluatedAt: number
}

/** 可信 Executor 形成的完整请求，按真实来源配对实时上下文与规范 intent。 */
export type ToolPolicyEvaluationRequest<
  TSource extends
    ToolInvocationOrigin['source'] = ToolInvocationOrigin['source'],
> = {
  [TOrigin in TSource]: {
    /** 顶层判别字段须与 intent.origin 一致，不能给外部 MCP 借入用户 Turn。 */
    readonly source: TOrigin
    /** 复用已有来源/上下文配对；接纳时版本和 readOnly=false 都不能自动放行。 */
    readonly context: ToolExecutionRequest<TOrigin>['context']
    /** 所有参数变换后冻结的内容，效果/资源须来自可信 action 解析，而非 MCP hints。 */
    readonly intent: ToolInvocationIntent & {
      /** 保留模型 step、确定性任务或独立入口的真实审计关联。 */
      readonly origin: Extract<ToolInvocationOrigin, { source: TOrigin }>
    }
    /** 本 invocation 的取消，与 context.signal 和有效 deadline 同时约束本次检查。 */
    readonly signal: AbortSignal
  }
}[TSource]

/** 准备阶段只返回三种明确决定；allow 表示不需人工审批，尚未授权实际派发。 */
export type ToolPolicyDecision = ToolPolicyEvaluation & {
  /** 本次只完成准备评估。 */
  readonly phase: 'preparation'
} & (
    | {
        /** 当前策略允许继续准备，Core 仍须落盘 intent/authorization 并再次复核。 */
        readonly decision: 'allow'
        /** 成功评估必须读到明确策略版本，不能以未知版本放行。 */
        readonly policyRevision: PendingApproval['policyRevision']
        /** null 仅表示本次策略不要求人工审批，不豁免其他执行检查。 */
        readonly approval: null
        /** 允许分支没有失败信息。 */
        readonly error: null
      }
    | {
        /** 强制拒绝，不能以用户批准绕开只读、范围或能力禁止。 */
        readonly decision: 'deny'
        /** 被拒绝的调用不创建可消费的审批要求。 */
        readonly approval: null
        /** 明确且脱敏的原因；无法读取策略也必须阻断。 */
        readonly error: ToolPolicyDenial
      }
    | {
        /** 当前范围内仍需一次人工批准，不能直接执行。 */
        readonly decision: 'approval-required'
        /** 后续 PendingApproval 和派发授权绑定本次实际策略版本。 */
        readonly policyRevision: PendingApproval['policyRevision']
        /** Core/Approval 创建真实审批；expiresAt 不得晚于 intent 的有效期限。 */
        readonly approval: ToolPolicyApprovalRequirement
        /** 需要审批不是执行失败，拒绝/过期由后续流程另行记录。 */
        readonly error: null
      }
  )

/** 已提交派发授权的最后一次策略检查，不在此等待用户或再次消费审批。 */
export type ToolPolicyDispatchRequest<
  TSource extends
    ToolInvocationOrigin['source'] = ToolInvocationOrigin['source'],
> = ToolPolicyEvaluationRequest<TSource> &
  (
    | {
        /** 无需人工审批的原准备评估，实际内容和绑定仍须核对。 */
        readonly evaluation: Extract<ToolPolicyDecision, { decision: 'allow' }>
        /** Core 已持久提交的免审批授权，不能偷偷借用其他批准。 */
        readonly authorization: ToolDispatchAuthorization & {
          /** null 明确对应本次不需审批，不是缓存批准。 */
          readonly approval: null
        }
      }
    | {
        /** 必须保留原本需要审批的决定，不能把它改写成免审批。 */
        readonly evaluation: Extract<
          ToolPolicyDecision,
          { decision: 'approval-required' }
        >
        /** 已提交且包含一次消费的完整授权，真实存在/唯一性仍从权威记录核对。 */
        readonly authorization: ToolDispatchAuthorization & {
          /** 非空消费记录只是关联，不能作为可转交的执行凭据。 */
          readonly approval: NonNullable<ToolDispatchAuthorization['approval']>
        }
      }
  )

/** 派发复核只能通过或阻断，不能在已消费的授权上偷偷换参数、补审批或重试。 */
export type ToolPolicyDispatchDecision = ToolPolicyEvaluation & {
  /** 本次才是持久授权之后、实际派发之前的检查。 */
  readonly phase: 'dispatch'
} & (
    | {
        /** 仅允许继续到当前执行边界，资源所有者/Chromium 仍须最终授权。 */
        readonly decision: 'allow'
        /** 须与原评估、持久授权和必要审批的版本一致，否则拒绝并重新准备。 */
        readonly policyRevision: PendingApproval['policyRevision']
        /** 通过复核时没有失败信息。 */
        readonly error: null
      }
    | {
        /** 当前检查失败后不得派发；策略变化须新评估，旧消费不能搬到新授权。 */
        readonly decision: 'deny'
        /** 拒绝仍可报告读到的新策略版本，版本不可确定则为 null。 */
        readonly error: ToolPolicyDenial
      }
  )

/** 由 Policy 服务实现并强制注入 Executor；不暴露规则引擎、数据库或通用容器。 */
export interface PolicyService {
  /**
   * 读取当前策略、scope/祖先约束和注册/资源有效性，只能在最大权限内继续收紧。
   * 不执行工具、不创建/消费审批、不写派发授权；只读模式禁止的写操作等不能转成需审批。
   * 未知 action/目标、缺失策略、异常或取消均不得默认允许；reject 同样阻断执行。
   */
  readonly evaluate: (
    request: ToolPolicyEvaluationRequest,
  ) => Promise<ToolPolicyDecision>
  /**
   * 紧邻实际派发重新读取当前策略和授权关联，核对 intent、owner、期限及原一次消费。
   * 消费有效性从权威记录验证，不再次消费；版本变化、撤权、已派发或未知状态均阻断。
   * 本检查不替代 Core 的状态/预算/并发检查，也不保证跨服务原子授权或远端尚未执行。
   */
  readonly revalidateDispatch: (
    request: ToolPolicyDispatchRequest,
  ) => Promise<ToolPolicyDispatchDecision>
}
