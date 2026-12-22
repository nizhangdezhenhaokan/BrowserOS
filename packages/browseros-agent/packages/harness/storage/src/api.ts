/** Storage 的构造与生命周期契约；本文件只声明类型，不打开数据库或提供默认授权。 */
import type { JobOwnerTarget } from '@browseros/harness-core-api/ports/job-execution'
import type {
  HarnessPersistence,
  PersistenceEventPosition,
  PersistenceOperationOptions,
  PersistenceScope,
  PersistenceTransaction,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  WorkflowContinuationTarget,
  WorkflowOwnerTarget,
} from '@browseros/harness-core-api/ports/workflow'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import type { Turn } from '@browseros/harness-protocol/app/turn'
import type {
  ItemCompletedEvent,
  ItemCreatedEvent,
  ItemTextDeltaEvent,
  ItemUpdatedEvent,
} from '@browseros/harness-protocol/events/lifecycle'

/** 沿用 DeepSeek 的耐久日志模式范围；不允许关闭日志或使用内存日志。 */
export type SqliteJournalMode = 'wal' | 'delete' | 'truncate' | 'persist'

/** 可信解析结果只缩小 scope 所属 Profile 的可访问 Thread 范围，不替换主体或访问种类。 */
export type StorageThreadAccess =
  /** 只开放用户根会话的 Thread 元数据，不能读取事件、正文或管理线程。 */
  | { readonly type: 'root-metadata' }
  /** 仅限一条已授权接纳引用，不得读取执行、正文或事件。 */
  | {
      readonly type: 'root-locator'
      readonly threadId: string
      readonly throughSeq: number
    }
  /** 原接纳主体授权的单轮执行与原根 Thread 核对。 */
  | {
      readonly type: 'root-turn'
      /** 只有原执行详情授权包含此字段。普通状态读取不能查接纳配置。 */
      readonly acceptedSeq?: number
      readonly threadId: string
      readonly turnId: string
      readonly throughSeq: number
    }
  /** 只允许原根 Thread 点查和公共 Item 历史页。回放检查点和事件仅限查询内部。 */
  | { readonly type: 'root-history'; readonly threadId: string }
  /** 只在观察者内部核对原根 Thread 的快照，不能读取正文、事件或其他线程。 */
  | { readonly type: 'root-history-watch'; readonly threadId: string }
  | { readonly type: 'expert-registration' }
  | { readonly type: 'expert-unregistration' }
  | { readonly type: 'expert-config-change' }
  | { readonly type: 'plugin-settings' }
  | { readonly type: 'expert-settings' }
  | { readonly type: 'mcp-audit'; readonly clientId: string }
  | { readonly type: 'profile' }
  | {
      readonly type: 'threads'
      /** 空数组表示没有可访问的 Thread；不得据此放开整个 Profile。 */
      readonly threadIds: readonly Thread['threadId'][]
    }

/**
 * boot 注入的可信范围解析器，每次 read/write（包括后续分页）重新调用，无默认放行。
 * 必须核对主体、Profile、scopeId、policyRevision 及当前权限；拒绝或失效时 reject。
 * 返回值是本次操作的范围快照，不是 bearer token；Storage 须复制校验，并在 SQL 内
 * 同时限制 Profile 和 Thread，单记录读写也须核对真实归属，禁止先跨范围读取再过滤。
 * Thread 创建同样受返回范围约束；新身份不在显式列表内时不得写入。
 */
export type StorageAccessResolver = (
  scope: PersistenceScope,
  options?: PersistenceOperationOptions,
) => Promise<StorageThreadAccess>

/** boot 按数据库实际观察到的授予，核验旧 Host 及其执行资源已隔离。 */
export type VerifyPreviousSqliteHost = (
  previous: Readonly<{
    hostEpoch: PersistenceScope['hostEpoch']
    generation: bigint
  }>,
) => Promise<boolean>

type StoredLifecycleEvent = Awaited<
  ReturnType<PersistenceTransaction['events']['append']>
>
type ItemProjectionFact = Extract<
  StoredLifecycleEvent,
  {
    readonly type: (
      | ItemCreatedEvent
      | ItemUpdatedEvent
      | ItemTextDeltaEvent
      | ItemCompletedEvent
    )['type']
  }
>

/**
 * 由 boot 注入同一版本的纯同步 Core 投影函数。
 * 历史回放与完整检查点使用全量投影。常规提交只传本批涉及的行及活跃 Turn，
 * Storage 通过唯一索引和外键核对跨行约束。函数保留输入并拒绝非法或缺序事实。
 */
export interface StorageProjector {
  /** 正安全整数，独立于数据库迁移、事件格式和分页游标版本。 */
  readonly version: ThreadProjectionCheckpoint['projectorVersion']
  readonly projectEvent: (
    current: ThreadProjectionCheckpoint | null,
    event: StoredLifecycleEvent,
  ) => ThreadProjectionCheckpoint
  /** 用已有 Item 投影器核对本事务保存的公共内容。 */
  readonly projectItemEvent: (
    current: Parameters<PersistenceTransaction['items']['insert']>[0] | null,
    event: ItemProjectionFact,
  ) => ThreadItem
}

