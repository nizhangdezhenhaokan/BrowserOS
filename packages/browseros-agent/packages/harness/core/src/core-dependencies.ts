/**
 * Core 首期已确定的基础依赖，只声明类型，不创建服务或注册资源。
 * 方法访问与接纳元数据解析已接入；实际构造参数见 create-harness-core 的窄消费面。
 */
import type {
  CallerContext,
  TurnExecutionIdentity,
} from '@browseros/harness-core-api/execution-context'
import type { ExecutionDriver } from '@browseros/harness-core-api/execution-driver'
import type { Observability } from '@browseros/harness-core-api/ports/observability'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { DriverKind } from '@browseros/harness-protocol/app/capabilities'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import type { Turn } from '@browseros/harness-protocol/app/turn'
import type { AdmissionResolver } from './access/admission-resolver'
import type { CallerAccessResolver } from './access/caller-access'

/** 可替换的墙钟；不负责计时器、任务调度或事件排序。 */
export interface CoreClock {
  /** 返回 Unix 毫秒非负安全整数；可倒退，消费处须校验，不能代替 Thread seq。 */
  readonly now: () => Thread['createdAt']
}

/** Core 分配的首期身份；实现须同步返回非空且不会复用的持久标识。 */
export interface CoreIdFactory {
  /** 新 Thread 身份；Profile 归属由可信访问解析确定，不编码在 ID 中。 */
  readonly nextThreadId: () => Thread['threadId']
  /** 新 Turn 身份，不以 clientRequestId 或 RPC ID 替代。 */
  readonly nextTurnId: () => Turn['turnId']
  /** 新展示单元身份，不替代实际工具 invocationId。 */
  readonly nextItemId: () => ThreadItem['itemId']
  /** 本次实际执行实例身份，不复用旧 owner 或旧实例。 */
  readonly nextAgentInstanceId: () => TurnExecutionIdentity['agentInstanceId']
}

/**
 * 从完整 Driver 派生借用执行面，按种类保留 execute 入参与配置的配对。
 * 实例 dispose 由 boot/注册 owner 保留；Core 单轮并行消费 events 并监督 finished。
 */
export type CoreDriver<TKind extends DriverKind = DriverKind> = {
  [TDriver in TKind]: Pick<
    ExecutionDriver<TDriver>,
    'kind' | 'capabilities' | 'execute' | 'interrupt'
  >
}[TKind]

/**
 * 当前基础接线集合，不等同 createHarnessCore 的窄构造参数。
 * 所有字段显式注入；readonly 不执行复制、冻结、身份校验或资源回收。
 */
export interface CoreDependencies {
  /** boot 提供的当前 Host 实例；不生成、不更新，也不等同 Storage 写入资格。 */
  readonly hostEpoch: CallerContext['hostEpoch']
  /** 方法访问入口；实际构造已核对 Host，并以同一入口建立接纳解析器。 */
  readonly callerAccess: CallerAccessResolver
  /** 服务级接纳元数据入口；实际 Core 构造在内部建立，不表示已提交 Turn。 */
  readonly admissionResolver: AdmissionResolver
  /** 同一权威事务设施；范围和收尾写权限须单独解析，不能沿用已取消的 Turn signal。 */
  readonly persistence: HarnessPersistence
  /** 测试可替换时钟；不在 Core 内默认读取 Date.now。 */
  readonly clock: CoreClock
  /** 首期四类身份的分配入口；事件 seq/eventId 仍由 PersistenceTransaction.events.append 分配。 */
  readonly ids: CoreIdFactory
  /**
   * boot 固定提供的 Driver 执行面，可只含一个 FakeDriver，也可为空供只读测试。
   * DriverRegistry 校验重复 kind 并捕获能力；实际存活/授权仍由 owner 与执行点检查。
   * createHarnessCore 从此列表构造静态注册器，不隐式挑选或回退。
   */
  readonly drivers: readonly CoreDriver[]
  /** 仅声明观察面；Host 保留后端 controller，当前窄构造尚未消费此项。 */
  readonly observability: Observability
}
