import { harnessMigrations } from '../migrations/manifest'
import type { SqliteConnection } from './connection'

/** GensideAI Harness SQLite 文件标记，与事件及投影版本无关。 */
const applicationId = 0x47485354n // GHST
const latestVersion = BigInt(harnessMigrations.length)

/** 在工厂发布连接前调用，版本检查和所有待应用的 SQL 共享一个写事务。 */
export function migrateSqliteStorage({ db }: SqliteConnection): void {
  if (db.inTransaction) throw new Error('SQLite 迁移需要独占当前连接')
  const foreignKeys = db
    .query<{ foreign_keys: bigint }, []>('PRAGMA foreign_keys')
    .get()
  if (foreignKeys?.foreign_keys !== 1n)
    throw new Error('SQLite 迁移要求启用外键')

  // 先取得数据库写锁，再读版本，避免两个启动进程同时判断为新库。
  db.query('BEGIN IMMEDIATE').run()
  try {
    const version = db
      .query<{ user_version: bigint }, []>('PRAGMA main.user_version')
      .get()?.user_version
    const id = db
      .query<{ application_id: bigint }, []>('PRAGMA main.application_id')
      .get()?.application_id
    if (version === undefined || id === undefined)
      throw new Error('无法读取 SQLite 数据库身份或版本')
    if (version < 0n || version > latestVersion)
      throw new Error(`不支持的 Harness SQLite 迁移版本：${version}`)

    if (version === 0n) {
      const existing = db
        .query('SELECT 1 FROM main.sqlite_schema LIMIT 1')
        .get()
      if (id !== 0n || existing !== null)
        throw new Error('SQLite 数据库含未登记的 Schema 或应用标记')
    } else if (id !== applicationId) {
      throw new Error('SQLite 数据库不属于 GensideAI Harness')
    }

    if (version < latestVersion) {
      for (const sql of harnessMigrations.slice(Number(version))) {
        // 沿用 Drizzle 的显式语句边界。预编译语句会报告 exec 可能漏报的 DDL 执行错误。
        for (const text of sql.split('--> statement-breakpoint')) {
          const statement = db.prepare(text)
          try {
            statement.run()
          } finally {
            statement.finalize()
          }
        }
      }
      if (version === 0n)
        db.query(`PRAGMA main.application_id = ${applicationId}`).run()
      db.query(`PRAGMA main.user_version = ${latestVersion}`).run()
    }
    db.query('COMMIT').run()
  } catch (error) {
    // 某些 SQLite 错误会自行回滚。只收尾仍由本次迁移持有的事务。
    if (db.inTransaction) {
      try {
        db.query('ROLLBACK').run()
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'SQLite 迁移失败且回滚失败',
        )
      }
    }
    throw error
  }
}
