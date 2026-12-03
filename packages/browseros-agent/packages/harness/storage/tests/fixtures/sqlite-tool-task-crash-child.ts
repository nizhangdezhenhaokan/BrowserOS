/** 在实际工具派发已占用、本地处理仍未结束时，由父进程终止 Host。 */
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { caller, requireSuccess } from './core-sqlite-harness'
import { createToolThread, toolTaskFixture, toolTasks } from './tool-task'

const [boundary, path, composition] = process.argv.slice(2)
assert(boundary === 'tool-task-dispatched' && path)
assert(composition === 'static' || composition === 'cordis')
const host = 'tool-task-old'
const entered = Promise.withResolvers<void>()
const held = new Promise<never>(() => {})
const fixture = toolTaskFixture(path, host, {
  inputSchema: { type: 'integer' },
  async execute() {
    entered.resolve()
    return held
  },
})
const bootstrap =
  composition === 'static' ? createCoreBootstrap : createPluginBootstrap
const boot = await bootstrap(fixture.options)
await boot.start()
const threadId = await createToolThread(boot, host)
const { turnId } = requireSuccess(
  await toolTasks(boot).start({
    principal: caller(host).principal,
    threadId,
    clientRequestId: 'original-tool-task',
    tool: fixture.toolReference,
    arguments: 2,
  }),
)
await entered.promise
const db = new Database(path, { readonly: true })
try {
  assert.deepEqual(
    db
      .query(
        'SELECT source, dispatch_claimed FROM harness_tool_invocations WHERE turn_id = ?',
      )
      .get(turnId),
    { source: 'tool-task', dispatch_claimed: 1 },
  )
  assert.equal(db.query('SELECT 1 FROM harness_tool_observations').get(), null)
  assert.equal(fixture.model.requests.length, 0)
} finally {
  db.close()
}
setInterval(() => {}, 60_000)
process.stdout.write(`${boundary}\n`)
await held
