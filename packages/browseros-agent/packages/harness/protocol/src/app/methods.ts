import type {
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcSuccessResponse,
} from '../rpc/messages'
import type { ApprovalRespondParams, ApprovalRespondResult } from './approval'
import type { CapabilitiesReadResult } from './capabilities'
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
import type { HealthPingResult } from './health'
import type { HistoryReadParams, HistoryReadResult } from './history'
import type { InitializeParams, InitializeResult } from './initialize'
import type { ModelListParams, ModelListResult } from './model'
import type { PluginsSnapshotParams, PluginsSnapshotResult } from './plugins'
import type { RolloutExportParams, RolloutExportResult } from './rollout'
import type {
  ThreadCreateParams,
  ThreadCreateResult,
  ThreadListParams,
  ThreadListResult,
  ThreadReadParams,
  ThreadReadResult,
  ThreadResumeParams,
  ThreadResumeResult,
} from './thread'
import type {
  TurnInterruptParams,
  TurnInterruptResult,
  TurnReadParams,
  TurnReadResult,
  TurnStartParams,
  TurnStartResult,
} from './turn'

/** Client 到 Host 的已知请求表；undefined 只表示消息必须省略 params。 */
export type HarnessRequestMap = {
  /** 协商版本并获取已认证连接的身份与能力。 */
  initialize: { params: InitializeParams; result: InitializeResult }
  /** 查询 Host 活性，不携带参数。 */
  'health/ping': { params: undefined; result: HealthPingResult }
  /** 查询当前连接的可见能力，不携带参数。 */
  'capabilities/read': { params: undefined; result: CapabilitiesReadResult }
  /** 读取本次已授权的模型目录。 */
  'model/list': { params: ModelListParams; result: ModelListResult }
  'plugins/snapshot': {
    params: PluginsSnapshotParams
    result: PluginsSnapshotResult
  }
  'rollout/export': { params: RolloutExportParams; result: RolloutExportResult }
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
  /** 恢复线程资源，不自动继续旧执行。 */
  'thread/resume': { params: ThreadResumeParams; result: ThreadResumeResult }
  /** 接纳一次执行并返回持久接纳凭据。 */
  'turn/start': { params: TurnStartParams; result: TurnStartResult }
  /** 查询指定执行的快照。 */
  'turn/read': { params: TurnReadParams; result: TurnReadResult }
  /** 显式提交执行中断，不等同取消订阅。 */
  'turn/interrupt': { params: TurnInterruptParams; result: TurnInterruptResult }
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
          /** 初始化完成通知不发送参数。 */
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
