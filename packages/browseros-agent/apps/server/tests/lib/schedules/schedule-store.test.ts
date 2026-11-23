import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, it } from 'bun:test'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import { FIXED_VLLM_PROVIDER_ID } from '../../../src/lib/clients/llm/fixed-vllm-config'
import { closeDb, initializeDb } from '../../../src/lib/db'
import { dbProviderStore } from '../../../src/lib/providers/provider-store'
import { dbScheduledJobRunStore } from '../../../src/lib/schedules/run-store'
import { dbScheduledJobStore } from '../../../src/lib/schedules/schedule-store'

describe('scheduled task runtime provider migration', () => {
  let directory: string | undefined
  afterEach(async () => {
    closeDb()
    if (process.platform === 'win32') Bun.gc(true)
    if (directory)
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      })
    directory = undefined
  })

  function legacyDatabase() {
    directory = mkdtempSync(join(tmpdir(), 'browseros-schedule-provider-'))
    const source = join(import.meta.dir, '../../../src/lib/db/migrations')
    const migrations = join(directory, 'legacy-migrations')
    mkdirSync(join(migrations, 'meta'), { recursive: true })
    const journal = JSON.parse(
      readFileSync(join(source, 'meta/_journal.json'), 'utf8'),
    )
    journal.entries = journal.entries.filter(
      (entry: { idx: number }) => entry.idx <= 15,
    )
    writeFileSync(
      join(migrations, 'meta/_journal.json'),
      JSON.stringify(journal),
    )
    for (const entry of journal.entries)
      copyFileSync(
        join(source, `${entry.tag}.sql`),
        join(migrations, `${entry.tag}.sql`),
      )
    const dbPath = join(directory, 'browseros.sqlite')
    const sqlite = new Database(dbPath)
    migrate(drizzle(sqlite), { migrationsFolder: migrations })
    sqlite.exec(`
      INSERT INTO providers (id, kind, type, name, model_id, context_window, created_at, updated_at)
      VALUES ('saved-model', 'llm', 'openai-compatible', 'Saved model', 'test-model', 32768, 1, 1);
      INSERT INTO scheduled_jobs (id, name, query, skill_ids, schedule_type, provider_id, created_at, updated_at)
      VALUES ('existing-task', '任务', '指令', '["finance"]', 'daily', 'saved-model', 2, 3);
      INSERT INTO scheduled_job_runs (id, job_id, status, started_at, result, created_at, updated_at)
      VALUES ('existing-run', 'existing-task', 'completed', 4, '历史结果', 4, 5);
    `)
    expect(
      sqlite.query('PRAGMA foreign_key_list(scheduled_jobs)').all(),
    ).toHaveLength(1)
    sqlite.close(true)
    return dbPath
  }

  it.each([false, true])(
    'preserves jobs, skills and history while allowing virtual models (missing migrations: %s)',
    async (missingMigrations) => {
      const dbPath = legacyDatabase()
      const handle = initializeDb({
        dbPath,
        ...(missingMigrations && {
          migrationsDir: join(dirname(dbPath), 'missing'),
        }),
      })
      expect(
        handle.sqlite.query('PRAGMA foreign_key_list(scheduled_jobs)').all(),
      ).toEqual([])
      expect(handle.sqlite.query('PRAGMA foreign_keys').get()).toEqual({
        foreign_keys: 1,
      })
      expect(handle.sqlite.query('PRAGMA foreign_key_check').all()).toEqual([])
      expect(await dbScheduledJobStore.get('existing-task')).toMatchObject({
        providerId: 'saved-model',
        skillIds: ['finance'],
        scheduleDay: null,
        repeatInterval: null,
        maxRetries: null,
        createdAt: 2,
        updatedAt: 3,
      })
      expect(await dbScheduledJobRunStore.get('existing-run')).toMatchObject({
        result: '历史结果',
        status: 'completed',
        startedAt: 4,
      })
      const job = await dbScheduledJobStore.insertIfAbsent({
        id: 'builtin-task',
        name: '内置模型',
        query: '任务指令',
        scheduleType: 'monthly',
        scheduleDay: 31,
        scheduleTime: '09:00',
        repeatInterval: 30,
        maxRetries: 3,
        providerId: FIXED_VLLM_PROVIDER_ID,
      })
      expect(job).toMatchObject({
        providerId: FIXED_VLLM_PROVIDER_ID,
        scheduleDay: 31,
        repeatInterval: 30,
        maxRetries: 3,
        skillIds: [],
      })
      // Provider removal must not silently repoint a task at the default model.
      await dbProviderStore.remove('saved-model')
      expect((await dbScheduledJobStore.get('existing-task'))?.providerId).toBe(
        'saved-model',
      )
      // Only removing the job itself cascades to its history.
      await dbScheduledJobStore.remove('existing-task')
      expect(await dbScheduledJobRunStore.get('existing-run')).toBeNull()
      handle.sqlite.close(true)
      closeDb()
      const reopened = initializeDb({ dbPath })
      expect(await dbScheduledJobStore.get('builtin-task')).toMatchObject({
        providerId: FIXED_VLLM_PROVIDER_ID,
        scheduleDay: 31,
        repeatInterval: 30,
        maxRetries: 3,
      })
      reopened.sqlite.close(true)
    },
  )
})
