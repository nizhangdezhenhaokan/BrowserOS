/** 使用真实 SQLite 验证迁移与版本标记在同一事务内提交。 */
import { expect, test } from 'bun:test'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteStorage } from '../src/create-sqlite-storage'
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
import {
  caller,
  scope,
  sqliteOptions,
  withSqliteFile,
} from './fixtures/core-sqlite-harness'
import {
  fakeOutput,
  invocationId,
  openToolHarness,
  toolHost,
} from './fixtures/sqlite-tool-ledger-harness'

const memory = {
  path: ':memory:',
  journalMode: 'wal',
  busyTimeoutMs: 0,
} as const
const latestVersion = 29n

test('v28 升级保留原数据，设置和请求回执唯一索引一同建立', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 28))
      for (const statement of migration.split('--> statement-breakpoint'))
        db.query(statement).run()
    db.exec(
      "PRAGMA application_id=0x47485354; PRAGMA user_version=28; INSERT INTO harness_expert_settings VALUES ('p','s','reports','v1',0,1)",
    )
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(29n)
    expect(
      db.query('SELECT enabled FROM harness_expert_settings').get(),
    ).toEqual({ enabled: 0n })
    expect(
      db.query('SELECT COUNT(*) AS n FROM harness_plugin_settings').get(),
    ).toEqual({ n: 0n })
    expect(
      db
        .query(
          "SELECT name FROM sqlite_schema WHERE name='harness_plugin_setting_latest'",
        )
        .get(),
    ).not.toBeNull()
  } finally {
    connection.close()
  }
})

test('v27 原地升级只增加可空来源统计，DDL 与版本同事务回滚', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 27))
      for (const statement of migration.split('--> statement-breakpoint'))
        db.query(statement).run()
    db.exec('PRAGMA application_id=0x47485354; PRAGMA user_version=27;')
    const column = () =>
      db
        .query(
          "SELECT name FROM pragma_table_info('harness_model_attempts') WHERE name='context_evidence_json'",
        )
        .get()
    expect(column()).toBeNull()
    db.exec('BEGIN')
    try {
      const upgrade = harnessMigrations[27]
      if (!upgrade) throw Error('缺少 v28')
      db.exec(upgrade)
      expect(column()).not.toBeNull()
    } finally {
      db.exec('ROLLBACK')
    }
    expect(column()).toBeNull()
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 27n })
    migrateSqliteStorage(connection)
    expect(column()).toEqual({ name: 'context_evidence_json' })
    expect(db.query('PRAGMA user_version').get()).toEqual({
      user_version: latestVersion,
    })
  } finally {
    connection.close()
  }
})

test('v26 升级保留原注册和移除归档，历史回执不触发自动换版', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 26))
      for (const statement of migration.split('--> statement-breakpoint'))
        db.query(statement).run()
    db.exec('PRAGMA application_id=0x47485354; PRAGMA user_version=26;')
    const keys = Array.from({ length: 9 }, () => crypto.randomUUID())
    db.query(
      "INSERT INTO harness_expert_registrations VALUES ('p','s','known','v1',?,?,?,?)",
    ).run('a'.repeat(64), ...keys.slice(0, 3))
    db.query(
      "INSERT INTO harness_expert_unregistrations VALUES ('p','s','known','v1',?,?,?,?,0,?,?,?)",
    ).run('a'.repeat(64), ...keys.slice(3))
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(
      db
        .query('SELECT discovery_id FROM harness_expert_registrations')
        .values(),
    ).toEqual([keys.slice(2, 3)])
    expect(
      db
        .query(
          'SELECT discovery_id,removal_request_id FROM harness_expert_unregistrations',
        )
        .values(),
    ).toEqual([keys.slice(5, 7)])
    expect(
      db.query('SELECT * FROM harness_expert_config_changes').all(),
    ).toEqual([])
  } finally {
    connection.close()
  }
})

test('v25 升级保留已注册但禁用的原配置和回执，不凭空生成移除记录', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 25))
      for (const statement of migration.split('--> statement-breakpoint'))
        db.query(statement).run()
    db.exec(`PRAGMA application_id = 0x47485354; PRAGMA user_version=25;
 INSERT INTO harness_expert_settings VALUES ('p','s','known','v1',0,1);`)
    const keys = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
    db.query(
      "INSERT INTO harness_expert_registrations VALUES ('p','s','known','v1',?,?,?,?)",
    ).run('a'.repeat(64), ...keys)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(
      db.query('SELECT enabled,revision FROM harness_expert_settings').values(),
    ).toEqual([[0n, 1n]])
    expect(
      db
        .query(
          'SELECT request_id,previous_discovery_id,discovery_id FROM harness_expert_registrations',
        )
        .values(),
    ).toEqual([keys])
    expect(
      db.query('SELECT * FROM harness_expert_unregistrations').all(),
    ).toEqual([])
  } finally {
    connection.close()
  }
})

