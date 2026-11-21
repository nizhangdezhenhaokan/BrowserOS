/** 直接验证 Bun 与真实 SQLite 的连接配置、失败收尾和关闭行为。 */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import {
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SqliteJournalMode } from '../src/api'
import { openSqliteConnection } from '../src/sqlite/connection'

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'harness-storage-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const journalModes: SqliteJournalMode[] = [
  'wal',
  'delete',
  'truncate',
  'persist',
]

test.each(journalModes)(
  '文件库采用 %s 并可重开读取提交',
  async (journalMode) => {
    const path = join(directory, 'nested', 'harness.sqlite')
    const options = { path, journalMode, busyTimeoutMs: 125 }
    const connection = await openSqliteConnection(options)
    try {
      const { db } = connection
      expect(db.query('PRAGMA main.journal_mode').get()).toEqual({
        journal_mode: journalMode,
      })
      expect(db.query('PRAGMA main.synchronous').get()).toEqual({
        synchronous: journalMode === 'wal' ? 2n : 3n,
      })
      expect(db.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 125n })
      expect(db.query('PRAGMA user_version').get()).toEqual({
        user_version: 0n,
      })
      expect(db.query('SELECT name FROM sqlite_schema').all()).toEqual([])

      // 实际拒绝失效的外键，并保留超过 JS 安全范围的 SQLite 整数。
      db.exec(`
      CREATE TABLE parent (id INTEGER PRIMARY KEY);
      CREATE TABLE child (parent_id INTEGER REFERENCES parent(id));
    `)
      expect(() =>
        db.exec('INSERT INTO child VALUES (9007199254740993)'),
      ).toThrow(/FOREIGN KEY constraint failed/)
      db.exec('INSERT INTO parent VALUES (9007199254740993)')
    } finally {
      connection.close()
    }

    const reopened = await openSqliteConnection(options)
    try {
      expect(reopened.db.query('SELECT id FROM parent').get()).toEqual({
        id: 9007199254740993n,
      })
    } finally {
      reopened.close()
    }
  },
)

test('内存库关闭拒绝在途事务，回滚后释放语句且可重复关闭', async () => {
  const { db, close } = await openSqliteConnection({
    path: ':memory:',
    journalMode: 'wal',
    busyTimeoutMs: 0,
  })
  const statement = db.prepare('SELECT 1')
  try {
    expect(db.query('PRAGMA main.journal_mode').get()).toEqual({
      journal_mode: 'memory',
    })
    db.exec('BEGIN')
    expect(close).toThrow('SQLite 事务尚未结束')
    expect(db.inTransaction).toBe(true)
  } finally {
    if (db.inTransaction) db.exec('ROLLBACK')
    close()
  }
  expect(() => statement.get()).toThrow()
  expect(close).not.toThrow()
})

test('无效日志模式与溢出的锁等待值在触碰文件前拒绝', async () => {
  const path = join(directory, 'nested', 'harness.sqlite')
  await expect(
    openSqliteConnection({
      path,
      journalMode: 'off' as SqliteJournalMode,
      busyTimeoutMs: 0,
    }),
  ).rejects.toThrow('SQLite 日志模式无效')
  await expect(
    openSqliteConnection({ path, journalMode: 'wal', busyTimeoutMs: 2 ** 31 }),
  ).rejects.toThrow('SQLite 锁等待时间超出允许范围')
  await expect(stat(join(directory, 'nested'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

test('配置失败时保留原文件，并允许移走后重新打开', async () => {
  const path = join(directory, 'harness.sqlite')
  const options = { path, journalMode: 'wal', busyTimeoutMs: 0 } as const
  const original = '既有文件内容'.repeat(16)
  await writeFile(path, original)
  await expect(openSqliteConnection(options)).rejects.toThrow(
    /file is not a database/i,
  )
  expect(await readFile(path, 'utf8')).toBe(original)
  await rename(path, join(directory, 'invalid.sqlite'))
  const recovered = await openSqliteConnection(options)
  recovered.close()
})
