/** 使用真实 SQLite 验证迁移与版本标记在同一事务内提交。 */
import { expect, test } from 'bun:test'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initialSchema from '../src/migrations/0001-harness.sql' with {
  type: 'text',
}
import hostOwnership from '../src/migrations/0002-host-ownership.sql' with {
  type: 'text',
}
import toolInvocations from '../src/migrations/0003-tool-invocations.sql' with {
  type: 'text',
}
import toolApprovals from '../src/migrations/0004-tool-approvals.sql' with {
  type: 'text',
}
import toolDispatchBudgetIndex from '../src/migrations/0005-tool-dispatch-budget-index.sql' with {
  type: 'text',
}
import { harnessMigrations } from '../src/migrations/manifest'
import {
  openSqliteConnection,
  type SqliteConnection,
} from '../src/sqlite/connection'
import { migrateSqliteStorage } from '../src/sqlite/migrate'

const memory = {
  path: ':memory:',
  journalMode: 'wal',
  busyTimeoutMs: 0,
} as const
const latestVersion = 9n

function readHeader({ db }: SqliteConnection) {
  return {
    application_id: db
      .query<{ application_id: bigint }, []>('PRAGMA main.application_id')
      .get()?.application_id,
    user_version: db
      .query<{ user_version: bigint }, []>('PRAGMA main.user_version')
      .get()?.user_version,
  }
}

test('首次建库后重开，业务数据和版本均保留', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'harness-migration-'))
  const path = join(directory, 'harness.sqlite')
  const options = { ...memory, path }
  try {
    const first = await openSqliteConnection(options)
    try {
      migrateSqliteStorage(first)
      expect(readHeader(first)).toEqual({
        application_id: 0x47485354n,
        user_version: latestVersion,
      })
      expect(
        first.db
          .query(
            "SELECT name FROM main.sqlite_schema WHERE type = 'table' ORDER BY name",
          )
          .values(),
      ).toEqual([
        ['harness_admissions'],
        ['harness_checkpoints'],
        ['harness_context_compactions'],
        ['harness_events'],
        ['harness_host_ownership'],
        ['harness_items'],
        ['harness_model_attempts'],
        ['harness_threads'],
        ['harness_tool_approvals'],
        ['harness_tool_invocations'],
        ['harness_tool_observations'],
        ['harness_turns'],
      ])
      first.db.exec(
        `INSERT INTO harness_threads VALUES ('p', 't', 0, 'root', 0, 0, NULL, '{}')`,
      )
    } finally {
      first.close()
    }

    const reopened = await openSqliteConnection(options)
    try {
      migrateSqliteStorage(reopened)
      expect(readHeader(reopened)).toEqual({
        application_id: 0x47485354n,
        user_version: latestVersion,
      })
      expect(
        reopened.db.query('SELECT thread_id FROM harness_threads').get(),
      ).toEqual({ thread_id: 't' })
    } finally {
      reopened.close()
    }
  } finally {
    await rm(path, { force: true })
    await rmdir(directory)
  }
})

test('版本 1 升级到当前版本，保留业务数据并建立空闲的 Host 资格', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    // 固定旧版真实迁移作为夹具，生产迁移器仍只使用 manifest。
    for (const sql of initialSchema.split('--> statement-breakpoint')) {
      db.query(sql).run()
    }
    db.query(`PRAGMA main.application_id = ${0x47485354}`).run()
    db.query('PRAGMA main.user_version = 1').run()
    db.query(
      "INSERT INTO harness_threads VALUES ('p','legacy',0,'root',0,0,NULL,'{}')",
    ).run()

    migrateSqliteStorage(connection)
    expect(readHeader(connection)).toEqual({
      application_id: 0x47485354n,
      user_version: latestVersion,
    })
    expect(db.query('SELECT thread_id FROM harness_threads').get()).toEqual({
      thread_id: 'legacy',
    })
    expect(
      db
        .query('SELECT generation, host_epoch FROM harness_host_ownership')
        .get(),
    ).toEqual({
      generation: 0n,
      host_epoch: null,
    })
  } finally {
    connection.close()
  }
})

