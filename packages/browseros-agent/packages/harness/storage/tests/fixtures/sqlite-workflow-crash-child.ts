import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { caller, requireSuccess } from './core-sqlite-harness'
import { jobOptions } from './job-options'
import { loopFixture, modelFixture } from './native-loop'
import { workflowRequest } from './workflow-request'

const [boundary, path, composition] = process.argv.slice(2)
assert(path && (composition === 'static' || composition === 'cordis'))
assert(
  boundary === 'receipt-lost' ||
    boundary === 'tool-dispatched' ||
    boundary === 'terminal',
)
const host = 'workflow-old'
const dispatched = Promise.withResolvers<void>()
const held = new Promise<never>(() => {})
const model = modelFixture({
  finalStep: boundary === 'tool-dispatched' ? 2 : 1,
})
const fixture = loopFixture(path, model, false, undefined, host, 'static', {
  inputSchema: { type: 'integer' },
  async execute() {
    dispatched.resolve()
    return held
  },
})
const bootstrap =
  composition === 'static' ? createCoreBootstrap : createPluginBootstrap
let confirmationLost = false
if (boundary === 'receipt-lost') {
  const query = Database.prototype.query
  Database.prototype.query = function (this: Database, sql: string) {
    const statement = query.call(this, sql)
    if (
      sql === 'COMMIT' &&
      !confirmationLost &&
      query.call(this, 'SELECT 1 FROM harness_workflow_runs').get()
    ) {
      const run = statement.run.bind(statement)
      statement.run = (...args) => {
        run(...args)
        confirmationLost = true
        throw new Error('Workflow 与原 Agent Job 已提交，确认回执丢失')
      }
    }
    return statement
  } as typeof query
}
const jobSetup = jobOptions(host)
const boot = await bootstrap({
  ...fixture.options,
  jobs: {
    ...jobSetup,
    resolveScope(request, signal) {
      if (boundary === 'receipt-lost' && request.operation === 'maintain')
        return Promise.resolve(null)
      return jobSetup.resolveScope(request, signal)
    },
  },
})
assert(boot.jobs && boot.workflows)
await boot.start()
const who = caller(host)
const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
const input = workflowRequest(thread.threadId)
const receipt = requireSuccess(await boot.workflows.submit(who, input))

if (boundary === 'receipt-lost') {
  assert(confirmationLost)
  assert.deepEqual(
    requireSuccess(await boot.workflows.submit(who, input)),
    receipt,
  )
}
if (boundary === 'tool-dispatched') await dispatched.promise

const db = new Database(path, { readonly: true })
try {
  const readState = db.query<
    { status: string; turn_id: string | null },
    [string]
  >(`
    SELECT job.status, job.turn_id
    FROM harness_workflow_nodes AS node
    JOIN harness_jobs AS job USING (profile_id, subject_id, thread_id, job_id, job_request_id)
    WHERE node.run_id = ?
  `)
  const status =
    boundary === 'receipt-lost'
      ? 'queued'
      : boundary === 'terminal'
        ? 'completed'
        : 'running'
  const deadlineAt = performance.now() + 3_000
  let state = readState.get(receipt.workflowRunId)
  while (state?.status !== status && performance.now() < deadlineAt) {
    await Bun.sleep(5)
    state = readState.get(receipt.workflowRunId)
  }
  assert.equal(state?.status, status)
  assert.equal(state?.turn_id === null, boundary === 'receipt-lost')
  if (boundary === 'tool-dispatched')
    assert.deepEqual(
      db.query('SELECT dispatch_claimed FROM harness_tool_invocations').get(),
      { dispatch_claimed: 1 },
    )
} finally {
  db.close()
}
setInterval(() => {}, 60_000)
process.stdout.write(`${boundary}\n`)
await held
