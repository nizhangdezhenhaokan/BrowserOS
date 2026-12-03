import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { caller, requireSuccess } from './core-sqlite-harness'
import {
  assistantText,
  mixedToolNode,
  mixedWorkflowFixture,
  mixedWorkflowRequest,
  withAssistantCondition,
} from './mixed-workflow'
import { waitForValue } from './tool-task'

const [boundary, path, composition] = process.argv.slice(2)
assert(path && (composition === 'static' || composition === 'cordis'))
assert(
  boundary === 'before-tool-admission' ||
    boundary === 'binding-ack-lost' ||
    boundary === 'tool-dispatched' ||
    boundary === 'before-condition-decision' ||
    boundary === 'skip-ack-lost' ||
    boundary === 'matched-binding-ack-lost',
)
const host = 'mixed-old'
const entering = Promise.withResolvers<void>()
const held = new Promise<never>(() => {})
const setup = mixedWorkflowFixture(
  path,
  host,
  undefined,
  async () => {
    entering.resolve()
    return held
  },
  true,
)
let confirmationLost = false
const bindingLost =
  boundary === 'binding-ack-lost' || boundary === 'matched-binding-ack-lost'
const skipLost = boundary === 'skip-ack-lost'
if (bindingLost || skipLost) {
  const committedRow = bindingLost
    ? "SELECT 1 FROM harness_workflow_nodes WHERE kind = 'tool-task' AND turn_id IS NOT NULL"
    : "SELECT 1 FROM harness_workflow_nodes WHERE condition_result = 'not_matched'"
  const query = Database.prototype.query
  Database.prototype.query = function (this: Database, sql: string) {
    const statement = query.call(this, sql)
    if (
      sql === 'COMMIT' &&
      !confirmationLost &&
      query.call(this, committedRow).get()
    ) {
      const run = statement.run.bind(statement)
      statement.run = (...args) => {
        run(...args)
        confirmationLost = true
        throw new Error('第二节点的原事务已提交，回执丢失')
      }
    }
    return statement
  } as typeof query
}
const bootstrap =
  composition === 'static' ? createCoreBootstrap : createPluginBootstrap
let toolThreadId: string | undefined
let toolAuthorizations = 0
const boot = await bootstrap({
  ...setup.options,
  jobs: {
    ...setup.options.jobs,
    async resolveScope(request, signal) {
      if (
        boundary === 'before-condition-decision' &&
        request.operation === 'submit' &&
        request.threadId === toolThreadId &&
        ++toolAuthorizations === 2
      ) {
        entering.resolve()
        await held
      }
      return setup.options.jobs.resolveScope(request, signal)
    },
  },
  core: {
    ...setup.options.core,
    async resolveOwnerScope(target) {
      // 两种 ToolTask 接纳回执丢失均在原 Host 核对前退出。
      if (bindingLost && confirmationLost) await held
      return setup.options.core.resolveOwnerScope(target)
    },
    async resolveAdmissionPlan(request, signal) {
      if (
        boundary === 'before-tool-admission' &&
        request.thread.thread.driver === 'tool-task'
      ) {
        entering.resolve()
        await held
      }
      return setup.options.core.resolveAdmissionPlan(request, signal)
    },
  },
})
assert(boot.workflows)
await boot.start()
const request = await mixedWorkflowRequest(boot, host, setup.reference)
toolThreadId = mixedToolNode(request).threadId
const conditionalValue =
  boundary === 'matched-binding-ack-lost'
    ? assistantText
    : skipLost || boundary === 'before-condition-decision'
      ? `${assistantText} `
      : undefined
const submitted =
  conditionalValue === undefined
    ? request
    : withAssistantCondition(request, conditionalValue)
requireSuccess(await boot.workflows.submit(caller(host), submitted))
if (bindingLost || skipLost)
  await waitForValue(() => (confirmationLost ? true : undefined))
else await entering.promise

const db = new Database(path, { readonly: true })
try {
  const row = db
    .query<
      {
        turn_id: string | null
        source_item_id: string | null
        condition_result: string | null
      },
      []
    >(
      'SELECT turn_id, source_item_id, condition_result FROM harness_workflow_nodes WHERE position = 1',
    )
    .get()
  assert(row)
  const pending =
    boundary === 'before-tool-admission' ||
    boundary === 'before-condition-decision'
  assert.equal(row.turn_id === null, pending || skipLost)
  assert.equal(row.source_item_id === null, pending)
  assert.equal(
    row.condition_result,
    skipLost
      ? 'not_matched'
      : boundary === 'matched-binding-ack-lost'
        ? 'matched'
        : null,
  )
  assert.deepEqual(db.query('SELECT status FROM harness_jobs').get(), {
    status: 'completed',
  })
  assert.deepEqual(
    db.query('SELECT dispatch_claimed FROM harness_tool_invocations').get(),
    boundary === 'tool-dispatched' ? { dispatch_claimed: 1 } : null,
  )
} finally {
  db.close()
}
setInterval(() => {}, 60_000)
process.stdout.write(`${boundary}\n`)
await held
