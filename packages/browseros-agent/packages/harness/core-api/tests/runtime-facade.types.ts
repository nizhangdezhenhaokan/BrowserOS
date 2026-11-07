/** 仅由 tsc 检查门面消费者；不执行样例，也不证明真实授权、事务或订阅行为。 */

import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  RuntimeEventDelivery,
  RuntimeEventStream,
  RuntimeFacade,
  RuntimeFailure,
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type {
  ThreadEventParams,
  ThreadSubscribeResult,
} from '@browseros/harness-protocol/app/event-stream'
import type {
  HarnessRequestParams,
  HarnessRequestResult,
} from '@browseros/harness-protocol/app/methods'
import type { HarnessErrorData } from '@browseros/harness-protocol/rpc/errors'

/** 编译期断言用于检查协议覆盖，不产生运行时断言。 */
type Assert<T extends true> = T

/** 双向可赋值检查协议字段有没有被遗漏或改变。 */
type Same<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : false
  : false

/** 去掉消费者只读视图后，逐字段核对 protocol 的原始数据类型。 */
type MutableData<TData> = TData extends readonly (infer TItem)[]
  ? MutableDataArray<TItem>
  : TData extends object
    ? { -readonly [TKey in keyof TData]: MutableData<TData[TKey]> }
    : TData

/** 延迟展开数组，支持协议中的嵌套数据。 */
interface MutableDataArray<TItem> extends Array<MutableData<TItem>> {}

/** 公共函数名到 protocol 业务方法的完整对应，连接方法独立管理。 */
type BusinessMethods = {
  createThread: 'thread/create'
  readThread: 'thread/read'
  listThreads: 'thread/list'
  resumeThread: 'thread/resume'
  startTurn: 'turn/start'
  readTurn: 'turn/read'
  interruptTurn: 'turn/interrupt'
  respondApproval: 'approval/respond'
  readEvents: 'events/read'
  readHistory: 'history/read'
}

/** 操作级取消只用于五个查询及独立订阅准备，不进入变更命令。 */
type ReadMethods =
  | 'readThread'
  | 'listThreads'
  | 'readTurn'
  | 'readEvents'
  | 'readHistory'

/** 取得明确成功分支，失败分支仍由调用者单独处理。 */
type ValueOf<TName extends keyof RuntimeFacade> = Extract<
  Awaited<ReturnType<RuntimeFacade[TName]>>,
  { ok: true }
>['value']

/** 核对十个方法的 caller、参数和结果，以及事件/失败的协议派生关系。 */
export type ProtocolCoverage = [
  Assert<Same<keyof RuntimeFacade, keyof BusinessMethods | 'openThreadEvents'>>,
  Assert<
    Same<
      {
        [TName in keyof BusinessMethods]: [
          Parameters<RuntimeFacade[TName]>[0],
          MutableData<Parameters<RuntimeFacade[TName]>[1]>,
          MutableData<ValueOf<TName>>,
        ]
      },
      {
        [TName in keyof BusinessMethods]: [
          CallerContext,
          HarnessRequestParams<BusinessMethods[TName]>,
          HarnessRequestResult<BusinessMethods[TName]>,
        ]
      }
    >
  >,
  Assert<Same<RuntimeFailure['data'], Readonly<HarnessErrorData>>>,
  Assert<
    Same<
      MutableData<RuntimeEventDelivery>,
      Omit<ThreadEventParams, 'subscriptionId'>
    >
  >,
  Assert<
    Same<
      RuntimeEventStream['boundary'],
      Readonly<
        Pick<
          ThreadSubscribeResult,
          'profileId' | 'threadId' | 'afterSeq' | 'throughSeq'
        >
      >
    >
  >,
  Assert<Same<ValueOf<'openThreadEvents'>, RuntimeEventStream>>,
  Assert<
    Same<
      {
        [TName in ReadMethods | 'openThreadEvents']: Parameters<
          RuntimeFacade[TName]
        >[2]
      },
      {
        [TName in ReadMethods | 'openThreadEvents']:
          | RuntimeReadOptions
          | undefined
      }
    >
  >,
  Assert<
    Same<
      {
        [TName in Exclude<keyof BusinessMethods, ReadMethods>]: Parameters<
          RuntimeFacade[TName]
        >['length']
      },
      { [TName in Exclude<keyof BusinessMethods, ReadMethods>]: 2 }
    >
  >,
]

