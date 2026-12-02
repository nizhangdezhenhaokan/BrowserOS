import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { openDelegateFixture } from './delegate-agent'

const [boundary, path, composition] = process.argv.slice(2)
assert(
  path &&
    (boundary === 'delegate-agent-running' ||
      boundary === 'browser-snapshot-running' ||
      boundary === 'browser-admission-unconfirmed'),
)
assert(composition === 'static' || composition === 'cordis')
const pending = new Promise<void>(() => {})
const snapshotEntered = Promise.withResolvers<void>()
let opened = 0
const withBrowser = boundary !== 'delegate-agent-running'
const fixture = await openDelegateFixture(
  path,
  composition,
  withBrowser ? 'completed' : 'cancelled',
  withBrowser ? 'browser-old' : 'delegate-product-old',
  withBrowser
    ? {
        backend: {
          async openTab() {
            opened += 1
            return {
              async snapshot() {
                snapshotEntered.resolve()
                await pending
                throw new Error('等待旧进程退出')
              },
              async close() {
                throw new Error('硬退出路径不应先关闭')
              },
            }
          },
        },
      }
    : undefined,
)
let lost = false
if (boundary === 'browser-admission-unconfirmed') {
  // 真实提交后丢弃首次委派事务确认。独立连接仍能读到原子接纳。
  const query = Database.prototype.query
  Database.prototype.query = function (this: Database, sql: string) {
    const statement = query.call(this, sql)
    if (
      sql !== 'COMMIT' ||
      lost ||
      !this.inTransaction ||
      !query.call(this, 'SELECT 1 FROM harness_delegations LIMIT 1').get()
    )
      return statement
    const commit = statement.run
    statement.run = (...args) => {
      statement.run = commit
      commit.apply(statement, args)
      lost = true
      throw new Error('丢失 Browser 子接纳的 SQLite COMMIT 回执')
    }
    return statement
  } as typeof query
}
await fixture.start()
if (boundary === 'delegate-agent-running') await fixture.entered.promise
if (boundary === 'browser-snapshot-running') await snapshotEntered.promise
// 独立连接证明子接纳已提交，旧 ToolExecutor 和子模型仍实际占有原运行。
using db = new Database(path, { readonly: true })
if (boundary === 'browser-admission-unconfirmed') {
  const deadline = AbortSignal.timeout(5000)
  const invocation = db.query<{ status: string }, []>(`
    SELECT json_extract(snapshot_json, '$.status') AS status
    FROM harness_tool_invocations
    WHERE json_extract(snapshot_json, '$.tool.toolName') = 'delegate_agent'
  `)
  while (invocation.get()?.status !== 'indeterminate') {
    deadline.throwIfAborted()
    await Bun.sleep(5)
  }
  assert(lost)
  assert.equal(opened, 0)
}
if (boundary === 'browser-snapshot-running') assert.equal(opened, 1)
assert.deepEqual(
  db.query('SELECT COUNT(*) AS n FROM harness_delegations').get(),
  { n: 1 },
)
assert.deepEqual(
  db
    .query(`
  SELECT COUNT(*) AS n FROM harness_events WHERE json_extract(event_json, '$.type') = 'delegation/settled'
`)
    .get(),
  { n: 0 },
)
process.stdout.write(`${boundary}\n`)
await pending