test('v24 升级保留已有启停记录，注册不从启停推断，配置和原请求都必须唯一', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 24))
      for (const statement of migration.split('--> statement-breakpoint'))
        db.query(statement).run()
    db.exec(`PRAGMA application_id = 0x47485354; PRAGMA user_version = 24;
      INSERT INTO harness_expert_settings VALUES ('p','s','known','v1',0,1);`)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(
      db.query('SELECT enabled,revision FROM harness_expert_settings').values(),
    ).toEqual([[0n, 1n]])
    expect(
      db.query('SELECT * FROM harness_expert_registrations').values(),
    ).toEqual([])
    const insert = db.query(
      'INSERT INTO harness_expert_registrations VALUES (?,?,?,?,?,?,?,?)',
    )
    const request = crypto.randomUUID()
    const predecessor = crypto.randomUUID()
    const add = (id: string, key: string, prior: string) =>
      insert.run(
        'p',
        's',
        id,
        'v1',
        'a'.repeat(64),
        key,
        prior,
        crypto.randomUUID(),
      )
    add('first', request, predecessor)
    expect(() =>
      add('first', crypto.randomUUID(), crypto.randomUUID()),
    ).toThrow()
    expect(() => add('other', request, crypto.randomUUID())).toThrow()
    expect(() => add('other', crypto.randomUUID(), predecessor)).toThrow()
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    connection.close()
  }
})

test('v23 升级新增独立专家设置，保留原 Thread，拒绝重复配置行和非法版本', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 23))
      for (const statement of migration.split('--> statement-breakpoint'))
        db.query(statement).run()
    db.exec(`PRAGMA application_id = 0x47485354; PRAGMA user_version = 23;
      INSERT INTO harness_threads VALUES ('p','old',0,'root',0,0,NULL,'{}');`)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(db.query('SELECT thread_id FROM harness_threads').values()).toEqual([
      ['old'],
    ])
    expect(db.query('SELECT * FROM harness_expert_settings').values()).toEqual(
      [],
    )
    const insert = db.query(
      'INSERT INTO harness_expert_settings VALUES (?,?,?,?,?,?)',
    )
    insert.run('p', 's', 'known', 'v1', 0, 1)
    expect(() => insert.run('p', 's', 'known', 'v1', 1, 2)).toThrow()
    expect(() => insert.run('p', 's', 'other', 'v1', 0, 0)).toThrow()
    expect(() => insert.run('p', 's', 'other', 'v1', 2, 1)).toThrow()
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    connection.close()
  }
})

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
        ['harness_delegations'],
        ['harness_events'],
        ['harness_expert_config_changes'],
        ['harness_expert_registrations'],
        ['harness_expert_settings'],
        ['harness_expert_tasks'],
        ['harness_expert_unregistrations'],
        ['harness_goal_events'],
        ['harness_goals'],
        ['harness_host_ownership'],
        ['harness_items'],
        ['harness_job_events'],
        ['harness_jobs'],
        ['harness_model_attempts'],
        ['harness_plan_events'],
        ['harness_plans'],
        ['harness_plugin_settings'],
        ['harness_question_events'],
        ['harness_questions'],
        ['harness_threads'],
        ['harness_tool_approvals'],
        ['harness_tool_invocations'],
        ['harness_tool_observations'],
        ['harness_turns'],
        ['harness_workflow_definitions'],
        ['harness_workflow_nodes'],
        ['harness_workflow_runs'],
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
      INSERT INTO harness_tool_invocations VALUES ('call','p','t','turn','s','host','{"origin":{"source":"tool-task","turn":{"threadId":"t","turnId":"turn","agentInstanceId":"agent"},"lineage":{"type":"root"},"itemId":"card"},"status":"prepared"}');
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
      snapshot_json:
        '{"origin":{"source":"tool-task","turn":{"threadId":"t","turnId":"turn","agentInstanceId":"agent"},"lineage":{"type":"root"},"itemId":"card"},"status":"prepared"}',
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
        'claimed','p','t','turn','s','old-host','{"origin":{"source":"tool-task","turn":{"threadId":"t","turnId":"turn","agentInstanceId":"agent"},"lineage":{"type":"root"},"itemId":"card"},"intent":{"context":{"budget":{"accountId":"root"}}}}',1
      ), (
        'unclaimed','p','t','turn','s','old-host','{"origin":{"source":"tool-task","turn":{"threadId":"t","turnId":"turn","agentInstanceId":"agent"},"lineage":{"type":"root"},"itemId":"card"},"intent":{"context":{"budget":{"accountId":"root"}}}}',0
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
      INSERT INTO harness_tool_invocations VALUES ('tool','p','t','turn','s','host','{"origin":{"source":"tool-task","turn":{"threadId":"t","turnId":"turn","agentInstanceId":"agent"},"itemId":"card","lineage":{"type":"root"}}}',1);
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

test('迁移 v12 数据库时保留原 Thread 并追加 Job 表', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 12))
      for (const statement of migration.split('--> statement-breakpoint'))
        db.query(statement).run()
    db.exec('PRAGMA application_id = 0x47485354; PRAGMA user_version = 12')
    db.exec(`
      INSERT INTO harness_threads
        (profile_id, thread_id, archived, origin_kind, updated_at, through_seq, thread_json)
      VALUES ('p', 'existing', 0, 'root', 0, 0, '{}')
    `)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(
      db.query('SELECT profile_id, thread_id FROM harness_threads').values(),
    ).toEqual([['p', 'existing']])
    expect(db.query('SELECT * FROM harness_jobs').all()).toEqual([])
    expect(db.query('SELECT * FROM harness_job_events').all()).toEqual([])
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    connection.close()
  }
})

