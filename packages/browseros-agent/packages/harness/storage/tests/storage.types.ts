/** 仅由 tsc 检查的装配与 ownership 断言，不作为运行时测试执行。 */
import type {
  HarnessPersistence,
  PersistenceScope,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type { projectEvent } from '../../core/src/events/project-event'
import type { projectItemEvent } from '../../core/src/events/projectors/item-projector'
import type {
  SqliteJournalMode,
  SqliteStorage,
  SqliteStorageOptions,
  StorageAccessResolver,
  StorageOwner,
  StorageProjector,
  StorageThreadAccess,
} from '../src/api'

/** 核对真实 Core 投影器与端口的兼容性；生产源码不依赖 Core。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type StorageContractCoverage = [
  Assert<Same<SqliteStorage['persistence'], HarnessPersistence>>,
  Assert<Same<SqliteStorage['owner'], StorageOwner>>,
  Assert<Same<keyof SqliteStorage, 'persistence' | 'owner'>>,
  Assert<
    Same<
      keyof StorageOwner,
      | 'close'
      | 'scanStartupTurns'
      | 'selectJob'
      | 'selectWorkflowContinuation'
      | 'selectWorkflowToolNode'
    >
  >,
  Assert<Same<ReturnType<StorageOwner['close']>, Promise<void>>>,
  Assert<Same<StorageProjector['projectEvent'], typeof projectEvent>>,
  Assert<Same<StorageProjector['projectItemEvent'], typeof projectItemEvent>>,
  Assert<Same<Parameters<StorageAccessResolver>[0], PersistenceScope>>,
  Assert<Same<Awaited<ReturnType<StorageAccessResolver>>, StorageThreadAccess>>,
  Assert<Same<Extract<SqliteJournalMode, 'off' | 'memory'>, never>>,
]

/** 编译真实装配形状，并拒绝缺少可信依赖、异步投影与生命周期越权。 */
export function checkStorageBoundary(
  options: SqliteStorageOptions,
  storage: SqliteStorage,
  project: typeof projectEvent,
  projectItem: typeof projectItemEvent,
  checkpoint: ThreadProjectionCheckpoint,
): void {
  const projector: StorageProjector = {
    version: options.projector.version,
    projectEvent: project,
    projectItemEvent: projectItem,
  }
  const configured: SqliteStorageOptions = { ...options, projector }
  const borrowed: HarnessPersistence = storage.persistence
  void configured
  void borrowed

  // @ts-expect-error 授权解析器不能省略或以 undefined 默认放行。
  const noAccess: SqliteStorageOptions['resolveAccess'] = undefined
  // @ts-expect-error Host 定位不可省略；字符串本身仍须经运行时资格核对。
  const noHost: SqliteStorageOptions = { ...options, hostEpoch: undefined }
  // @ts-expect-error 投影依赖必须显式注入。
  const noProjector: SqliteStorageOptions = { ...options, projector: undefined }
  // @ts-expect-error 容量限制必须显式给出。
  const noLimits: SqliteStorageOptions = { ...options, limits: undefined }
  // @ts-expect-error 不能关闭 SQLite 日志。
  const unsafeJournal: SqliteStorageOptions = { ...options, journalMode: 'off' }
  // @ts-expect-error 不能由解析器替换 Profile 或返回裸字符串冒充范围。
  const unsafeAccess: StorageAccessResolver = async () => 'profile-id'
  // @ts-expect-error 投影器必须同步完成，不接受异步业务执行。
  const asyncProject: StorageProjector['projectEvent'] = async () => checkpoint
  // @ts-expect-error Core 借用面没有数据库关闭权。
  void borrowed.close()
  // @ts-expect-error 不公开原生数据库连接。
  storage.connection.exec('SELECT 1')
  // @ts-expect-error owner 不承担停止或取消业务 Turn 的职责。
  storage.owner.interrupt()
  // @ts-expect-error 不提供跳过在途收尾的强制关闭。
  void storage.owner.close({ force: true })
  // @ts-expect-error 不允许调用方替换已装配的借用面。
  storage.persistence = borrowed
  // @ts-expect-error 投影前态中的 Item 列表只读。
  checkpoint.items.push(checkpoint.items[0])
  void [
    noAccess,
    noHost,
    noProjector,
    noLimits,
    unsafeJournal,
    unsafeAccess,
    asyncProject,
  ]
}
