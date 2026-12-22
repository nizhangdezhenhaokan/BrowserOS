import type {
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcSuccessResponse,
} from '../rpc/messages'
import type {
  AgentDiscoveryChanged,
  AgentDiscoveryReceipt,
  AgentDiscoveryRefreshParams,
  AgentDiscoveryState,
  AgentExpertCandidates,
  AgentExpertConfigCandidates,
  AgentExpertConfigChangeParams,
  AgentExpertConfigChangeReceipt,
  AgentExpertConfigChangeResult,
  AgentExpertEnabledParams,
  AgentExpertEnabledReceipt,
  AgentExpertRegistrationParams,
  AgentExpertRegistrationReceipt,
  AgentExpertRegistrationResult,
  AgentExpertRegistrations,
  AgentExpertSettings,
  AgentExpertSkillsParams,
  AgentExpertSkillsResult,
  AgentExpertUnregistrationParams,
  AgentExpertUnregistrationReceipt,
  AgentExpertUnregistrationResult,
  AgentListChanged,
  AgentListParams,
  AgentListResult,
  AgentListWatchResult,
} from './agent'
import type {
  AgentExecutionParams,
  AgentExecutionResult,
} from './agent-execution'
import type {
  ApprovalRespondParams,
  ApprovalRespondResult,
  ApprovalTarget,
} from './approval'
import type {
  BrowserTurnAdmissionParams,
  BrowserTurnAdmissionResult,
  BrowserTurnApprovalReadResult,
  BrowserTurnApprovalReceiptReadResult,
  BrowserTurnDelegationReadParams,
  BrowserTurnDelegationReadResult,
  BrowserTurnDelegationUnwatchParams,
  BrowserTurnDelegationUnwatchResult,
  BrowserTurnDelegationWatchParams,
  BrowserTurnDelegationWatchResult,
  BrowserTurnInterruptParams,
  BrowserTurnOutline,
  BrowserTurnResultReadResult,
  BrowserTurnStartParams,
} from './browser-turn'
import type { CapabilitiesReadResult } from './capabilities'
import type {
  ChatTurnAdmissionParams,
  ChatTurnAdmissionResult,
  ChatTurnCreateParams,
  ChatTurnStartParams,
} from './chat-turn'
import type {
  DiagnosticsExportParams,
  DiagnosticsExportResult,
  DiagnosticsReadParams,
  DiagnosticsReadResult,
} from './diagnostics'
import type {
  EventsReadParams,
  EventsReadResult,
  ThreadEventParams,
  ThreadSubscribeParams,
  ThreadSubscribeResult,
  ThreadUnsubscribeParams,
  ThreadUnsubscribeResult,
} from './event-stream'
import type {
  ExpertTaskCancelApprovalParams,
  ExpertTaskCancelParams,
  ExpertTaskCancelResult,
  ExpertTaskRefreshParams,
  ExpertTaskRefreshResult,
  ExpertTaskTarget,
  ExpertTaskView,
} from './expert-task'
import type {
  ExpertTurnAdmissionParams,
  ExpertTurnAdmissionResult,
  ExpertTurnApprovalParams,
  ExpertTurnCapability,
  ExpertTurnChanged,
  ExpertTurnSelection,
  ExpertTurnStartParams,
  ExpertTurnTarget,
  ExpertTurnUnwatchParams,
  ExpertTurnUnwatchResult,
  ExpertTurnView,
  ExpertTurnWatchParams,
  ExpertTurnWatchResult,
} from './expert-turn'
import type { HealthPingResult } from './health'
import type {
  HistoryChanged,
  HistoryReadParams,
  HistoryReadResult,
  HistoryWatchParams,
  HistoryWatchResult,
} from './history'
import type { InitializeParams, InitializeResult } from './initialize'
import type { InspectionMap } from './inspection'
import type { JobsMap } from './jobs'
import type {
  McpDiscoverParams,
  McpDiscoverResult,
  McpListParams,
  McpListResult,
} from './mcp'
import type { ModelListParams, ModelListResult } from './model'
import type {
  PluginEnabledParams,
  PluginMutation,
  PluginReceipt,
  PluginSettings,
  PluginsSnapshotParams,
  PluginsSnapshotResult,
  PresentationChange,
} from './plugins'
import type { PresetListParams, PresetListResult } from './preset'
import type { RolloutExportParams, RolloutExportResult } from './rollout'
import type {
  ServiceCatalogChanged,
  ServiceWatchParams,
  ServiceWatchResult,
} from './service-catalog'
import type {
  SkillListParams,
  SkillListResult,
  SkillReadParams,
  SkillReadResult,
} from './skill'
import type {
  ThreadCreateParams,
  ThreadCreateResult,
  ThreadListChanged,
  ThreadListParams,
  ThreadListResult,
  ThreadListWatchParams,
  ThreadListWatchResult,
  ThreadReadParams,
  ThreadReadResult,
  ThreadResumeParams,
  ThreadResumeResult,
} from './thread'
import type {
  ThreadTurnLocateParams,
  ThreadTurnLocateResult,
  ThreadTurnReadParams,
  ThreadTurnView,
  TurnInterruptParams,
  TurnInterruptResult,
  TurnReadParams,
  TurnReadResult,
  TurnStartParams,
  TurnStartResult,
} from './turn'
import type { UiContributions } from './ui-contributions'
import type { WorkflowMap } from './workflow'
import type {
  WorkspaceReadAdmissionResult,
  WorkspaceReadCurrentGrantResult,
  WorkspaceReadGrantUnwatchParams,
  WorkspaceReadGrantUnwatchResult,
  WorkspaceReadGrantWatchOptions,
  WorkspaceReadGrantWatchResult,
  WorkspaceReadResult,
  WorkspaceReadStartParams,
} from './workspace-read'