test('迁移 v13 时保留 Agent Job 原检查点并建立 Workflow 仓储', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 13))
      for (const statement of migration.split('--> statement-breakpoint'))
        db.query(statement).run()
    db.exec(`
      PRAGMA application_id = 0x47485354;
      PRAGMA user_version = 13;
      BEGIN;
      INSERT INTO harness_threads VALUES ('p', 't', 0, 'root', 0, 0, NULL, '{}');
      INSERT INTO harness_jobs
        (profile_id, subject_id, job_id, job_request_id, thread_id, turn_request_id,
         request_json, priority, status, eligible_at, seq, created_at, updated_at)
      VALUES ('p', 's', 'job', 'request', 't', 'turn-key', '{}', 0, 'queued', 0, 1, 'now', 'now');
      INSERT INTO harness_job_events VALUES ('p', 'job', 1, 'job-event', '{}');
      COMMIT;
    `)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(
      db.query('SELECT job_id, status FROM harness_jobs').values(),
    ).toEqual([['job', 'queued']])
    expect(
      db.query('SELECT event_id FROM harness_job_events').values(),
    ).toEqual([['job-event']])
    expect(db.query('SELECT * FROM harness_workflow_runs').all()).toEqual([])
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    connection.close()
  }
})

// v21 升级增加 Plan 表，同时保留原 Job、Workflow 及 Goal。
test.each([14, 19, 20, 21, 22] as const)(
  '迁移 v%s 保留单节点运行、Job 认领及原事件水位',
  async (version) => {
    const connection = await openSqliteConnection(memory)
    try {
      const { db } = connection
      for (const migration of harnessMigrations.slice(0, version))
        for (const statement of migration.split('--> statement-breakpoint'))
          db.query(statement).run()
      db.exec(`
      PRAGMA application_id = 0x47485354;
      PRAGMA user_version = ${version};
      BEGIN;
      INSERT INTO harness_threads VALUES ('p', 't', 0, 'root', 0, 0, NULL, '{}');
      INSERT INTO harness_jobs
        (profile_id, subject_id, job_id, job_request_id, thread_id, turn_request_id,
         request_json, priority, status, claim_token, eligible_at, seq, created_at, updated_at${version >= 20 ? ', kind' : ''})
      VALUES ('p', 's', 'job', 'workflow:run:head', 't', 'turn-key', '{}', 0, 'claimed', 'original-claim', 0, 1, 'now', 'now'${version >= 20 ? ", 'agent'" : ''});
      INSERT INTO harness_job_events VALUES ('p', 'job', 1, 'job-event', '{}');
      INSERT INTO harness_workflow_definitions VALUES ('p', 's', 'flow', 'r1', '{}');
      INSERT INTO harness_workflow_runs (profile_id, subject_id, thread_id, run_id, request_id, workflow_id, revision, node_id, created_at)
      VALUES ('p', 's', 't', 'run', 'request', 'flow', 'r1', 'head', 'now');
      INSERT INTO harness_workflow_nodes (profile_id, subject_id, thread_id, run_id, node_id, job_id, job_request_id${version >= 19 ? ', job_thread_id' : ''})
      VALUES ('p', 's', 't', 'run', 'head', 'job', 'workflow:run:head'${version >= 19 ? ", 't'" : ''});
      ${
        version >= 21
          ? `
        INSERT INTO harness_goals (profile_id, subject_id, thread_id, goal_id, request_id, job_id,
          job_request_id, revision, job_seq, request_json, snapshot_json)
        VALUES ('p', 's', 't', 'goal', 'original', 'job', 'workflow:run:head', 1, 1, '{}', '{}');
        INSERT INTO harness_goal_events VALUES ('p', 'goal', 1, 'goal-event', '{}');
      `
          : ''
      }
      ${
        version >= 22
          ? `
        INSERT INTO harness_plans (profile_id, subject_id, thread_id, plan_id, request_id, revision,
          seq, status, confirmation_id, workflow_run_id, original_json, state_json)
        VALUES ('p', 's', 't', 'plan', 'plan-request', 1, 2, 'submitted', 'confirmation', 'run', '{}', '{}');
        INSERT INTO harness_plan_events VALUES ('p', 'plan', 1, 'plan-created', '{}'), ('p', 'plan', 2, 'plan-confirmed', '{}');
      `
          : ''
      }
      COMMIT;
    `)
      migrateSqliteStorage(connection)
      expect(readHeader(connection).user_version).toBe(latestVersion)
      expect(
        db
          .query(
            'SELECT run_id, request_id, revision, node_id FROM harness_workflow_runs',
          )
          .values(),
      ).toEqual([['run', 'request', 'r1', 'head']])
      expect(
        db
          .query(
            'SELECT position, job_id, source_item_id FROM harness_workflow_nodes',
          )
          .all(),
      ).toEqual([{ position: 0n, job_id: 'job', source_item_id: null }])
      expect(
        db.query('SELECT job_id, seq FROM harness_job_events').values(),
      ).toEqual([['job', 1n]])
      expect(
        db
          .query(
            'SELECT kind, status, claim_token, turn_request_id, workflow_run_id FROM harness_jobs',
          )
          .get(),
      ).toEqual({
        kind: 'agent',
        status: 'claimed',
        claim_token: 'original-claim',
        turn_request_id: 'turn-key',
        workflow_run_id: null,
      })
      if (version >= 21)
        expect(
          db
            .query('SELECT goal_id, job_id, job_seq FROM harness_goals')
            .values(),
        ).toEqual([['goal', 'job', 1n]])
      expect(
        db
          .query(
            'SELECT plan_id, workflow_run_id, confirmation_id, seq FROM harness_plans',
          )
          .values(),
      ).toEqual(version >= 22 ? [['plan', 'run', 'confirmation', 2n]] : [])
      expect(
        db.query('SELECT question_id FROM harness_questions').all(),
      ).toEqual([])
      expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      connection.close()
    }
  },
)

