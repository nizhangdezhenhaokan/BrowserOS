import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { childTask, openDelegationFixture } from './local-delegation'

const [boundary, path, composition] = process.argv.slice(2)
assert(boundary === 'delegation-ack-lost' && path)
assert(composition === 'static' || composition === 'cordis')

// 实际执行 SQLite COMMIT，随后在同一调用栈丢弃确认；只拦截首次委派事务。
const query = Database.prototype.query
let injected = 0
Database.prototype.query = function (this: Database, sql: string) {
  const statement = query.call(this, sql)
  if (
    sql !== 'COMMIT' ||
    injected ||
    !this.inTransaction ||
    !query.call(this, 'SELECT 1 FROM harness_delegations LIMIT 1').get()
  )
    return statement
  const commit = statement.run.bind(statement)
  const original = statement.run
  statement.run = (...args) => {
    statement.run = original
    commit(...args)
    injected++
    throw new Error('模拟 SQLite 已提交但未收到确认')
  }
  return statement
} as typeof query

const host = 'delegation-old'
const failures = Promise.withResolvers<never>()
const fixture = await openDelegationFixture(path, composition, host, {
  async tool(boot, intent) {
    try {
      const result = await boot.admitLocalDelegation(intent, childTask)
      assert.equal(injected, 1)
      assert.equal(result.status, 'unconfirmed')
      const duplicate = await boot.admitLocalDelegation(intent, childTask)
      assert.equal(duplicate.status, 'replayed')
      assert.deepEqual(
        duplicate.execution,
        result.pending.child.proposedExecution,
      )
      assert.equal(fixture.contexts.length, 0)
      console.log(boundary)
      await new Promise<void>(() => {})
    } catch (cause) {
      failures.reject(cause)
    }
  },
})
await fixture.startParent()
await failures.promise