/** Client 到 Host 的已知请求表；undefined 只表示消息必须省略 params。 */
export type HarnessRequestMap = InspectionMap &
  WorkflowMap &
  JobsMap & {
    /** 协商版本并获取已认证连接的身份与能力。 */
    initialize: { params: InitializeParams; result: InitializeResult }
    /** 查询 Host 活性，不携带参数。 */
    'health/ping': { params: undefined; result: HealthPingResult }
    /** 查询当前连接的可见能力，不携带参数。 */
    'capabilities/read': { params: undefined; result: CapabilitiesReadResult }
    /** 签名连接查看当前 Profile 的根入口及授权专家。 */
    'agent/list': { params: AgentListParams; result: AgentListResult }
    'agent/expert/skills/read': {
      params: AgentExpertSkillsParams
      result: AgentExpertSkillsResult
    }
    'agent/list/watch': {
      params: AgentListParams
      result: AgentListWatchResult
    }
    'agent/expert/candidates/read': {
      params: AgentListParams
      result: AgentExpertCandidates
    }
    'agent/expert/register': {
      params: AgentExpertRegistrationParams
      result: AgentExpertRegistrationReceipt
    }
    'agent/expert/registration/read': {
      params: AgentExpertRegistrationParams
      result: AgentExpertRegistrationResult
    }
    'agent/expert/registration/list': {
      params: AgentListParams
      result: AgentExpertRegistrations
    }
    'agent/expert/unregister': {
      params: AgentExpertUnregistrationParams
      result: AgentExpertUnregistrationReceipt
    }
    'agent/expert/unregistration/read': {
      params: AgentExpertUnregistrationParams
      result: AgentExpertUnregistrationResult
    }
    'agent/expert/config/candidates/read': {
      params: AgentListParams
      result: AgentExpertConfigCandidates
    }
    'agent/expert/config/change': {
      params: AgentExpertConfigChangeParams
      result: AgentExpertConfigChangeReceipt
    }
    'agent/expert/config/change/read': {
      params: AgentExpertConfigChangeParams
      result: AgentExpertConfigChangeResult
    }
    'agent/expert/settings/read': {
      params: AgentListParams
      result: AgentExpertSettings
    }
    'agent/expert/enabled/set': {
      params: AgentExpertEnabledParams
      result: AgentExpertEnabledReceipt
    }
    'agent/discovery/refresh': {
      params: AgentDiscoveryRefreshParams
      result: AgentDiscoveryReceipt
    }
    'agent/discovery/watch': {
      params: AgentListParams
      result: AgentDiscoveryState
    }
    /** 读取本次已授权的模型目录。 */
    'agent/execution/read': {
      params: AgentExecutionParams
      result: AgentExecutionResult
    }
    'mcp/list': { params: McpListParams; result: McpListResult }
    'mcp/discover': { params: McpDiscoverParams; result: McpDiscoverResult }
    'skill/list': { params: SkillListParams; result: SkillListResult }
    'skill/read': { params: SkillReadParams; result: SkillReadResult }
    'service/catalog/watch': {
      params: ServiceWatchParams
      result: ServiceWatchResult
    }
    'preset/list': { params: PresetListParams; result: PresetListResult }
    'model/list': { params: ModelListParams; result: ModelListResult }
    'ui/contributions/read': {
      params: Record<string, never>
      result: UiContributions
    }
    'ui/presentation/set': { params: PresentationChange; result: PluginReceipt }
    'plugins/settings/read': {
      params: { browserTools?: true }
      result: PluginSettings
    }
    'plugins/enabled/set': {
      params: PluginEnabledParams
      result: PluginReceipt
    }
    'plugins/mutation/read': {
      params: PluginMutation
      result: { receipt: PluginReceipt | null }
    }
    'plugins/snapshot': {
      params: PluginsSnapshotParams
      result: PluginsSnapshotResult
    }
    'rollout/export': {
      params: RolloutExportParams
      result: RolloutExportResult
    }
    'diagnostics/export': {
      params: DiagnosticsExportParams
      result: DiagnosticsExportResult
    }
    'diagnostics/read': {
      params: DiagnosticsReadParams
      result: DiagnosticsReadResult
    }
    /** 创建持久线程，默认配置也需显式传空参数对象。 */
    'thread/create': { params: ThreadCreateParams; result: ThreadCreateResult }
    /** 读取线程元数据与事件边界。 */
    'thread/read': { params: ThreadReadParams; result: ThreadReadResult }
    /** 分页查询线程，默认查询也需显式传空参数对象。 */
    'thread/list': { params: ThreadListParams; result: ThreadListResult }
    /** 只观察当前签名主体的根会话目录。 */
    'thread/list/watch': {
      params: ThreadListWatchParams
      result: ThreadListWatchResult
    }
    /** 恢复线程资源，不自动继续旧执行。 */
    'thread/resume': { params: ThreadResumeParams; result: ThreadResumeResult }
    /** 接纳一次执行并返回持久接纳凭据。 */
    'turn/start': { params: TurnStartParams; result: TurnStartResult }
    /** 签名连接提交固定 Browser Turn，成功结果使用原接纳凭据。 */
    'expert/task/read': { params: ExpertTaskTarget; result: ExpertTaskView }
    'expert/task/cancel': {
      params: ExpertTaskCancelParams
      result: ExpertTaskCancelResult
    }
    'expert/task/cancel/approval/respond': {
      params: ExpertTaskCancelApprovalParams
      result: ApprovalRespondResult
    }
    'expert/task/refresh': {
      params: ExpertTaskRefreshParams
      result: ExpertTaskRefreshResult
    }
    'expert/turn/capability': {
      params: ExpertTurnSelection
      result: ExpertTurnCapability
    }
    'chat/turn/thread/create': {
      params: ChatTurnCreateParams
      result: ThreadCreateResult
    }
    'chat/turn/start': { params: ChatTurnStartParams; result: TurnStartResult }
    'chat/turn/admission': {
      params: ChatTurnAdmissionParams
      result: ChatTurnAdmissionResult
    }
    'expert/turn/thread/create': {
      params: ExpertTurnSelection
      result: ThreadCreateResult
    }
    'expert/turn/start': {
      params: ExpertTurnStartParams
      result: TurnStartResult
    }
    'expert/turn/admission': {
      params: ExpertTurnAdmissionParams
      result: ExpertTurnAdmissionResult
    }
    'expert/turn/read': { params: ExpertTurnTarget; result: ExpertTurnView }
    'expert/turn/watch': {
      params: ExpertTurnWatchParams
      result: ExpertTurnWatchResult
    }
    'expert/turn/unwatch': {
      params: ExpertTurnUnwatchParams
      result: ExpertTurnUnwatchResult
    }
    'expert/turn/approval/respond': {
      params: ExpertTurnApprovalParams
      result: ApprovalRespondResult
    }
    'expert/turn/interrupt': {
      params: ExpertTurnTarget
      result: TurnInterruptResult
    }
    'browser/turn/thread/create': {
      params: undefined
      result: ThreadCreateResult
    }
    'browser/turn/start': {
      params: BrowserTurnStartParams
      result: TurnStartResult
    }
    /** 按原请求及授予指纹核对已提交的接纳。 */
    'browser/turn/admission': {
      params: BrowserTurnAdmissionParams
      result: BrowserTurnAdmissionResult
    }
    /** 仅取消签名主体的原根执行，响应沿用 Core 中断确认。 */
    'browser/turn/interrupt': {
      params: BrowserTurnInterruptParams
      result: TurnInterruptResult
    }
    /** 只读取原 Browser Turn 的待决审批。 */
    'browser/turn/approval/read': {
      params: TurnReadParams
      result: BrowserTurnApprovalReadResult
    }
    /** 按原审批身份只读核对持久决定。 */
    'browser/turn/approval/receipt/read': {
      params: ApprovalTarget
      result: BrowserTurnApprovalReceiptReadResult
    }
    /** 签名入口按原根接纳只读核对 Browser 委派与快照结果。 */
    'browser/turn/delegation/read': {
      params: BrowserTurnDelegationReadParams
      result: BrowserTurnDelegationReadResult
    }
    /** 仅跟踪这一原根接纳的投影变化。 */
    'browser/turn/delegation/watch': {
      params: BrowserTurnDelegationWatchParams
      result: BrowserTurnDelegationWatchResult
    }
    'browser/turn/delegation/unwatch': {
      params: BrowserTurnDelegationUnwatchParams
      result: BrowserTurnDelegationUnwatchResult
    }
    'browser/turn/outline/read': {
      params: BrowserTurnInterruptParams
      result: { outline: BrowserTurnOutline | null }
    }
    /** 原根 Turn 的已提交摘要。 */
    'browser/turn/result/read': {
      params: TurnReadParams
      result: BrowserTurnResultReadResult
    }
    /** 仅向已兑换签名扩展票的连接读取当前授予 ID。 */
    'workspace/read/grant/current': {
      params: undefined
      result: WorkspaceReadCurrentGrantResult
    }
    /** 签名连接启用当前授予的空载荷变更提示。 */
    'workspace/read/grant/watch': {
      params: undefined | WorkspaceReadGrantWatchOptions
      result: WorkspaceReadGrantWatchResult
    }
    'workspace/read/grant/unwatch': {
      params: WorkspaceReadGrantUnwatchParams
      result: WorkspaceReadGrantUnwatchResult
    }
    /** 签名扩展的定向工作区入口复用原 Thread 与 Turn 回执。 */
    'workspace/read/thread/create': {
      params: undefined
      result: ThreadCreateResult
    }
    'workspace/read/start': {
      params: WorkspaceReadStartParams
      result: TurnStartResult
    }
    /** 核对原回执只读取当前已提交的接纳记录。 */
    'workspace/read/admission': {
      params: WorkspaceReadStartParams
      result: WorkspaceReadAdmissionResult
    }
    /** 原工作区只读任务完成后的定向预览。 */
    'workspace/read/result': {
      params: TurnReadParams
      result: WorkspaceReadResult
    }
    /** 独立权限下的原生根会话执行状态。 */
    'thread/turn/read': { params: ThreadTurnReadParams; result: ThreadTurnView }
    'thread/turn/locate': {
      params: ThreadTurnLocateParams
      result: ThreadTurnLocateResult
    }
    /** 查询指定执行的快照。 */
    'turn/read': { params: TurnReadParams; result: TurnReadResult }
    /** 显式提交执行中断，不等同取消订阅。 */
    'turn/interrupt': {
      params: TurnInterruptParams
      result: TurnInterruptResult
    }
    /** 提交绑定到指定调用的一次性审批决定。 */
    'approval/respond': {
      params: ApprovalRespondParams
      result: ApprovalRespondResult
    }
    /** 读取固定 Thread 窗口中的持久事实。 */
    'events/read': { params: EventsReadParams; result: EventsReadResult }
    /** 建立或替换当前连接的线程订阅。 */
    'thread/subscribe': {
      params: ThreadSubscribeParams
      result: ThreadSubscribeResult
    }
    /** 释放当前连接中精确指定的订阅。 */
    'thread/unsubscribe': {
      params: ThreadUnsubscribeParams
      result: ThreadUnsubscribeResult
    }
    /** 分页读取固定边界上的公共 Item 历史。 */
    'history/read': { params: HistoryReadParams; result: HistoryReadResult }
    'history/watch': { params: HistoryWatchParams; result: HistoryWatchResult }
  }