test('版本 2 升级到当前版本，保留旧 Turn 和已授予的 Host 资格', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    // 从真实旧迁移建立基线，升级只追加工具调用表。
    for (const migration of [initialSchema, hostOwnership]) {
      for (const sql of migration.split('--> statement-breakpoint')) {
        db.query(sql).run()
      }
    }
    db.exec(`
      PRAGMA main.application_id = ${0x47485354};
      PRAGMA main.user_version = 2;
      INSERT INTO harness_threads VALUES ('p', 't', 0, 'root', 0, 2, NULL, '{}');
      INSERT INTO harness_events VALUES ('p', 't', 2, 'event', 1, '{}');
      INSERT INTO harness_turns VALUES ('p', 't', 'turn', 'request', 2, 'completed', '{}');
      UPDATE harness_host_ownership SET generation = 7, host_epoch = 'old-host';
    `)

    migrateSqliteStorage(connection)
    expect(readHeader(connection)).toEqual({
      application_id: 0x47485354n,
      user_version: latestVersion,
    })
    expect(db.query('SELECT turn_id, status FROM harness_turns').get()).toEqual(
      {
        turn_id: 'turn',
        status: 'completed',
      },
    )
    expect(
      db
        .query('SELECT generation, host_epoch FROM harness_host_ownership')
        .get(),
    ).toEqual({ generation: 7n, host_epoch: 'old-host' })
    expect(db.query('SELECT * FROM harness_tool_invocations').all()).toEqual([])
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    connection.close()
  }
})

test('版本 3 已接纳的调用升级后仍保留准备快照和未占用状态', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of [initialSchema, hostOwnership, toolInvocations]) {
      for (const sql of migration.split('--> statement-breakpoint'))
        db.query(sql).run()
    }
    db.exec(`
      PRAGMA main.application_id = ${0x47485354};
      PRAGMA main.user_version = 3;
      INSERT INTO harness_threads VALUES ('p','t',0,'root',0,2,NULL,'{}');
      INSERT INTO harness_events VALUES ('p','t',2,'event',1,'{}');
      INSERT INTO harness_turns VALUES ('p','t','turn','request',2,'created','{}');
      INSERT INTO harness_tool_invocations VALUES ('call','p','t','turn','s','host','{"status":"prepared"}');
    `)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(
      db
        .query(
          'SELECT invocation_id, snapshot_json, dispatch_claimed FROM harness_tool_invocations',
        )
        .get(),
    ).toEqual({
      invocation_id: 'call',
      snapshot_json: '{"status":"prepared"}',
      dispatch_claimed: 0n,
    })
    expect(db.query('SELECT * FROM harness_tool_approvals').all()).toEqual([])
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    connection.close()
  }
})

test('版本 4 的已占用调用纳入预算索引，原证据保留', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of [
      initialSchema,
      hostOwnership,
      toolInvocations,
      toolApprovals,
    ]) {
      for (const sql of migration.split('--> statement-breakpoint'))
        db.query(sql).run()
    }
    db.exec(`
      PRAGMA main.application_id = ${0x47485354};
      PRAGMA main.user_version = 4;
      INSERT INTO harness_threads VALUES ('p','t',0,'root',0,2,NULL,'{}');
      INSERT INTO harness_events VALUES ('p','t',2,'event',1,'{}');
      INSERT INTO harness_turns VALUES ('p','t','turn','request',2,'running','{}');
      INSERT INTO harness_tool_invocations VALUES (
        'claimed','p','t','turn','s','old-host','{"intent":{"context":{"budget":{"accountId":"root"}}}}',1
      ), (
        'unclaimed','p','t','turn','s','old-host','{"intent":{"context":{"budget":{"accountId":"root"}}}}',0
      );
    `)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(
      db
        .query(`SELECT invocation_id FROM harness_tool_invocations
      INDEXED BY harness_tool_dispatch_budget_idx
      WHERE profile_id = 'p' AND dispatch_claimed = 1
        AND json_extract(snapshot_json, '$.intent.context.budget.accountId') = 'root'`)
        .all(),
    ).toEqual([{ invocation_id: 'claimed' }])
  } finally {
    connection.close()
  }
})

test('版本 5 升级保留原工具记录，模型历史不会从旧摘要补造', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    // 使用真实旧迁移，确认只追加私有模型表和索引。
    for (const migration of [
      initialSchema,
      hostOwnership,
      toolInvocations,
      toolApprovals,
      toolDispatchBudgetIndex,
    ]) {
      for (const sql of migration.split('--> statement-breakpoint'))
        db.query(sql).run()
    }
    db.exec(`
      PRAGMA main.application_id = ${0x47485354};
      PRAGMA main.user_version = 5;
      INSERT INTO harness_threads VALUES ('p','t',0,'root',0,2,NULL,'{}');
      INSERT INTO harness_events VALUES ('p','t',2,'event',1,'{}');
      INSERT INTO harness_turns VALUES ('p','t','turn','request',2,'completed','{}');
      INSERT INTO harness_tool_invocations VALUES ('tool','p','t','turn','s','host','{}',1);
    `)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(db.query('SELECT * FROM harness_model_attempts').all()).toEqual([])
    expect(
      db
        .query(
          'SELECT invocation_id, dispatch_claimed FROM harness_tool_invocations',
        )
        .all(),
    ).toEqual([{ invocation_id: 'tool', dispatch_claimed: 1n }])
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    connection.close()
  }
})