/** 正常消费者显式传 caller，使用只读输入，并逐次检查业务成功/失败。 */
export async function consumeFacade(
  runtime: RuntimeFacade,
  caller: CallerContext,
  deliver: (
    subscriptionId: string,
    delivery: RuntimeEventDelivery,
  ) => Promise<void>,
  options: RuntimeReadOptions,
): Promise<void> {
  await runtime.createThread(caller, {})
  await runtime.readThread(caller, { threadId: 'thread-1' }, options)
  await runtime.listThreads(
    caller,
    { limit: 10, includeInternal: true },
    options,
  )
  await runtime.resumeThread(caller, { threadId: 'thread-1' })
  const accepted = await runtime.startTurn(caller, {
    threadId: 'thread-1',
    clientRequestId: 'request-1',
    input: [{ type: 'text', text: '你好' }] as const,
    budget: { maxToolCalls: 1 },
  })
  if (accepted.ok) {
    const receipt: Readonly<HarnessRequestResult<'turn/start'>> = accepted.value
    await runtime.readTurn(caller, receipt, options)
    await runtime.interruptTurn(caller, receipt)
  } else if (accepted.error.data.code === 'CURSOR_EXPIRED') {
    const watermark: number = accepted.error.data.snapshotThroughSeq
    void watermark
  }
  await runtime.respondApproval(caller, {
    approvalId: 'approval-1',
    threadId: 'thread-1',
    turnId: 'turn-1',
    invocationId: 'invocation-1',
    decision: 'approve_once',
  })
  await runtime.readEvents(
    caller,
    {
      threadId: 'thread-1',
      afterSeq: 0,
      throughSeq: 10,
    },
    options,
  )
  await runtime.readHistory(
    caller,
    {
      threadId: 'thread-1',
      throughSeq: 10,
      cursor: 'opaque-history-cursor',
    },
    options,
  )
  const opened = await runtime.openThreadEvents(
    caller,
    {
      threadId: 'thread-1',
      afterSeq: 10,
    },
    options,
  )
  if (!opened.ok) return
  // 此处只检查消费形状；真实 App Server 须检查连接并先发送成功响应，准备 signal 已脱离句柄。
  try {
    for await (const delivered of opened.value.events) {
      if (!delivered.ok) break
      // 由传输适配器关联订阅身份并校验、序列化，不断言只读事实已经成为 wire 数据。
      await deliver('connection-owned-subscription', delivered.value)
    }
  } finally {
    await opened.value.dispose()
  }
}

/** 连接与可信内部调用都有效，但不能将不完整身份或 RPC 请求直接交给 Core。 */
export function rejectTransportInputs(
  runtime: RuntimeFacade,
  caller: CallerContext,
): void {
  // @ts-expect-error 不能省略可信 caller。
  runtime.readThread({ threadId: 'thread-1' })
  // @ts-expect-error 简单 Profile 对象不是已初始化连接或可信内部 caller。
  runtime.readThread({ profileId: 'profile-1' }, { threadId: 'thread-1' })
  // @ts-expect-error 默认创建也必须显式提供参数对象。
  runtime.createThread(caller)
  // @ts-expect-error 默认列表也必须显式提供参数对象。
  runtime.listThreads(caller)
  // @ts-expect-error params 不能覆盖服务端绑定的 Profile。
  runtime.createThread(caller, { profileId: 'other-profile' })
  // @ts-expect-error 公共创建不能指定父委派关系。
  runtime.createThread(caller, { parentThreadId: 'parent-thread' })
  // @ts-expect-error 接纳使用持久 clientRequestId，不能用 RPC id 替代。
  runtime.startTurn(caller, { threadId: 'thread-1', id: 1, input: [] })
  // @ts-expect-error 精确中断必须携带 turnId。
  runtime.interruptTurn(caller, { threadId: 'thread-1' })
  runtime.respondApproval(caller, {
    approvalId: 'approval-1',
    threadId: 'thread-1',
    turnId: 'turn-1',
    invocationId: 'invocation-1',
    // @ts-expect-error 审批决定不支持永久放行。
    decision: 'always',
  })
  // @ts-expect-error 事件读取使用数字 afterSeq，不接受通用 cursor。
  runtime.readEvents(caller, { threadId: 'thread-1', cursor: 'opaque' })
  // @ts-expect-error 历史 cursor 是不透明字符串，不能使用事件数字序号。
  runtime.readHistory(caller, { threadId: 'thread-1', cursor: 10 })
  // @ts-expect-error 事件接续不能省略客户端已应用起点。
  runtime.openThreadEvents(caller, { threadId: 'thread-1' })
  runtime.openThreadEvents(caller, {
    threadId: 'thread-1',
    afterSeq: 0,
    // @ts-expect-error 连接订阅身份不能传给 Core 的流打开参数。
    subscriptionId: 'sub-1',
  })
  // @ts-expect-error 初始化由连接层负责，不是业务门面方法。
  runtime.initialize({})
  // @ts-expect-error 连接精确取消由 App Server 匹配后释放对应句柄。
  runtime.unsubscribeThread(caller, {
    threadId: 'thread-1',
    subscriptionId: 'sub-1',
  })
  // @ts-expect-error 调用业务门面不授予关闭整个 Core 的权力。
  runtime.dispose()
}