/** 已知请求方法名，不接受任意字符串或动态服务名。 */
export type HarnessRequestMethod = keyof HarnessRequestMap

/** 根据方法名取得参数类型；无参方法得到 undefined 标记。 */
export type HarnessRequestParams<TMethod extends HarnessRequestMethod> =
  HarnessRequestMap[TMethod]['params']

/** 根据方法名取得成功结果类型。 */
export type HarnessRequestResult<TMethod extends HarnessRequestMethod> =
  HarnessRequestMap[TMethod]['result']

/** 完整请求联合；逐个方法构造，保留 method 与 params 的对应关系。 */
export type HarnessRequest<
  TMethod extends HarnessRequestMethod = HarnessRequestMethod,
> = {
  [TName in TMethod]: Omit<JsonRpcRequest, 'method' | 'params'> & {
    /** 当前分支的固定方法名。 */
    method: TName
  } & ([HarnessRequestParams<TName>] extends [undefined]
      ? {
          /** 无参方法连空对象和显式 undefined 都不发送。 */
          params?: never
        }
      : undefined extends HarnessRequestParams<TName>
        ? { params?: Exclude<HarnessRequestParams<TName>, undefined> }
        : {
            /** 有参方法必须提供对应对象。 */
            params: HarnessRequestParams<TName>
          })
}[TMethod]

