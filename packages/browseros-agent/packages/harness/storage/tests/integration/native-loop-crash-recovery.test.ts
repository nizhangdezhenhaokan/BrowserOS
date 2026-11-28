import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const oldHost = fileURLToPath(
  new URL('../fixtures/sqlite-native-loop-crash-child.ts', import.meta.url),
)
const newHost = fileURLToPath(
  new URL('../fixtures/sqlite-native-loop-recovery-child.ts', import.meta.url),
)
const compositions = ['static', 'cordis'] as const

async function restart(path: string, composition: string, mode: string) {
  const child = Bun.spawn(
    [process.execPath, newHost, path, composition, mode],
    { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' },
  )
  const deadline = setTimeout(() => child.kill('SIGKILL'), 12_000)
  try {
    const [code, stderr] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ])
    if (code !== 0) throw new Error(`新 Host ${mode} 失败：${stderr}`)
  } finally {
    clearTimeout(deadline)
  }
}

// 从死亡进程留下的库读取基线，所有比对均使用已提交的行。
function snapshot(path: string) {
  const db = new Database(path, { readonly: true })
  try {
    return {
      attempts: db.query('SELECT * FROM harness_model_attempts').all(),
      admissions: db.query('SELECT * FROM harness_admissions').all(),
      tools: db.query('SELECT * FROM harness_tool_invocations').all(),
      events: db
        .query<{ event_json: string }, []>(
          'SELECT event_json FROM harness_events ORDER BY seq',
        )
        .all()
        .map((r) => JSON.parse(r.event_json)),
      turn: db.query('SELECT status FROM harness_turns').get(),
      owner: db.query('SELECT host_epoch FROM harness_host_ownership').get(),
    }
  } finally {
    db.close()
  }
}
for (const boundary of ['model-running', 'model-cancelling']) {
  for (const from of compositions)
    for (const to of compositions) {
      test(`${boundary} 硬退出后 ${from} → ${to} 恢复和重复启动`, async () => {
        await withSqliteFile(async (path) => {
          await killSqliteHostAt(oldHost, boundary, path, from)
          const before = snapshot(path)
          expect(before.turn).toEqual({
            status: boundary === 'model-running' ? 'running' : 'cancelling',
          })
          expect(before.attempts).toHaveLength(1)
          expect(before.attempts[0]).toMatchObject({
            settlement_json: null,
            input_upper_bound_tokens: 96,
          })
          expect(
            before.events
              .filter(
                (event) =>
                  event.type === 'turn/started' ||
                  event.type === 'turn/status_changed',
              )
              .map((event) => event.payload.turn.status),
          ).toEqual(
            boundary === 'model-running'
              ? ['running']
              : ['running', 'cancelling'],
          )
          await restart(path, to, 'recover')
          const after = snapshot(path)
          expect(after.attempts).toEqual(before.attempts)
          expect(after.admissions).toEqual(before.admissions)
          expect(after.tools).toEqual([])
          expect(after.events.slice(0, before.events.length)).toEqual(
            before.events,
          )
          expect(
            after.events.slice(before.events.length).map((event) => event.type),
          ).toEqual(['turn/settled'])
          expect(after.turn).toEqual({ status: 'interrupted' })
          expect(after.owner).toEqual({ host_epoch: null })
          await restart(path, to, 'repeat')
          expect(snapshot(path)).toEqual(after)
        })
      }, 45_000)
    }
}
for (const composition of compositions)
  for (const denial of ['deny-owner', 'deny-domain']) {
    test(`${composition} 拒绝缺少证据的恢复 ${denial}`, async () => {
      await withSqliteFile(async (path) => {
        await killSqliteHostAt(oldHost, 'model-cancelling', path, composition)
        const before = snapshot(path)
        await restart(path, composition, denial)
        const after = snapshot(path)
        expect(after).toEqual({
          ...before,
          owner: denial === 'deny-owner' ? before.owner : { host_epoch: null },
        })
      })
    }, 30_000)
  }