test('迁移 v15 保留顺序 Workflow 的取消标记和第二节点输入检查点', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 15))
      for (const statement of migration.split('--> statement-breakpoint'))
        db.query(statement).run()
    db.exec(`
      PRAGMA application_id = 0x47485354;
      PRAGMA user_version = 15;
      BEGIN;
      INSERT INTO harness_threads VALUES ('p', 't', 0, 'root', 0, 0, NULL, '{}');
      INSERT INTO harness_events VALUES ('p','t',1,'turn-created',1,'{}'),('p','t',2,'item-completed',1,'{}');
      INSERT INTO harness_turns VALUES ('p','t','first-turn','first-request',1,'completed','{}');
      INSERT INTO harness_items
        (profile_id, thread_id, item_id, turn_id, created_seq, last_seq, item_json)
      VALUES ('p','t','first-item','first-turn',2,2,'{}');
      INSERT INTO harness_jobs
        (profile_id, subject_id, job_id, job_request_id, thread_id, turn_request_id,
         turn_id, request_json, priority, status, eligible_at, seq, created_at, updated_at)
      VALUES
        ('p','s','first-job','workflow:run:head','t','first-request','first-turn','{}',0,'completed',0,3,'now','now'),
        ('p','s','next-job','workflow:run:tail','t','next-request',NULL,'{}',0,'cancelled',0,1,'now','now');
      INSERT INTO harness_job_events VALUES
        ('p','first-job',3,'first-job-event','{}'),('p','next-job',1,'next-job-event','{}');
      INSERT INTO harness_workflow_definitions VALUES ('p','s','flow','r1','{}');
      INSERT INTO harness_workflow_runs VALUES ('p','s','t','run','request','flow','r1','head','now',1);
      INSERT INTO harness_workflow_nodes
        (profile_id,subject_id,thread_id,run_id,node_id,position,job_id,job_request_id,
         source_job_seq,source_turn_id,source_item_id,source_item_seq)
      VALUES
        ('p','s','t','run','head',0,'first-job','workflow:run:head',NULL,NULL,NULL,NULL),
        ('p','s','t','run','tail',1,'next-job','workflow:run:tail',3,'first-turn','first-item',2);
      COMMIT;
    `)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(
      db.query('SELECT cancel_requested FROM harness_workflow_runs').values(),
    ).toEqual([[1n]])
    expect(
      db
        .query<
          {
            kind: string
            job_id: string
            turn_id: string | null
            turn_request_id: string | null
            source_job_seq: bigint | null
            source_turn_id: string | null
            source_item_id: string | null
            source_item_seq: bigint | null
          },
          []
        >(`
      SELECT kind,job_id,turn_id,turn_request_id,source_job_seq,source_turn_id,source_item_id,source_item_seq
      FROM harness_workflow_nodes ORDER BY position
    `)
        .all(),
    ).toEqual([
      {
        kind: 'agent',
        job_id: 'first-job',
        turn_id: null,
        turn_request_id: null,
        source_job_seq: null,
        source_turn_id: null,
        source_item_id: null,
        source_item_seq: null,
      },
      {
        kind: 'agent',
        job_id: 'next-job',
        turn_id: null,
        turn_request_id: null,
        source_job_seq: 3n,
        source_turn_id: 'first-turn',
        source_item_id: 'first-item',
        source_item_seq: 2n,
      },
    ])
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    connection.close()
  }
})