/** 已知方法的成功响应，wire 中不额外添加 method 字段。 */
export type HarnessSuccessResponse<
  TMethod extends HarnessRequestMethod = HarnessRequestMethod,
> = JsonRpcSuccessResponse<HarnessRequestResult<TMethod>>

/** 包含通用错误响应；结果类型由请求等待表中的方法确定。 */
export type HarnessResponse<
  TMethod extends HarnessRequestMethod = HarnessRequestMethod,
> = JsonRpcResponse<HarnessRequestResult<TMethod>>

/** Client 到 Host 的通知表，初始化确认必须省略 params。 */
export type HarnessClientNotificationMap = {
  /** 客户端确认初始化完成，不是需要成功响应的请求。 */
  initialized: undefined
}

/** Host 到 Client 的通知表，审批请求等事实通过 thread/event 承载。 */
export type HarnessServerNotificationMap = {
  /** 带订阅身份与接续边界的已提交事实。 */
  'thread/event': ThreadEventParams
  'jobs/changed': ServiceCatalogChanged
  'service/catalog/changed': ServiceCatalogChanged
  'thread/list/changed': ThreadListChanged
  'history/changed': HistoryChanged
  'agent/list/changed': AgentListChanged
  'agent/discovery/changed': AgentDiscoveryChanged
  'browser/turn/delegation/changed': BrowserTurnDelegationWatchResult
  'expert/turn/changed': ExpertTurnChanged
  'workspace/read/grant/changed': undefined
}

