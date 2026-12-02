/**
 * Core 的进程内命令、查询与已提交事件入口，只声明契约。
 * 连接初始化、RPC 封装及订阅身份由 App Server 管理，具体事务与执行由 Core 实现。
 */

import type {
  ThreadEventParams,
  ThreadSubscribeParams,
  ThreadSubscribeResult,
} from '@browseros/harness-protocol/app/event-stream'
import type {
  HarnessRequestMethod,
  HarnessRequestParams,
  HarnessRequestResult,
} from '@browseros/harness-protocol/app/methods'
import type {
  HarnessErrorData,
  HarnessRpcError,
} from '@browseros/harness-protocol/rpc/errors'
import type { CallerContext } from './execution-context'

/** 仅用于 protocol 数据的递归只读视图，不转换句柄、函数或服务对象。 */
type ReadonlyData<TData> = TData extends readonly (infer TItem)[]
  ? ReadonlyDataArray<TItem>
  : TData extends object
    ? { readonly [TKey in keyof TData]: ReadonlyData<TData[TKey]> }
    : TData

/** 数组通过接口延迟递归展开，保留 JSON 数据的嵌套只读约束。 */
interface ReadonlyDataArray<TItem> extends ReadonlyArray<ReadonlyData<TItem>> {}

/** 可预期业务失败，复用已有详情，不携带 RPC 数字码、请求 ID 或原始异常。 */
export interface RuntimeFailure {
  /** 可展示的脱敏说明，标准 RPC 解析/参数错误仍由传输入口处理。 */
  readonly message: HarnessRpcError['message']
  /** 保留九类业务错误及 CURSOR_EXPIRED 必需的快照水位。 */
  readonly data: Readonly<HarnessErrorData>
}

/** 命令和查询的明确结果；查询取消及未知异常仍可 reject，由入口分别识别并隔离。 */
export type RuntimeResult<TValue> =
  | {
      /** 成功仅表示该方法承诺的提交或读取，不代表 Turn 已完成。 */
      readonly ok: true
      /** 精确的方法结果或进程内句柄，不进行 RPC 封装。 */
      readonly value: TValue
      /** 成功和失败不能同时出现。 */
      readonly error?: never
    }
  | {
      /** 可预期业务拒绝，不以空页、null 或假成功代替。 */
      readonly ok: false
      /** 已脱敏的业务失败。 */
      readonly error: RuntimeFailure
      /** 失败不能同时提供成功结果。 */
      readonly value?: never
    }

/** 仅供进程内查询和订阅准备使用的取消选项，不进入 protocol params 或执行上下文。 */
export interface RuntimeReadOptions {
  /**
   * 已取消时不得开始读取；过程中取消须释放本次查询/准备资源并以 Promise reject 结束。
   * 取消不是空页或业务成功，也不新增 wire 错误码；原因由入口隔离，不原样发送给 Client。
   * 不控制已接纳 Turn；订阅句柄成功 resolve 后解除此 signal，后续生命周期由 dispose 管理。
   */
  readonly signal?: AbortSignal
}

/** 单次持久事实投递，复用通知载荷并去掉连接拥有的 subscriptionId。 */
export type RuntimeEventDelivery = ReadonlyData<
  Omit<ThreadEventParams, 'subscriptionId'>
>

/**
 * 一次原子建立的 backlog/live 读取句柄；每次打开均独立拥有，且只有一个消费者。
 * 打开成功即捕获水位并建立接续，不能等到第一次迭代才开始监听。
 */
export interface RuntimeEventStream {
  /** 绑定创建时的 Host 实例，重启后的旧句柄不得继续投递。 */
  readonly hostEpoch: CallerContext['hostEpoch']
  /** 复用订阅确认的范围与交接水位；不是 Client 已应用或已收到的确认。 */
  readonly boundary: Readonly<
    Pick<
      ThreadSubscribeResult,
      'profileId' | 'threadId' | 'afterSeq' | 'throughSeq'
    >
  >
  /**
   * 先读完 (afterSeq, throughSeq]，再接续更晚的已提交事实，范围一致且序号递增。
   * 首条 afterSeq 为原始起点，之后等于上一条已产出事实的 seq，不是文本 previousSeq。
   * 可预期失败作为最后一条失败结果，随后结束；异常或 EOF 均不代表 Turn 终态。
   * 失败只供进程内处理；响应后流异常结束须由连接层关闭连接，不能伪造事实通知。
   * App Server 须在成功响应发送后才开始消费，finally 中始终释放句柄。
   */
  readonly events: AsyncIterable<RuntimeResult<RuntimeEventDelivery>>
  /**
   * 幂等释放本句柄的读取、等待和缓冲，并唤醒阻塞的迭代；不取消 Turn 或其他句柄。
   * 未开始消费也须可释放；慢消费者容量有界，超限必须终止，不能静默丢事件。
   */
  readonly dispose: () => Promise<void>
}