/** 参数与查询结果采用深只读视图，不允许通过消费者修改已发布的数据。 */
export function rejectMutation(
  runtime: RuntimeFacade,
  params: Parameters<RuntimeFacade['startTurn']>[1],
  snapshot: ValueOf<'readThread'>,
  page: ValueOf<'readHistory'>,
  stream: RuntimeEventStream,
  delivery: RuntimeEventDelivery,
): void {
  // @ts-expect-error 门面函数属性只读。
  runtime.readThread = runtime.resumeThread
  // @ts-expect-error 顶层接纳目标只读。
  params.threadId = 'other-thread'
  // @ts-expect-error 输入数组只读。
  params.input.push({ type: 'text', text: '追加' })
  // @ts-expect-error 输入项嵌套字段只读。
  params.input[0].text = '覆盖'
  if (params.budget) {
    // @ts-expect-error 可选预算记录同样只读。
    params.budget.maxToolCalls = 100
  }
  // @ts-expect-error 快照中的 Thread 数据只读。
  snapshot.thread.threadId = 'other-thread'
  // @ts-expect-error 历史 Item 数组只读。
  page.items.pop()
  // @ts-expect-error 历史 Item 字段同样只读。
  page.items[0].itemId = 'other-item'
  // @ts-expect-error 原子捕获的交接水位只读。
  stream.boundary.throughSeq = 100
  // @ts-expect-error 投递边界只读。
  delivery.afterSeq = 0
  // @ts-expect-error 已提交事实元数据只读。
  delivery.event.seq = 100
}

/** 失败复用 protocol 闭合错误，不能混入 RPC 数字码或互相矛盾的分支。 */
export function rejectInvalidResults(failure: RuntimeFailure): void {
  const cursorExpired: RuntimeFailure = {
    message: '请重新读取快照',
    data: { code: 'CURSOR_EXPIRED', retryable: true, snapshotThroughSeq: 10 },
  }
  const valid: RuntimeResult<number> = { ok: false, error: cursorExpired }
  const invalidCursor = {
    message: '已过期',
    data: { code: 'CURSOR_EXPIRED' as const, retryable: true },
  }
  // @ts-expect-error 游标过期必须携带 snapshotThroughSeq。
  const missingWatermark: RuntimeFailure = invalidCursor
  const numericCode: RuntimeFailure = {
    message: '错误',
    // @ts-expect-error 业务失败 code 复用 protocol，不使用标准 RPC 数字码。
    data: { code: -32603, retryable: false },
  }
  const missingRetryable: RuntimeFailure = {
    message: '拒绝',
    // @ts-expect-error 业务失败不能漏掉重试语义。
    data: { code: 'PERMISSION_DENIED' },
  }
  // @ts-expect-error 成功和失败不能同时提供。
  const both: RuntimeResult<number> = { ok: true, value: 1, error: failure }
  // @ts-expect-error 成功必须携带结果。
  const missingValue: RuntimeResult<number> = { ok: true }
  // @ts-expect-error 失败不能用空结果代替业务错误。
  const missingError: RuntimeResult<number> = { ok: false }
  // @ts-expect-error exactOptionalPropertyTypes 拒绝显式 undefined 的错误分支。
  const undefinedError: RuntimeResult<number> = {
    ok: true,
    value: 1,
    error: undefined,
  }
  // @ts-expect-error 业务错误数据只读。
  failure.data.retryable = true
  void [
    valid,
    missingWatermark,
    numericCode,
    missingRetryable,
    both,
    missingValue,
    missingError,
    undefinedError,
  ]
}