/** 全部已知通知的载荷映射；接收端仍应按方向选择通知类型。 */
export type HarnessNotificationMap = HarnessClientNotificationMap &
  HarnessServerNotificationMap

/** Client 可以发出的通知名。 */
export type HarnessClientNotificationMethod = keyof HarnessClientNotificationMap

/** Host 可以发出的通知名。 */
export type HarnessServerNotificationMethod = keyof HarnessServerNotificationMap

/** 全部已知通知名，与请求方法名分别定义。 */
export type HarnessNotificationMethod = keyof HarnessNotificationMap

/** 根据通知名取得载荷类型，无参通知得到 undefined 标记。 */
export type HarnessNotificationParams<
  TMethod extends HarnessNotificationMethod,
> = HarnessNotificationMap[TMethod]

/** 完整通知联合，保留方向所需的方法判别且始终没有请求 ID。 */
export type HarnessNotification<
  TMethod extends HarnessNotificationMethod = HarnessNotificationMethod,
> = {
  [TName in TMethod]: Omit<JsonRpcNotification, 'method' | 'params'> & {
    /** 当前分支的固定通知名。 */
    method: TName
  } & ([HarnessNotificationParams<TName>] extends [undefined]
      ? {
          /** 无参通知省略 params。 */
          params?: never
        }
      : {
          /** 有载荷通知必须提供对应参数。 */
          params: HarnessNotificationParams<TName>
        })
}[TMethod]

/** 只允许 Client 到 Host 的完整通知。 */
export type HarnessClientNotification<
  TMethod extends
    HarnessClientNotificationMethod = HarnessClientNotificationMethod,
> = HarnessNotification<TMethod>

/** 只允许 Host 到 Client 的完整通知。 */
export type HarnessServerNotification<
  TMethod extends
    HarnessServerNotificationMethod = HarnessServerNotificationMethod,
> = HarnessNotification<TMethod>
