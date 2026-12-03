import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { caller, requireSuccess } from './core-sqlite-harness'
import { jobOptions, workflowJobRequest } from './job-options'
import { loopFixture, modelFixture } from './native-loop'

const [boundary, path, composition] = process.argv.slice(2)
assert(path && (composition === 'static' || composition === 'cordis'))
assert(
  boundary === 'before-handoff' ||
    boundary === 'handoff-ack-lost' ||
    boundary === 'child-turn-settled' ||
    boundary === 'child-tool-dispatched',
)
const host = 'workflow-job-old'
const reached = Promise.withResolvers<void>()
const held = new Promise<never>(() => {})
let holdMaintenance = false
const model = modelFixture({
  finalStep: boundary === 'child-tool-dispatched' ? 2 : 1,
  onExecute() {
    if (boundary === 'child-turn-settled') {
      holdMaintenance = true
      reached.resolve()
    }
  },
})
const fixture = loopFixture(path, model, false, undefined, host, 'static', {
  inputSchema: { type: 'integer' },
  async execute() {
    assert.equal(boundary, 'child-tool-dispatched')
    reached.resolve()
    return held
  },
})

if (boundary === 'handoff-ack-lost') {
  const query = Database.prototype.query
  Database.prototype.query = function (this: Database, sql: string) {
    const statement = query.call(this, sql)
    if (
      sql === 'COMMIT' &&
      !holdMaintenance &&
      query
        .call(
          this,
          `
      SELECT 1 FROM harness_jobs WHERE kind = 'workflow' AND workflow_run_id IS NOT NULL
    `,
        )
        .get()
    ) {
      const run = statement.run.bind(statement)
      statement.run = (...args) => {
        run(...args)
        holdMaintenance = true
        reached.resolve()
        throw new Error('父 Job 交接已提交，提交回执丢失')
      }
    }
    return statement
  } as typeof query
}

const jobs = jobOptions(host)
let submits = 0
const bootstrap =
  composition === 'static' ? createCoreBootstrap : createPluginBootstrap
const boot = await bootstrap({
  ...fixture.options,
  jobs: {
    ...jobs,
    maxQueuedPerProfile: 1,
    async resolveScope(input, signal) {
      if (
        boundary === 'before-handoff' &&
        input.operation === 'submit' &&
        ++submits === 2
      ) {
        reached.resolve()
        return held
      }
      if (holdMaintenance && input.operation === 'maintain') return held
      return jobs.resolveScope(input, signal)
    },
  },
})
assert(boot.jobs)
await boot.start()
const who = caller(host)
const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
const parent = requireSuccess(
  await boot.jobs.submit(who, workflowJobRequest(thread.threadId)),
)
await reached.promise

const db = new Database(path, { readonly: true })
const child = db.query(
  "SELECT job_id, status FROM harness_jobs WHERE kind = 'agent'",
)
if (boundary === 'child-turn-settled') {
  const turn = db.query<{ status: string }, []>(
    'SELECT status FROM harness_turns',
  )
  const deadlineAt = performance.now() + 4_000
  while (turn.get()?.status !== 'completed' && performance.now() < deadlineAt)
    await Bun.sleep(5)
  assert.equal(turn.get()?.status, 'completed')
}
const state = db
  .query(
    'SELECT status, workflow_run_id IS NOT NULL AS linked, claim_token IS NOT NULL AS claimed FROM harness_jobs WHERE job_id = ?',
  )
  .get(parent.jobId)
if (boundary === 'before-handoff') {
  assert.deepEqual(state, { status: 'claimed', linked: 0, claimed: 1 })
  assert.equal(child.get(), null)
} else {
  assert.deepEqual(state, { status: 'running', linked: 1, claimed: 0 })
  assert.equal(
    (child.get() as { status: string }).status,
    boundary === 'handoff-ack-lost' ? 'queued' : 'running',
  )
}
db.close()
setInterval(() => {}, 60_000)
process.stdout.write(`${boundary}\n`)
await held