test('版本 6 升级保留私有模型记录并新增空检查点表', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    // 逐条执行升级前的迁移，保留原模型账本记录。
    for (const migration of harnessMigrations.slice(0, 6)) {
      for (const sql of migration.split('--> statement-breakpoint'))
        db.query(sql).run()
    }
    db.exec(`
      PRAGMA main.application_id = ${0x47485354};
      PRAGMA main.user_version = 6;
      INSERT INTO harness_threads VALUES ('p','t',0,'root',0,2,NULL,'{}');
      INSERT INTO harness_events VALUES ('p','t',2,'event',1,'{}');
      INSERT INTO harness_turns VALUES ('p','t','turn','request',2,'completed','{}');
      INSERT INTO harness_model_attempts VALUES ('p','t','turn','model-request',1,'s','h','a',0,'{}',NULL);
    `)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(
      db
        .query(
          'SELECT model_request_id, input_upper_bound_tokens FROM harness_model_attempts',
        )
        .all(),
    ).toEqual([
      { model_request_id: 'model-request', input_upper_bound_tokens: null },
    ])
    expect(db.query('SELECT * FROM harness_context_compactions').all()).toEqual(
      [],
    )
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    connection.close()
  }
})

test('版本 8 升级逐 Thread 和投影版本轮转旧检查点，所有原事件保留', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 8)) {
      for (const sql of migration.split('--> statement-breakpoint'))
        db.query(sql).run()
    }
    db.exec(
      `PRAGMA main.application_id = 0x47485354; PRAGMA main.user_version = 8`,
    )
    for (const thread of ['one', 'two']) {
      db.query(
        "INSERT INTO harness_threads VALUES ('p',?,0,'root',0,5,NULL,'{}')",
      ).run(thread)
      for (let seq = 1; seq <= 5; seq++) {
        db.query("INSERT INTO harness_events VALUES ('p',?,?,?,1,'{}')").run(
          thread,
          seq,
          `${thread}-${seq}`,
        )
        for (const version of [1, 2])
          db.query(
            "INSERT INTO harness_checkpoints VALUES ('p',?,?,?,'{}')",
          ).run(thread, version, seq)
      }
    }
    migrateSqliteStorage(connection)
    const remaining = db.query(
      'SELECT through_seq FROM harness_checkpoints WHERE thread_id = ? AND projector_version = ? ORDER BY through_seq',
    )
    for (const thread of ['one', 'two']) {
      for (const version of [1, 2])
        expect(remaining.values(thread, version)).toEqual([[3n], [4n], [5n]])
    }
    expect(db.query('SELECT COUNT(*) FROM harness_events').values()).toEqual([
      [10n],
    ])
  } finally {
    connection.close()
  }
})

test('拒绝未来版本并保留其 Schema 和版本', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    migrateSqliteStorage(connection)
    connection.db.exec(
      'PRAGMA main.user_version = 99; CREATE TABLE future (id INTEGER)',
    )
    expect(() => migrateSqliteStorage(connection)).toThrow(
      '不支持的 Harness SQLite 迁移版本：99',
    )
    expect(readHeader(connection).user_version).toBe(99n)
    expect(
      connection.db
        .query("SELECT name FROM main.sqlite_schema WHERE name = 'future'")
        .get(),
    ).toEqual({ name: 'future' })
    expect(connection.db.inTransaction).toBe(false)
  } finally {
    connection.close()
  }
})

test.each([
  ['已有未登记表', 'CREATE TABLE unrelated (id INTEGER)', '未登记', 0n, 0n],
  ['标记非零且版本为零', 'PRAGMA main.application_id = 42', '未登记', 42n, 0n],
  [
    '相同版本的其他应用',
    'PRAGMA main.application_id = 42; PRAGMA main.user_version = 4',
    '不属于 GensideAI Harness',
    42n,
    4n,
  ],
] as const)('拒绝其他数据库：%s', async (_name, sql, expected, id, version) => {
  const connection = await openSqliteConnection(memory)
  try {
    connection.db.exec(sql)
    const before = connection.db
      .query('SELECT name FROM main.sqlite_schema')
      .all()
    expect(() => migrateSqliteStorage(connection)).toThrow(expected)
    expect(readHeader(connection)).toEqual({
      application_id: id,
      user_version: version,
    })
    expect(
      connection.db.query('SELECT name FROM main.sqlite_schema').all(),
    ).toEqual(before)
    expect(connection.db.inTransaction).toBe(false)
  } finally {
    connection.close()
  }
})