test('迁移 v16 为原单工具节点保留实际 Thread 和 Turn', async () => {
  const connection = await openSqliteConnection(memory)
  try {
    const { db } = connection
    for (const migration of harnessMigrations.slice(0, 16))
      for (const statement of migration.split('--> statement-breakpoint'))
        db.query(statement).run()
    db.exec(`
      PRAGMA application_id = 0x47485354;
      PRAGMA user_version = 16;
      BEGIN;
      INSERT INTO harness_threads VALUES ('p','t',0,'root',0,0,NULL,'{}');
      INSERT INTO harness_events VALUES ('p','t',1,'tool-created',1,'{}');
      INSERT INTO harness_turns VALUES ('p','t','tool-turn','workflow-tool:run:tool',1,'completed','{}');
      INSERT INTO harness_workflow_definitions VALUES ('p','s','flow','r1','{}');
      INSERT INTO harness_workflow_runs VALUES ('p','s','t','run','request','flow','r1','tool','now',1);
      INSERT INTO harness_workflow_nodes
        (profile_id,subject_id,thread_id,run_id,node_id,position,kind,turn_id,turn_request_id)
      VALUES ('p','s','t','run','tool',0,'tool-task','tool-turn','workflow-tool:run:tool');
      COMMIT;
    `)
    migrateSqliteStorage(connection)
    expect(readHeader(connection).user_version).toBe(latestVersion)
    expect(
      db
        .query(`
      SELECT thread_id, tool_thread_id, turn_id, turn_request_id
      FROM harness_workflow_nodes WHERE kind = 'tool-task'
    `)
        .values(),
    ).toEqual([['t', 't', 'tool-turn', 'workflow-tool:run:tool']])
    expect(
      db.query('SELECT cancel_requested FROM harness_workflow_runs').values(),
    ).toEqual([[1n]])
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    connection.close()
  }
})

