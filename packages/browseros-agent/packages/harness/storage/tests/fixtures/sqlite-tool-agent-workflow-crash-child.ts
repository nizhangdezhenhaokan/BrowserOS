import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { caller, requireSuccess } from './core-sqlite-harness'
import {
  mixedWorkflowFixture,
  toolAgentModelContent,
  toolAgentWorkflowRequest,
} from './mixed-workflow'
import { waitForValue } from './tool-task'

const [boundary, path, composition] = process.argv.slice(2)
assert(path && (composition === 'static' || composition === 'cordis'))
assert(
  boundary === 'tool-dispatched' ||
    boundary === 'before-agent-job' ||
    boundary === 'job-ack-lost',
)
const host = 'tool-agent-old'
const entered = Promise.withResolvers<void>()
const held = new Promise<never>(() => {})
const setup = mixedWorkflowFixture(path, host, undefined, async () => {
  if (boundary === 'tool-dispatched') {
    entered.resolve()
    return held
  }
  return {
    value: 987654,
    modelContent: toolAgentModelContent,
    artifactIds: [],
    delegation: null,
    effects: { coverage: 'complete', resources: [] },
  }
})

let confirmationLost = false
if (boundary === 'job-ack-lost') {
  const query = Database.prototype.query
  Database.prototype.query = function (this: Database, sql: string) {
    const statement = query.call(this, sql)
    if (
      sql === 'COMMIT' &&
      !confirmationLost &&
      query
        .call(
          this,
          'SELECT 1 FROM harness_workflow_nodes WHERE position = 1 AND job_id IS NOT NULL',
        )
        .get()
    ) {
      const run = statement.run.bind(statement)
      statement.run = (...args) => {
        run(...args)
        confirmationLost = true
        throw new Error('原后续 Job 已入队，提交确认丢失')
      }
    }
    return statement
  } as typeof query
}
let agentThreadId: string | undefined
let agentSubmits = 0
const bootstrap =
  composition === 'static' ? createCoreBootstrap : createPluginBootstrap
const boot = await bootstrap({
  ...setup.options,
  jobs: {
    ...setup.options.jobs,
    async resolveScope(request, signal) {
      if (request.threadId === agentThreadId) {
        if (boundary === 'job-ack-lost' && request.operation === 'maintain')
          return null
        if (
          boundary === 'before-agent-job' &&
          request.operation === 'submit' &&
          ++agentSubmits === 2
        ) {
          entered.resolve()
          await held
        }
      }
      return setup.options.jobs.resolveScope(request, signal)
    },
  },
})
assert(boot.workflows)
await boot.start()
const request = await toolAgentWorkflowRequest(boot, host, setup.reference)
agentThreadId = request.definition.nodes[1].threadId
requireSuccess(await boot.workflows.submit(caller(host), request))
if (boundary === 'job-ack-lost')
  await waitForValue(() => (confirmationLost ? true : undefined))
else await entered.promise

const db = new Database(path, { readonly: true })
try {
  const row = db
    .query<{ job_id: string | null; source_invocation_id: string | null }, []>(
      'SELECT job_id, source_invocation_id FROM harness_workflow_nodes WHERE position = 1',
    )
    .get()
  assert(row)
  assert.equal(row.job_id !== null, boundary === 'job-ack-lost')
  assert.equal(row.source_invocation_id !== null, boundary === 'job-ack-lost')
  assert.deepEqual(
    db.query('SELECT status, turn_id FROM harness_jobs').get(),
    boundary === 'job-ack-lost' ? { status: 'queued', turn_id: null } : null,
  )
  assert.deepEqual(db.query('SELECT status FROM harness_turns').get(), {
    status: boundary === 'tool-dispatched' ? 'running' : 'completed',
  })
  assert.equal(setup.model.requests.length, 0)
} finally {
  db.close()
}
setInterval(() => {}, 60_000)
process.stdout.write(`${boundary}\n`)
await held