/** 只列出 Core 拥有的业务方法，不自动接管初始化、健康或连接订阅管理。 */
type RuntimeMethod = Extract<
  HarnessRequestMethod,
  | 'thread/create'
  | 'thread/read'
  | 'thread/list'
  | 'thread/resume'
  | 'turn/start'
  | 'turn/read'
  | 'turn/interrupt'
  | 'approval/respond'
  | 'events/read'
  | 'history/read'
>

/** 每个函数由 protocol 关联参数和结果；只读视图不会复制或冻结底层对象。 */
type RuntimeCall<TMethod extends RuntimeMethod> = (
  caller: CallerContext,
  params: ReadonlyData<HarnessRequestParams<TMethod>>,
) => Promise<RuntimeResult<ReadonlyData<HarnessRequestResult<TMethod>>>>

/** 查询单独接收操作级取消选项，变更命令保留原来的接纳/提交语义。 */
type RuntimeReadCall<
  TMethod extends
    | 'model/list'
    | 'plugins/snapshot'
    | 'diagnostics/read'
    | 'diagnostics/export'
    | 'rollout/export'
    | Extract<
        RuntimeMethod,
        | 'thread/read'
        | 'thread/list'
        | 'turn/read'
        | 'events/read'
        | 'history/read'
      >,
> = (
  caller: CallerContext,
  params: ReadonlyData<HarnessRequestParams<TMethod>>,
  options?: RuntimeReadOptions,
) => Promise<RuntimeResult<ReadonlyData<HarnessRequestResult<TMethod>>>>

/** Boot 的可选目录读取沿用同一个 Caller、取消和业务结果契约。 */
export type ModelListQuery = RuntimeReadCall<'model/list'>
export type PluginsSnapshotQuery = RuntimeReadCall<'plugins/snapshot'>
export type DiagnosticsReadQuery = RuntimeReadCall<'diagnostics/read'>
export type DiagnosticsExportQuery = RuntimeReadCall<'diagnostics/export'>
export type RolloutExportQuery = RuntimeReadCall<'rollout/export'>

/**
 * 注入 App Server/领域服务的 Core 门面；可信 caller 与业务参数分开传入。
 * 每次调用须校验 Host、主体、Profile、资源归属与当前权限，internal 不绕过授权。
 * 类型不能拒绝所有额外属性或证明外键，内部调用同样须运行时校验。
 * 不公开驱动迭代器、可写仓储、服务容器、原生网关或关闭整个 Core 的能力。
 */
export interface RuntimeFacade {
  /** 公共路径只创建 root Thread；默认设置也须显式传入参数对象。 */
  readonly createThread: RuntimeCall<'thread/create'>
  /** 在一致读取边界返回 Thread 快照，不启动执行或隐式订阅。 */
  readonly readThread: RuntimeReadCall<'thread/read'>
  /** 先按主体授权再筛选分页；不透明列表 cursor 不作为事件序号。 */
  readonly listThreads: RuntimeReadCall<'thread/list'>
  /** 恢复可读 Thread 资源，不自动重启或重放旧 Turn/工具，也不建立连接订阅。 */
  readonly resumeThread: RuntimeCall<'thread/resume'>
  /**
   * 输入、幂等记录、接纳事实和活跃槽位同事务提交后返回原接纳凭据。
   * 同 Thread 的 cancelling 仍占槽位；断连或停止读取不撤销已提交接纳。
   */
  readonly startTurn: RuntimeCall<'turn/start'>
  /** 查询精确 Thread/Turn 的一致快照，当前状态不从旧接纳凭据推断。 */
  readonly readTurn: RuntimeReadCall<'turn/read'>
  /** 仅中断指定 Thread/Turn；确认 cancelling 不表示在途活动已停或副作用已回滚。 */
  readonly interruptTurn: RuntimeCall<'turn/interrupt'>
  /** 记录绑定审批/Thread/Turn/invocation 的决定；有效性、一次性消费和派发分别核对。 */
  readonly respondApproval: RuntimeCall<'approval/respond'>
  /** 固定数字窗口 (afterSeq, throughSeq]；后续页沿用上界，读取绝不执行事实。 */
  readonly readEvents: RuntimeReadCall<'events/read'>
  /** 固定 throughSeq 的公共 Item 投影；校验不透明 cursor 的范围、版本和有效性。 */
  readonly readHistory: RuntimeReadCall<'history/read'>
  /**
   * 经授权原子打开事件回补/实时接续；失败须回滚本次资源，不影响已有句柄。
   * signal 在成功 Promise resolve 前有效，包括已准备好但尚未移交时；取消须释放新句柄再 reject。
   * resolve 后准备信号不再关闭流，App Server 须自行检查连接并在失效时 dispose 返回句柄。
   * 只提供已提交且校验为已知 lifecycle 的事实，逐次投递仍须检查当前权限。
   * App Server 拥有新 subscriptionId、同连接/Thread 替换、精确取消及响应先行。
   */
  readonly openThreadEvents: (
    caller: CallerContext,
    params: Readonly<ThreadSubscribeParams>,
    options?: RuntimeReadOptions,
  ) => Promise<RuntimeResult<RuntimeEventStream>>
}