/** 首期单连接的容量限制；工厂须逐项校验，不接受无限值或小数。 */
export interface SqliteStorageLimits {
  /** 等待连接租约的操作数上限，非负安全整数；0 表示忙时直接拒绝，不含当前租用者。 */
  readonly maxPendingOperations: number
  /** 单次写事务可追加的事件数上限，正安全整数，超限使整笔事务不可提交。 */
  readonly maxEventsPerWrite: number
  /** Thread、事件和历史查询的单页条数上限，正安全整数。 */
  readonly maxPageSize: number
}

/** 由 boot 显式提供；readonly 只约束编译期，不代表已经通过运行时校验或取得写资格。 */
export interface SqliteStorageOptions {
  /** 非空数据库文件路径；特殊值 :memory: 仅供无需重开耐久性的测试使用。 */
  readonly path: string
  /** 显式选择日志模式；文件库须核对实际生效模式，不默默降低耐久保证。 */
  readonly journalMode: SqliteJournalMode
  /** SQLite 锁等待毫秒数，范围为 0 到 2,147,483,647 的整数；不重跑已开始的写回调。 */
  readonly busyTimeoutMs: number
  /** 当前 Host 的非空定位引用；工厂须实际取得写入资格，事务内核对并隔离旧 Host。 */
  readonly hostEpoch: PersistenceScope['hostEpoch']
  /** 已有 owner 时才调用；省略即拒绝接管。 */
  readonly verifyPreviousHost?: VerifyPreviousSqliteHost
  /** 维护启动时显式指定的可信写范围。重新授权后在同一事务恢复缺失 Item。 */
  readonly rebuildItemProjections?: readonly Extract<
    PersistenceScope,
    { access: 'write' }
  >[]
  readonly resolveAccess: StorageAccessResolver
  readonly projector: StorageProjector
  readonly limits: SqliteStorageLimits
  /** UTC ISO 8601 时间文本，含三位毫秒；允许墙钟回退，事件顺序由 seq 决定。 */
  readonly now: () => PersistenceEventPosition['occurredAt']
  /** 同步分配非空且不复用的事件身份；Storage 仍须校验并施加唯一约束。 */
  readonly nextEventId: () => PersistenceEventPosition['eventId']
}

/** 当前数据库中非终态 Turn 的定位。原请求、主体及权限从受控仓储读取。 */
export interface StartupTurnTarget {
  readonly profileId: Thread['profileId']
  readonly threadId: Thread['threadId']
  readonly turnId: Turn['turnId']
  readonly clientRequestId: Turn['clientRequestId']
}

export type StartupTurnCursor = Pick<
  StartupTurnTarget,
  'profileId' | 'threadId'
>

/** Boot 在打开门面前分页发现当前 SQLite 文件中的所有非终态 Turn。 */
export type ScanStartupTurns = (
  input: { readonly after?: StartupTurnCursor; readonly limit: number },
  options?: Pick<PersistenceOperationOptions, 'signal'>,
) => Promise<{
  readonly targets: readonly StartupTurnTarget[]
  readonly next: StartupTurnCursor | null
}>

/** 仅 boot 持有的关闭权；关闭数据库不承担停止 Core 或取消已接纳 Turn 的职责。 */
export interface StorageOwner {
  /** 发现可检查的后续节点定位，内容读取和接纳仍须重新解析授权。 */
  readonly selectWorkflowContinuation: (
    after?: WorkflowOwnerTarget,
  ) => Promise<WorkflowContinuationTarget | null>
  readonly selectWorkflowToolNode: (
    after?: WorkflowOwnerTarget,
  ) => Promise<WorkflowOwnerTarget | null>
  /** 发现当前执行或下一个可认领的 Job。只供可信 Boot 借用。 */
  readonly selectJob: (
    now: number,
    includeQueued: boolean,
    after?: JobOwnerTarget,
  ) => Promise<JobOwnerTarget | null>
  /** 依赖已获得的 Host 资格，跨 Profile 只返回定位键。 */
  readonly scanStartupTurns: ScanStartupTurns
  /**
   * 调用即停止接纳新 read/write，并使排队操作明确失败；等待当前租约及事务收尾后，
   * 释放本实例实际持有的 Host 资格并关闭自有连接。并发/重复调用合并同一次关闭。
   * 不提供强制关闭或取消参数，不能丢弃在途提交；成功只说明资源收尾完成，
   * 不将先前 indeterminate 改判为回滚。关闭失败 reject，仍不得重新接纳操作。
   */
  readonly close: () => Promise<void>
}

/** 工厂成功装配后才可返回；打开/迁移/装配失败须先收尾本次取得的资源再 reject。 */
export interface SqliteStorage {
  /** Core 只借用现有端口，不取得 SQL、原生连接、手动提交或关闭能力。 */
  readonly persistence: HarnessPersistence
  readonly owner: StorageOwner
}