/** 句柄必需拥有自己的释放函数；流元素不能直接替换为 RPC 通知或 Driver 进展。 */
export function rejectInvalidStream(
  stream: RuntimeEventStream,
  delivery: RuntimeEventDelivery,
  notification: ThreadEventParams,
): void {
  const { dispose: _dispose, ...withoutDisposer } = stream
  // @ts-expect-error 尚未开始读取的句柄也必须可释放。
  const missingDisposer: RuntimeEventStream = withoutDisposer
  const syncDisposer: RuntimeEventStream = {
    ...stream,
    // @ts-expect-error 释放必须异步完成，而非仅返回同步确认。
    dispose: () => undefined,
  }
  const leakedIdentity = {
    ...delivery,
    subscriptionId: notification.subscriptionId,
  }
  const withConnectionId: RuntimeEventDelivery = {
    ...leakedIdentity,
    // @ts-expect-error 新建投递对象没有连接订阅身份。
    subscriptionId: 'sub-2',
  }
  const driverProgress: RuntimeEventDelivery = {
    afterSeq: 0,
    // @ts-expect-error 持久事实读取不接受尚未提交的 Driver 进展。
    event: { type: 'assistant/started', itemId: 'item-1' },
  }
  const bareEvents: RuntimeEventStream = {
    ...stream,
    // @ts-expect-error 流元素必须显式区分成功与失败。
    events: (async function* () {
      yield delivery
    })(),
  }
  void [
    missingDisposer,
    syncDisposer,
    withConnectionId,
    driverProgress,
    bareEvents,
  ]
}

/** 查询取消在第三参数中传递，不借用 execution.signal 或改变公共 wire 参数。 */
export function rejectReadCancellation(
  runtime: RuntimeFacade,
  caller: CallerContext,
  options: RuntimeReadOptions,
  signal: AbortSignal,
  startParams: Parameters<RuntimeFacade['startTurn']>[1],
): void {
  // 省略或使用空选项仍合法，已有两参数查询调用无需改写。
  runtime.readThread(caller, { threadId: 'thread-1' })
  runtime.readHistory(caller, { threadId: 'thread-1' }, {})
  runtime.openThreadEvents(
    caller,
    { threadId: 'thread-1', afterSeq: 0 },
    { signal },
  )
  // @ts-expect-error 操作取消只接收 AbortSignal。
  runtime.readThread(caller, { threadId: 'thread-1' }, { signal: true })
  // @ts-expect-error 必须使用独立选项对象，不能把 signal 直接作为元数据。
  runtime.readEvents(caller, { threadId: 'thread-1', afterSeq: 0 }, signal)
  // @ts-expect-error 信号不进入 public params，避免放宽严格 Schema。
  runtime.readHistory(caller, { threadId: 'thread-1', signal })
  runtime.openThreadEvents(
    caller,
    { threadId: 'thread-1', afterSeq: 0 },
    // @ts-expect-error 取消选项不能切换身份。
    { profileId: 'other' },
  )
  // @ts-expect-error startTurn 不接收查询取消信号，已接纳执行由独立 owner 监督。
  runtime.startTurn(caller, startParams, options)
  runtime.interruptTurn(
    caller,
    { threadId: 'thread-1', turnId: 'turn-1' },
    // @ts-expect-error 显式中断命令也不接受本次查询的取消选项。
    options,
  )
  // @ts-expect-error 同一操作的 signal 引用只读。
  options.signal = signal
  // @ts-expect-error exactOptionalPropertyTypes 不接受显式 undefined 的选项字段。
  const explicitUndefined: RuntimeReadOptions = { signal: undefined }
  void explicitUndefined
}