test.each([null, 'matched', 'not_matched'] as const)(
  '迁移 v17/v18 保留跨 Thread 工具关联、检查点与条件结果 %s',
  async (condition) => {
    const connection = await openSqliteConnection(memory)
    try {
      const { db } = connection
      for (const migration of harnessMigrations.slice(0, 17))
        for (const statement of migration.split('--> statement-breakpoint'))
          db.query(statement).run()
      db.exec(`
      PRAGMA application_id = 0x47485354;
      PRAGMA user_version = 17;
      BEGIN;
      INSERT INTO harness_threads VALUES ('p','source',0,'root',0,0,NULL,'{}'),('p','tool',0,'root',0,0,NULL,'{}');
      INSERT INTO harness_events VALUES
        ('p','source',1,'agent-created',1,'{}'),
        ('p','source',2,'agent-output',1,'{}'),
        ('p','tool',1,'tool-created',1,'{}');
      INSERT INTO harness_turns VALUES
        ('p','source','agent-turn','agent-request',1,'completed','{}'),
        ('p','tool','tool-turn','workflow-tool:run:tail',1,'completed','{}');
      INSERT INTO harness_items
        (profile_id,thread_id,item_id,turn_id,created_seq,last_seq,item_json)
      VALUES ('p','source','agent-item','agent-turn',2,2,'{}');
      INSERT INTO harness_jobs
        (profile_id,subject_id,job_id,job_request_id,thread_id,turn_request_id,
         turn_id,request_json,priority,status,eligible_at,seq,created_at,updated_at)
      VALUES ('p','s','agent-job','workflow:run:head','source','agent-request',
        'agent-turn','{}',0,'completed',0,3,'now','now');
      INSERT INTO harness_job_events VALUES ('p','agent-job',3,'agent-job-event','{}');
      INSERT INTO harness_workflow_definitions VALUES ('p','s','flow','r1','{}');
      INSERT INTO harness_workflow_runs VALUES ('p','s','source','run','request','flow','r1','head','now',0);
      INSERT INTO harness_workflow_nodes
        (profile_id,subject_id,thread_id,run_id,node_id,position,job_id,job_request_id,kind,
         tool_thread_id,turn_id,turn_request_id,source_job_seq,source_turn_id,source_item_id,source_item_seq)
      VALUES
        ('p','s','source','run','head',0,'agent-job','workflow:run:head','agent',NULL,NULL,NULL,NULL,NULL,NULL,NULL),
        ('p','s','source','run','tail',1,NULL,NULL,'tool-task','tool','tool-turn','workflow-tool:run:tail',
         3,'agent-turn','agent-item',2);
      COMMIT;
    `)
      if (condition) {
        const migration = harnessMigrations[17]
        if (!migration) throw new Error('缺少 v18 迁移')
        db.exec('BEGIN')
        for (const statement of migration.split('--> statement-breakpoint'))
          db.query(statement).run()
        db.query(`
        UPDATE harness_workflow_nodes SET condition_result = ?, turn_id = ? WHERE position = 1
      `).run(condition, condition === 'matched' ? 'tool-turn' : null)
        db.exec('PRAGMA user_version = 18; COMMIT')
      }
      migrateSqliteStorage(connection)
      expect(readHeader(connection).user_version).toBe(latestVersion)
      const tool = db.query(`
      SELECT thread_id, tool_thread_id, turn_id, condition_result, source_job_seq, source_turn_id, source_item_id, source_item_seq
        FROM harness_workflow_nodes WHERE position = 1
    `)
      expect(tool.get()).toEqual({
        thread_id: 'source',
        tool_thread_id: 'tool',
        turn_id: condition === 'not_matched' ? null : 'tool-turn',
        condition_result: condition,
        source_job_seq: 3n,
        source_turn_id: 'agent-turn',
        source_item_id: 'agent-item',
        source_item_seq: 2n,
      })
      expect(() =>
        db
          .query(
            'UPDATE harness_workflow_nodes SET condition_result = ? WHERE position = 1',
          )
          .run(condition === 'not_matched' ? 'matched' : 'not_matched'),
      ).toThrow()
      expect(
        db
          .query(
            'SELECT job_thread_id, job_id FROM harness_workflow_nodes WHERE position = 0',
          )
          .get(),
      ).toEqual({ job_thread_id: 'source', job_id: 'agent-job' })
      expect(() =>
        db
          .query(
            "UPDATE harness_workflow_nodes SET condition_result = 'matched' WHERE position = 0",
          )
          .run(),
      ).toThrow()
      expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      connection.close()
    }
  },
)

