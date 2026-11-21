/**
 * 仅供 Storage 内部使用的 SQLite 连接。打开流程改自 DeepSeek Harness 的 storage-sqlite/src/schema.ts。
 *
 * MIT License
 *
 * Copyright (c) 2026 DeepSeek
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { Database } from 'bun:sqlite'
import { type FileHandle, mkdir, open } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { SqliteStorageOptions } from '../api'

/** 只取打开连接所需的工厂配置。 */
type ConnectionOptions = Pick<
  SqliteStorageOptions,
  'path' | 'journalMode' | 'busyTimeoutMs'
>

const fileJournalModes = ['wal', 'delete', 'truncate', 'persist']

/** 内部 SQL 使用原生语句与事务状态；工厂不得将此句柄交给 Core。 */
export interface SqliteConnection {
  readonly db: Database
  /** 工厂取得当前 Host 资格后才设置可能修改文件头的日志模式。 */
  readonly applyJournalMode: () => void
  /** 调用方须先排空连接并结束事务。成功后可重复调用。 */
  readonly close: () => void
}

/** 缺失文件独占创建，保留已有文件权限。父目录由可信 boot 控制。 */
async function createDatabaseFile(path: string): Promise<void> {
  let handle: FileHandle
  try {
    handle = await open(path, 'wx', 0o600)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return
    throw error
  }
  await handle.close()
}

/** 按 SQLite 实际返回值确认配置；事务和迁移由后续层管理。 */
function configureJournal(
  db: Database,
  journalMode: 'memory' | ConnectionOptions['journalMode'],
  preserveMode: boolean,
): void {
  const actual = db
    .query<{ journal_mode: string }, []>(
      preserveMode || journalMode === 'memory'
        ? 'PRAGMA main.journal_mode'
        : `PRAGMA main.journal_mode = ${journalMode}`,
    )
    .get()?.journal_mode
  if (preserveMode && journalMode !== 'memory') {
    if (!actual || !fileJournalModes.includes(actual))
      throw new Error('SQLite 文件当前未采用支持的耐久日志模式')
  } else if (actual !== journalMode) {
    throw new Error('SQLite 未应用请求的日志模式')
  }

  // WAL 采用 FULL；回滚日志采用 EXTRA。文件库的耐久性依赖 VFS 与文件系统落实同步。
  const synchronous = actual === 'wal' || actual === 'memory' ? 2 : 3
  db.query(`PRAGMA main.synchronous = ${synchronous}`).run()

  const sync = db
    .query<{ synchronous: bigint }, []>('PRAGMA main.synchronous')
    .get()
  if (sync?.synchronous !== BigInt(synchronous))
    throw new Error('SQLite 未应用请求的同步级别')
}

/** 打开一条连接。失败时关闭已取得的句柄，保留已有文件和原始异常。 */
export async function openSqliteConnection(
  { path, journalMode, busyTimeoutMs }: ConnectionOptions,
  journalSetup: 'immediate' | 'after-ownership' = 'immediate',
): Promise<SqliteConnection> {
  if (typeof path !== 'string' || path.length === 0 || path.includes('\0'))
    throw new TypeError('SQLite 路径必须为非空且不含 NUL 的字符串')
  // PRAGMA 参数无法绑定，插入 SQL 前在运行时检查允许值。
  if (!fileJournalModes.includes(journalMode))
    throw new TypeError('SQLite 日志模式无效')
  // SQLite 的锁等待参数是有符号 32 位毫秒数。
  if (
    !Number.isInteger(busyTimeoutMs) ||
    busyTimeoutMs < 0 ||
    busyTimeoutMs > 0x7fffffff
  )
    throw new RangeError('SQLite 锁等待时间超出允许范围')

  const memory = path === ':memory:'
  const actual = memory ? path : resolve(path)
  if (!memory) {
    await mkdir(dirname(actual), { recursive: true, mode: 0o700 })
    await createDatabaseFile(actual)
  }

  // 仅内存库交给驱动创建；SQL 整数以 bigint 保留精度，由仓储做安全范围转换。
  const db = new Database(actual, {
    readwrite: true,
    create: memory,
    strict: true,
    safeIntegers: true,
  })
  const mode = memory ? 'memory' : journalMode
  const applyJournalMode = () => configureJournal(db, mode, false)
  try {
    const timeout = db
      .query<{ timeout: bigint }, []>(`PRAGMA busy_timeout = ${busyTimeoutMs}`)
      .get()
    if (timeout?.timeout !== BigInt(busyTimeoutMs))
      throw new Error('SQLite 未应用请求的锁等待时间')
    db.query('PRAGMA foreign_keys = ON').run()
    const foreignKeys = db
      .query<{ foreign_keys: bigint }, []>('PRAGMA foreign_keys')
      .get()
    if (foreignKeys?.foreign_keys !== 1n) throw new Error('SQLite 未启用外键')
    // 迁移及 Host 授予使用原有耐久日志，并先按该模式设置同步级别。
    configureJournal(db, mode, journalSetup === 'after-ownership')
  } catch (error) {
    try {
      db.close(true)
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        'SQLite 打开失败且连接收尾失败',
      )
    }
    throw error
  }

  let closed = false
  return {
    db,
    applyJournalMode,
    close() {
      if (closed) return
      if (db.inTransaction) throw new Error('SQLite 事务尚未结束，不能关闭连接')
      // 立即终结已准备语句，避免底层文件句柄延迟释放。
      db.close(true)
      closed = true
    },
  }
}
