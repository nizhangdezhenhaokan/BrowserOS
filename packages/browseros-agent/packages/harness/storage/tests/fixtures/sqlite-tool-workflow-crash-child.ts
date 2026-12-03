import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { caller, requireSuccess } from './core-sqlite-harness'
import { jobOptions } from './job-options'
import {
  createToolThread,
  toolTaskFixture,
  toolWorkflowRequest,
  waitForValue,
} from './tool-task'

const [boundary, path, composition] = process.argv.slice(2)
assert(path && (composition === 'static' || composition === 'cordis'))
assert(
  boundary === 'pending' ||
    boundary === 'admission-receipt-lost' ||
    boundary === 'dispatched',
)
const host = 'workflow-tool-old'
const dispatched = Promise.withResolvers<void>()
const held = new Promise<never>(() => {})
const fixture = toolTaskFixture(path, host, {
  inputSchema: { type: 'integer' },
  async execute() {
    dispatched.resolve()
    return held
  },
})
let confirmationLost = false
if (boundary === 'admission-receipt-lost') {
  const query = Database.prototype.query
  Database.prototype.query = function (this: Database, sql: string) {
    const statement = query.call(this, sql)
    if (
      sql === 'COMMIT' &&
      !confirmationLost &&
      query
        .call(
          this,
          'SELECT 1 FROM harness_workflow_nodes WHERE turn_id IS NOT NULL',
        )
        .get()
    ) {
      const run = statement.run.bind(statement)
      statement.run = (...args) => {
        run(...args)
        confirmationLost = true
        throw new Error('Turn 与节点已绑定，提交回执丢失')
      }
    }
    return statement
  } as typeof query
}
const setup = jobOptions(host)
const bootstrap =
  composition === 'static' ? createCoreBootstrap : createPluginBootstrap
const boot = await bootstrap({
  ...fixture.options,
  core: {
    ...fixture.options.core,
    async resolveOwnerScope(target) {
      // 固定硬退出窗口，留给新 Host 核对已接纳的原工具任务。
      if (confirmationLost) await held
      return fixture.options.core.resolveOwnerScope(target)
    },
  },
  jobs: {
    ...setup,
    resolveScope(request, signal) {
      if (boundary === 'pending' && request.operation === 'maintain')
        return Promise.resolve(null)
      return setup.resolveScope(request, signal)
    },
  },
})
assert(boot.workflows)
await boot.start()
const threadId = await createToolThread(boot, host)
const request = toolWorkflowRequest(threadId, fixture.toolReference)
requireSuccess(await boot.workflows.submit(caller(host), request))
if (boundary === 'admission-receipt-lost')
  await waitForValue(() => (confirmationLost ? true : undefined))
if (boundary === 'dispatched') await dispatched.promise

const db = new Database(path, { readonly: true })
try {
  const turn = db.query('SELECT turn_id FROM harness_workflow_nodes').get()
  assert(turn)
  assert.equal(Object.values(turn)[0] === null, boundary === 'pending')
  assert.deepEqual(
    db
      .query('SELECT source, dispatch_claimed FROM harness_tool_invocations')
      .get(),
    boundary === 'dispatched'
      ? { source: 'tool-task', dispatch_claimed: 1 }
      : null,
  )
  assert.equal(db.query('SELECT 1 FROM harness_tool_observations').get(), null)
  assert.equal(fixture.model.requests.length, 0)
} finally {
  db.close()
}
setInterval(() => {}, 60_000)
process.stdout.write(`${boundary}\n`)
await held