test('DDL 超出页数限制时撤销建表和版本，解除限制后可迁移', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    // 三页能容纳首表及其主键，完整 Schema 所需页数更多。
    expect(db.query('PRAGMA main.max_page_count = 3').get()).toEqual({
      max_page_count: 3n,
    })
    expect(() => migrateSqliteStorage(connection)).toThrow(
      /database or disk is full/i,
    )
    expect(db.query('SELECT name FROM main.sqlite_schema').all()).toEqual([])
    expect(readHeader(connection)).toEqual({
      application_id: 0n,
      user_version: 0n,
    })
    expect(db.inTransaction).toBe(false)

    db.query('PRAGMA main.max_page_count = 1000').get()
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
  } finally {
    connection.close()
  }
})

test('拒绝嵌套迁移，保留调用方的事务和暂存写入', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    db.exec('BEGIN; CREATE TABLE pending (id INTEGER)')
    expect(() => migrateSqliteStorage(connection)).toThrow('需要独占当前连接')
    expect(db.inTransaction).toBe(true)
    expect(db.query('SELECT * FROM pending').all()).toEqual([])
  } finally {
    if (connection.db.inTransaction) connection.db.exec('ROLLBACK')
    connection.close()
  }
})

test('提交遇到另一连接的读锁时，一并回滚 DDL 和文件标记', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'harness-migration-lock-'))
  const path = join(directory, 'harness.sqlite')
  const options = { path, journalMode: 'delete', busyTimeoutMs: 0 } as const
  try {
    const reader = await openSqliteConnection(options)
    try {
      const writer = await openSqliteConnection(options)
      try {
        // DELETE 模式下，已有读事务允许 BEGIN IMMEDIATE，但会阻止提交。
        reader.db.query('BEGIN').run()
        reader.db.query('SELECT name FROM main.sqlite_schema').all()
        expect(() => migrateSqliteStorage(writer)).toThrow(
          /database is locked/i,
        )
        expect(writer.db.inTransaction).toBe(false)
        expect(readHeader(writer)).toEqual({
          application_id: 0n,
          user_version: 0n,
        })
        expect(
          writer.db.query('SELECT name FROM main.sqlite_schema').all(),
        ).toEqual([])
        reader.db.query('ROLLBACK').run()
        migrateSqliteStorage(writer)
        expect(readHeader(writer).user_version).toBe(latestVersion)
      } finally {
        writer.close()
      }
    } finally {
      if (reader.db.inTransaction) reader.db.query('ROLLBACK').run()
      reader.close()
    }
  } finally {
    await rm(path, { force: true })
    await rmdir(directory)
  }
})

test('初始 Schema 拒绝跨 Profile 事件和重复活跃 Turn', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    migrateSqliteStorage(connection)
    const { db } = connection
    // 此处只测试数据库约束，业务 DTO 由各仓储校验。
    db.exec(`
      INSERT INTO harness_threads VALUES ('p', 't', 0, 'root', 0, 0, NULL, '{}');
      INSERT INTO harness_events VALUES ('p', 't', 1, 'e1', 1, '{}'), ('p', 't', 2, 'e2', 1, '{}');
      INSERT INTO harness_turns VALUES ('p', 't', 'a', 'req1', 1, 'cancelling', '{}');
    `)
    expect(() =>
      db.exec(
        "INSERT INTO harness_events VALUES ('other', 't', 3, 'e3', 1, '{}')",
      ),
    ).toThrow(/FOREIGN KEY constraint failed/)
    expect(() =>
      db.exec(
        "INSERT INTO harness_turns VALUES ('p', 't', 'b', 'req2', 2, 'created', '{}')",
      ),
    ).toThrow(/UNIQUE constraint failed/)
    db.exec(`
      UPDATE harness_turns SET status = 'cancelled' WHERE turn_id = 'a';
      INSERT INTO harness_turns VALUES ('p', 't', 'b', 'req2', 2, 'created', '{}');
    `)
    expect(
      db
        .query("SELECT turn_id FROM harness_turns WHERE status = 'created'")
        .get(),
    ).toEqual({ turn_id: 'b' })
  } finally {
    connection.close()
  }
})
