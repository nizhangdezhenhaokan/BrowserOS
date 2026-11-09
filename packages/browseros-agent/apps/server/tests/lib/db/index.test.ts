/**
 * @license
 * Copyright 2025 BrowserOS
 */

import { Database as BunDatabase } from 'bun:sqlite'
import { afterEach, describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb, initializeDb } from '../../../src/lib/db'
import { providers } from '../../../src/lib/db/schema'
import { dbProviderStore } from '../../../src/lib/providers/provider-store'
import { dbScheduledJobRunStore } from '../../../src/lib/schedules/run-store'
import { dbScheduledJobStore } from '../../../src/lib/schedules/schedule-store'

describe('database initialization', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    closeDb()
    // Release Bun's remaining SQLite statements before Windows removes the files.
    if (process.platform === 'win32') Bun.gc(true)
    await Promise.all(
      tempDirs.map((dir) =>
        rm(dir, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 50,
        }),
      ),
    )
    tempDirs.length = 0
  })

  it('creates the parent directory, opens sqlite, and runs migrations', () => {
    const dir = mkTempDir()
    const dbPath = join(dir, 'nested', 'browseros.sqlite')

    const handle = initializeDb({ dbPath })
    const rows = handle.db.select().from(providers).all()

    expect(existsSync(dbPath)).toBe(true)
    expect(rows).toEqual([])
  })

  it('is idempotent when initialized twice for the same path', () => {
    const dir = mkTempDir()
    const dbPath = join(dir, 'browseros.sqlite')

    const first = initializeDb({ dbPath })
    const second = initializeDb({ dbPath })

    expect(second).toBe(first)
  })

  it.each([false, true])(
    'repairs a missing provider profile column even when migrations are already recorded (missing migrations: %s)',
    async (missingMigrations) => {
      const dbPath = join(mkTempDir(), 'browseros.sqlite')
      const old = initializeDb({ dbPath })
      old.sqlite.exec(
        "INSERT INTO providers (id, kind, type, name, model_id, context_window, api_key, is_default, created_at, updated_at) VALUES ('existing', 'llm', 'openai-compatible', 'Existing', 'model', 128000, 'saved-key', 1, 1, 1)",
      )
      old.sqlite.exec('DROP INDEX providers_profile_id_idx')
      old.sqlite.exec('ALTER TABLE providers DROP COLUMN profile_id')
      closeDb()

      const options = {
        dbPath,
        ...(missingMigrations && {
          migrationsDir: join(mkTempDir(), 'missing'),
        }),
      }
      initializeDb(options)
      expect(await dbProviderStore.get('existing')).toMatchObject({
        profileId: null,
        isDefault: true,
        hasApiKey: true,
      })
      await dbProviderStore.upsert({
        id: 'new',
        type: 'openai-compatible',
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com',
        modelId: 'deepseek-flash',
        contextWindow: 128000,
        apiKey: 'new-key',
      })
      expect(await dbProviderStore.get('new')).toMatchObject({
        profileId: null,
        name: 'DeepSeek',
        hasApiKey: true,
      })
      await dbProviderStore.upsert({
        id: 'existing',
        type: 'openai-compatible',
        name: 'Renamed',
        modelId: 'model',
        contextWindow: 128000,
        apiKey: '',
      })
      expect(
        await dbProviderStore.getWithCredentials('existing'),
      ).toMatchObject({ apiKey: 'saved-key', isDefault: true })
      closeDb()
      initializeDb(options)
      expect(await dbProviderStore.list()).toHaveLength(2)
    },
  )

  it.each([false, true])(
    'repairs missing schedule profile columns without losing jobs or runs (missing migrations: %s)',
    async (missingMigrations) => {
      const dbPath = join(mkTempDir(), 'browseros.sqlite')
      const old = initializeDb({ dbPath })
      await dbProviderStore.upsert({
        id: 'existing-provider',
        type: 'openai-compatible',
        name: 'Existing',
        modelId: 'model',
        contextWindow: 128000,
      })
      const job = await dbScheduledJobStore.upsert({
        id: 'existing-job',
        name: 'Price monitor',
        query: 'Check the saved product',
        scheduleType: 'daily',
        scheduleTime: '09:00',
        enabled: false,
        providerId: 'existing-provider',
        lastRunAt: 100,
        createdAt: 1,
      })
      const run = await dbScheduledJobRunStore.upsert({
        id: 'existing-run',
        jobId: job.id,
        status: 'completed',
        startedAt: 100,
        completedAt: 200,
        result: 'Saved result',
        toolCalls: [
          {
            id: 'call-1',
            name: 'read_page',
            output: 'Saved tool output',
            timestamp: '2026-10-31T01:00:00Z',
          },
        ],
        createdAt: 1,
      })
      old.sqlite.exec('DROP INDEX scheduled_jobs_profile_id_idx')
      old.sqlite.exec('ALTER TABLE scheduled_jobs DROP COLUMN profile_id')
      old.sqlite.exec('ALTER TABLE scheduled_job_runs DROP COLUMN profile_id')
      const migrationCount = old.sqlite
        .query('SELECT count(*) AS count FROM __drizzle_migrations')
        .get()
      closeDb()

      const options = {
        dbPath,
        ...(missingMigrations && {
          migrationsDir: join(mkTempDir(), 'missing'),
        }),
      }
      const repaired = initializeDb(options)
      expect(await dbScheduledJobStore.get(job.id)).toEqual(job)
      expect(await dbScheduledJobRunStore.get(run.id)).toEqual(run)
      expect(
        repaired.sqlite
          .query('SELECT count(*) AS count FROM __drizzle_migrations')
          .get(),
      ).toEqual(migrationCount)
      expect(
        repaired.sqlite
          .query(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'scheduled_jobs_profile_id_idx'",
          )
          .get(),
      ).toEqual({ name: 'scheduled_jobs_profile_id_idx' })

      // Match the chat tool's insert-and-return path, including the implicit
      // profile_id selected by SQLite RETURNING after the insert.
      expect(
        await dbScheduledJobStore.insertIfAbsent({
          id: 'new-job',
          name: 'New schedule',
          query: 'Check the price daily',
          scheduleType: 'daily',
          scheduleTime: '10:30',
          enabled: true,
          providerId: 'existing-provider',
        }),
      ).toMatchObject({
        id: 'new-job',
        profileId: null,
        providerId: 'existing-provider',
      })
      expect(
        await dbScheduledJobRunStore.upsert({
          id: 'new-run',
          jobId: 'new-job',
          status: 'running',
          startedAt: 300,
        }),
      ).toMatchObject({ id: 'new-run', profileId: null })
      expect(await dbScheduledJobStore.list()).toHaveLength(2)
      await dbScheduledJobStore.remove('new-job')
      expect(await dbScheduledJobRunStore.get('new-run')).toBeNull()

      closeDb()
      initializeDb(options)
      expect(await dbScheduledJobStore.list()).toEqual([job])
      expect(await dbScheduledJobRunStore.list()).toEqual([run])
    },
  )

  it.each([false, true])(
    'upgrades an existing provider without changing credentials or selection (missing migrations: %s)',
    (missingMigrations) => {
      const dbPath = join(mkTempDir(), 'browseros.sqlite')
      const old = initializeDb({ dbPath })
      old.sqlite.exec('ALTER TABLE providers DROP COLUMN headers')
      old.sqlite.exec('ALTER TABLE scheduled_jobs DROP COLUMN skill_ids')
      old.sqlite.exec('ALTER TABLE conversations DROP COLUMN title')
      // Recreate the schema before these migrations, including tables added later.
      old.sqlite.exec('DROP TABLE a2a_expert_tasks')
      old.sqlite.exec('DROP TABLE a2a_expert_contexts')
      old.sqlite.exec('DROP TABLE a2a_experts')
      old.sqlite
        .query('DELETE FROM __drizzle_migrations WHERE created_at >= ?')
        .run(1788724664440)
      old.sqlite.exec(
        "INSERT INTO providers (id, kind, type, name, model_id, context_window, api_key, is_default, created_at, updated_at) VALUES ('existing', 'llm', 'openai', 'Existing', 'model', 128000, 'local-key', 1, 1, 1)",
      )
      closeDb()

      const upgraded = initializeDb({
        dbPath,
        ...(missingMigrations && {
          migrationsDir: join(mkTempDir(), 'missing'),
        }),
      })
      expect(upgraded.db.select().from(providers).get()).toMatchObject({
        id: 'existing',
        headers: null,
        apiKey: 'local-key',
        isDefault: true,
      })
    },
  )

  it('bootstraps the current schema when migration files are unavailable', () => {
    const dir = mkTempDir()
    const handle = initializeDb({
      dbPath: join(dir, 'browseros.sqlite'),
      migrationsDir: join(dir, 'missing-migrations'),
    })

    expectCurrentSchema(handle)
    expect(handle.db.select().from(providers).all()).toEqual([])
  })

  it.each([false, true])(
    'adds titles to existing conversation rows without data loss (missing migrations: %s)',
    (missingMigrations) => {
      const dbPath = join(mkTempDir(), 'browseros.sqlite')
      const old = initializeDb({ dbPath })
      old.sqlite.exec('ALTER TABLE conversations DROP COLUMN title')
      old.sqlite.exec('DROP TABLE a2a_expert_tasks')
      old.sqlite.exec('ALTER TABLE scheduled_jobs DROP COLUMN skill_ids')
      old.sqlite.exec('DROP TABLE a2a_expert_contexts')
      old.sqlite.exec('DROP TABLE a2a_experts')
      old.sqlite
        .query('DELETE FROM __drizzle_migrations WHERE created_at >= ?')
        .run(1792378540386)
      old.sqlite.exec(
        "INSERT INTO conversations (id, messages, last_user_message, target_type, last_messaged_at, created_at, updated_at) VALUES ('old', '[]', 'hello', 'browseros', 123, 123, 123)",
      )
      closeDb()
      const upgraded = initializeDb({
        dbPath,
        ...(missingMigrations && {
          migrationsDir: join(mkTempDir(), 'missing'),
        }),
      })
      expect(
        upgraded.sqlite
          .query(
            'SELECT title, last_user_message, messages, last_messaged_at FROM conversations',
          )
          .get(),
      ).toEqual({
        title: null,
        last_user_message: 'hello',
        messages: '[]',
        last_messaged_at: 123,
      })
    },
  )

  it.each([false, true])(
    'adds selected skills to existing tasks without losing history (missing migrations: %s)',
    async (missingMigrations) => {
      const dbPath = join(mkTempDir(), 'browseros.sqlite')
      const old = initializeDb({ dbPath })
      const input = {
        id: 'existing-task',
        name: '任务',
        query: '原始指令',
        scheduleType: 'daily' as const,
        scheduleTime: '09:00',
      }
      await dbScheduledJobStore.upsert(input)
      await dbScheduledJobRunStore.upsert({
        id: 'existing-run',
        jobId: input.id,
        status: 'completed',
        startedAt: 100,
      })
      old.sqlite.exec('ALTER TABLE scheduled_jobs DROP COLUMN skill_ids')
      old.sqlite
        .query('DELETE FROM __drizzle_migrations WHERE created_at >= ?')
        .run(1794192124193)
      closeDb()
      initializeDb({
        dbPath,
        ...(missingMigrations && {
          migrationsDir: join(mkTempDir(), 'missing'),
        }),
      })
      expect(await dbScheduledJobStore.get(input.id)).toMatchObject({
        ...input,
        skillIds: [],
      })
      expect(await dbScheduledJobRunStore.get('existing-run')).toMatchObject({
        status: 'completed',
      })
      await dbScheduledJobStore.upsert({
        ...input,
        skillIds: ['finance', 'summary'],
      })
      // An older client or metadata update must preserve the selection.
      await dbScheduledJobStore.upsert({ ...input, lastRunAt: 200 })
      expect((await dbScheduledJobStore.get(input.id))?.skillIds).toEqual([
        'finance',
        'summary',
      ])
      await dbScheduledJobStore.upsert({ ...input, skillIds: [] })
      expect((await dbScheduledJobStore.get(input.id))?.skillIds).toEqual([])
      closeDb()
      initializeDb({ dbPath })
      expect((await dbScheduledJobStore.get(input.id))?.skillIds).toEqual([])
    },
  )

  it('bootstraps the current schema when a migration directory is empty', () => {
    const dir = mkTempDir()
    const migrationsDir = join(dir, 'empty-migrations')
    mkdirSync(migrationsDir)

    const handle = initializeDb({
      dbPath: join(dir, 'browseros.sqlite'),
      migrationsDir,
    })

    expect(handle.migrationsDir).toBe(null)
    expectCurrentSchema(handle)
    expect(handle.db.select().from(providers).all()).toEqual([])
  })

  it('skips empty packaged migration resources', () => {
    const dir = mkTempDir()
    const resourcesDir = join(dir, 'resources')
    const packagedMigrationsDir = join(resourcesDir, 'db', 'migrations')
    mkdirSync(packagedMigrationsDir, { recursive: true })

    const handle = initializeDb({
      dbPath: join(dir, 'browseros.sqlite'),
      resourcesDir,
    })

    expect(handle.migrationsDir).not.toBe(packagedMigrationsDir)
    expect(handle.db.select().from(providers).all()).toEqual([])
  })

  it('does not rerun old migrations after fallback schema bootstrap', () => {
    const dir = mkTempDir()
    const dbPath = join(dir, 'browseros.sqlite')

    initializeDb({
      dbPath,
      migrationsDir: join(dir, 'missing-migrations'),
    })
    closeDb()

    expect(() => initializeDb({ dbPath })).not.toThrow()
  })

  it('deletes legacy agent records instead of migrating them', () => {
    const dir = mkTempDir()
    const dbPath = join(dir, 'browseros.sqlite')
    const sqlite = new BunDatabase(dbPath)
    sqlite.exec(`
      CREATE TABLE agent_definitions (
        id text PRIMARY KEY NOT NULL,
        name text NOT NULL,
        adapter text NOT NULL,
        model_id text NOT NULL,
        reasoning_effort text NOT NULL,
        permission_mode text DEFAULT 'approve-all' NOT NULL,
        session_key text NOT NULL,
        pinned integer DEFAULT false NOT NULL,
        adapter_config_json text,
        created_at integer NOT NULL,
        updated_at integer NOT NULL
      );
      CREATE TABLE __drizzle_migrations (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at numeric
      );
      CREATE TABLE produced_files (id text PRIMARY KEY NOT NULL);
    `)
    for (const migration of expectedMigrationHistory.slice(0, 4)) {
      sqlite
        .prepare(
          'INSERT INTO __drizzle_migrations ("hash", "created_at") VALUES (?, ?)',
        )
        .run(migration.hash, migration.createdAt)
    }
    sqlite
      .prepare(
        `
          INSERT INTO agent_definitions (
            id,
            name,
            adapter,
            model_id,
            reasoning_effort,
            permission_mode,
            session_key,
            pinned,
            adapter_config_json,
            created_at,
            updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        'legacy-claude',
        'Legacy Claude',
        'claude',
        'default',
        'medium',
        'approve-all',
        'agent:legacy-claude:main',
        false,
        '{"apiKey":"secret"}',
        1000,
        1000,
      )
    sqlite.close()

    const handle = initializeDb({ dbPath })
    const legacyTable = handle.sqlite
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_definitions'",
      )
      .get()

    expect(legacyTable).toBeNull()
    expect(handle.db.select().from(providers).all()).toEqual([])
  })

  function expectCurrentSchema(handle: ReturnType<typeof initializeDb>): void {
    const tables = handle.sqlite
      .query<{ name: string }, []>(
        `
          SELECT name FROM sqlite_master
          WHERE type = 'table'
            AND name IN (
              'providers',
              'scheduled_jobs',
              'scheduled_job_runs',
              'oauth_tokens',
              '__drizzle_migrations'
            )
          ORDER BY name
        `,
      )
      .all()
      .map((row) => row.name)

    // The fallback has to produce the schema as it stands after every
    // migration, so the two split provider tables are absent and the unified
    // one is present. It drifted behind once already, which is what this list
    // is here to catch.
    expect(tables).toEqual([
      '__drizzle_migrations',
      'oauth_tokens',
      'providers',
      'scheduled_job_runs',
      'scheduled_jobs',
    ])
    const migrations = handle.sqlite
      .query<{ hash: string; createdAt: number }, []>(
        `
          SELECT hash, created_at AS createdAt
          FROM __drizzle_migrations
          ORDER BY created_at
        `,
      )
      .all()

    expect(migrations).toEqual(expectedMigrationHistory)
  }

  function mkTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'browseros-db-test-'))
    tempDirs.push(dir)
    return dir
  }
})

/**
 * Derived from the journal rather than transcribed.
 *
 * The bootstrap fallback carries its own copy of this history, and a hand
 * written duplicate here is what let that copy fall four migrations behind
 * without any test noticing. Reading the journal and hashing the files means
 * adding a migration and forgetting the fallback now fails.
 */
const expectedMigrationHistory = JSON.parse(
  readFileSync(
    join(import.meta.dir, '../../../src/lib/db/migrations/meta/_journal.json'),
    'utf8',
  ),
).entries.map((entry: { tag: string; when: number }) => ({
  hash: createHash('sha256')
    .update(
      readFileSync(
        join(
          import.meta.dir,
          `../../../src/lib/db/migrations/${entry.tag}.sql`,
        ),
        'utf8',
      ).replace(/\r\n/g, '\n'),
    )
    .digest('hex'),
  createdAt: entry.when,
}))