test('v9 工具、原审批、占用与逐版本效果外键随来源迁移，非法来源整批回滚', async () => {
  await withSqliteFile(async (path) => {
    // 用真实执行产生审批消费、占用及单独保留的效果证据，再装入固定的 v9 表结构。
    const sourcePath = `${path}.source`
    const harness = await openToolHarness(sourcePath, {
      approvalRequired: true,
      execute: async () => ({ ...fakeOutput, value: 'invalid' }),
      async wait(ledger, request, signal) {
        const { approvalId, threadId, turnId, invocationId } = request
        const receipt = await ledger.respondApproval(
          caller(toolHost),
          {
            approvalId,
            threadId,
            turnId,
            invocationId,
            decision: 'approve_once',
          },
          signal,
        )
        if (receipt.status !== 'committed') throw new Error('缺少旧审批决定')
        return receipt.value
      },
    })
    const source = async () => {
      try {
        const run = harness.executor.execute(harness.request)
        await run.finished
        const snapshot = await harness.executor.read(harness.query)
        if (snapshot?.status !== 'dispatched') throw new Error('缺少原工具效果')
        const approval = await harness.ledger.readApproval(harness.query)
        const evidence = await harness.storage.persistence.read(
          scope(toolHost, 'read'),
          (v) => v.toolInvocations.evidence(invocationId, snapshot.revision),
        )
        if (!approval?.consumption) throw new Error('缺少旧审批消费')
        const consumptionId = approval.consumption.consumptionId
        expect(evidence).toMatchObject({
          claimed: true,
          observation: { effects: fakeOutput.effects },
        })
        return { snapshot, approval, evidence, consumptionId }
      } finally {
        await harness.close()
      }
    }
    const expected = await source()
    const original = await openSqliteConnection({ ...memory, path })
    const db = original.db
    try {
      for (const migration of harnessMigrations.slice(0, 9))
        for (const stmt of migration.split('--> statement-breakpoint'))
          db.query(stmt).run()
      db.exec('PRAGMA application_id = 0x47485354; PRAGMA user_version = 9')
      db.query('ATTACH DATABASE ? AS fixture').run(sourcePath)
      for (const table of [
        'harness_threads',
        'harness_events',
        'harness_turns',
      ])
        db.exec(`INSERT INTO main.${table} SELECT * FROM fixture.${table}`)
      db.exec(
        'INSERT INTO main.harness_tool_invocations SELECT invocation_id,profile_id,thread_id,turn_id,subject_id,host_epoch,snapshot_json,dispatch_claimed FROM fixture.harness_tool_invocations',
      )
      for (const table of [
        'harness_tool_approvals',
        'harness_tool_observations',
      ])
        db.exec(`INSERT INTO main.${table} SELECT * FROM fixture.${table}`)
      db.exec('DETACH fixture')
      db.exec(
        "INSERT INTO harness_tool_invocations SELECT 'bad',profile_id,thread_id,turn_id,subject_id,host_epoch,'{}',0 FROM harness_tool_invocations",
      )
      expect(() => migrateSqliteStorage(original)).toThrow()
      expect(readHeader(original).user_version).toBe(9n)
      expect(
        db.query('SELECT consumption_id FROM harness_tool_approvals').values(),
      ).toEqual([[expected.consumptionId]])
      db.exec("DELETE FROM harness_tool_invocations WHERE invocation_id='bad'")
      migrateSqliteStorage(original)
      expect(readHeader(original).user_version).toBe(latestVersion)
      expect(
        db
          .query(
            'SELECT source, client_id,audit_id FROM harness_tool_invocations',
          )
          .get(),
      ).toEqual({ source: 'model', client_id: null, audit_id: null })
      expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      original.close()
    }
    const storage = await createSqliteStorage(sqliteOptions(path, 'current'))
    try {
      const recovered = await storage.persistence.read(
        scope('current', 'read'),
        async (view) => ({
          snapshot: await view.toolInvocations.read(invocationId),
          approval: await view.toolApprovals.read(invocationId),
          evidence: await view.toolInvocations.evidence(
            invocationId,
            expected.snapshot.revision,
          ),
        }),
      )
      expect(recovered).toEqual({
        snapshot: expected.snapshot,
        approval: expected.approval,
        evidence: expected.evidence,
      })
    } finally {
      await storage.owner.close()
    }
  })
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
