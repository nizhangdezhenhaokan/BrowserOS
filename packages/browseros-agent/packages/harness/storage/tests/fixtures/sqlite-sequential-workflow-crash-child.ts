import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { caller, requireSuccess } from './core-sqlite-harness'
import { jobOptions, sequentialWorkflowJobRequest } from './job-options'
import { loopFixture, modelFixture } from './native-loop'
import { sequentialWorkflowRequest } from './workflow-request'

const [boundary, path, composition, entry] = process.argv.slice(2)
assert(path && (composition === 'static' || composition === 'cordis'))
assert(
  boundary === 'before-advance' ||
    boundary === 'advance-receipt-lost' ||
    boundary === 'unknown-effect' ||
    boundary === 'complete',
)

const host = 'sequential-old'
const viaJob = entry === 'workflow-job'
const held = new Promise<never>(() => {})
const startedTool = Promise.withResolvers<void>()
let confirmationLost = false
let submitted = false
let submits = 0
const model = modelFixture({ finalStep: boundary === 'unknown-effect' ? 2 : 1 })
const fixture = loopFixture(path, model, false, undefined, host, 'static', {
  inputSchema: { type: 'integer' },
  async execute() {
    startedTool.resolve()
    return held
  },
})
const bootstrap =
  composition === 'static' ? createCoreBootstrap : createPluginBootstrap
if (boundary === 'advance-receipt-lost') {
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
        throw new Error('B 的 Job 和源检查点已提交，回执丢失')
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
    ...(viaJob && { maxQueuedPerProfile: 1 }),
    async resolveScope(request, signal) {
      if (
        boundary === 'before-advance' &&
        request.operation === 'submit' &&
        (viaJob ? ++submits === 3 : submitted)
      )
        return held
      if (
        boundary === 'advance-receipt-lost' &&
        confirmationLost &&
        request.operation === 'maintain'
      )
        return null
      return jobSetup.resolveScope(request, signal)
    },
  },
})
assert(boot.workflows && boot.jobs)
await boot.start()
const who = caller(host)
const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
const receipt = viaJob
  ? requireSuccess(
      await boot.jobs.submit(
        who,
        sequentialWorkflowJobRequest(thread.threadId),
      ),
    )
  : requireSuccess(
      await boot.workflows.submit(
        who,
        sequentialWorkflowRequest(thread.threadId),
      ),
    )
submitted = true

if (boundary === 'unknown-effect') await startedTool.promise
const db = new Database(path, { readonly: true })
try {
  const facts = db.query<
    { position: number; status: string | null; checkpoint: number | null },
    [string]
  >(`
    SELECT node.position, job.status, node.source_job_seq AS checkpoint
      FROM harness_workflow_nodes node
      LEFT JOIN harness_jobs job USING (profile_id, subject_id, thread_id, job_id, job_request_id)
     WHERE node.run_id = ? ORDER BY node.position
  `)
  const deadlineAt = performance.now() + 4_000
  const parent = db.query<
    {
      workflow_run_id: string | null
      status: string
      claim_token: string | null
    },
    [string]
  >(
    'SELECT workflow_run_id, status, claim_token FROM harness_jobs WHERE job_id = ?',
  )
  const readFacts = () => {
    const runId =
      'workflowRunId' in receipt
        ? receipt.workflowRunId
        : parent.get(receipt.jobId)?.workflow_run_id
    return runId ? facts.all(runId) : []
  }
  const firstStatus = boundary === 'unknown-effect' ? 'running' : 'completed'
  const secondStatus =
    boundary === 'complete'
      ? 'completed'
      : boundary === 'advance-receipt-lost'
        ? 'queued'
        : null
  let state = readFacts()
  while (
    (state[0]?.status !== firstStatus || state[1]?.status !== secondStatus) &&
    performance.now() < deadlineAt
  ) {
    await Bun.sleep(5)
    state = readFacts()
  }
  assert.deepEqual(state, [
    { position: 0, status: firstStatus, checkpoint: null },
    {
      position: 1,
      status: secondStatus,
      checkpoint: secondStatus === null ? null : 4,
    },
  ])
  if (boundary === 'advance-receipt-lost') assert(confirmationLost)
  if (!('workflowRunId' in receipt)) {
    const found = parent.get(receipt.jobId)
    assert(found?.workflow_run_id)
    assert.equal(
      found.status,
      boundary === 'complete' ? 'completed' : 'running',
    )
    assert.equal(found.claim_token, null)
  }
  assert.equal(model.requests.length, boundary === 'complete' ? 2 : 1)
} finally {
  db.close()
}
if (boundary === 'complete') {
  const shutdown = await boot.shutdown({
    signal: AbortSignal.timeout(5_000),
    deadlineAt: Date.now() + 5_000,
  })
  assert.equal(shutdown.status, 'stopped')
  process.stdout.write('complete\n')
} else {
  setInterval(() => {}, 60_000)
  process.stdout.write(`${boundary}\n`)
  await held
}
