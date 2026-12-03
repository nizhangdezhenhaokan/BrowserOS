import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { caller, requireSuccess } from './core-sqlite-harness'
import { jobOptions } from './job-options'
import { loopFixture, modelFixture } from './native-loop'

const [boundary, path, composition] = process.argv.slice(2)
assert(path && (composition === 'static' || composition === 'cordis'))
assert(
  boundary === 'claimed' ||
    boundary === 'confirmation-lost' ||
    boundary === 'tool-dispatched' ||
    boundary === 'turn-settled',
)
const host = 'job-old'
const entered = Promise.withResolvers<void>()
const held = new Promise<never>(() => {})
let deferJobSettlement = false
const model = modelFixture({
  finalStep: boundary === 'turn-settled' ? 1 : 2,
  onExecute() {
    if (boundary !== 'turn-settled') return
    deferJobSettlement = true
    entered.resolve()
  },
})
const fixture = loopFixture(path, model, false, undefined, host, 'static', {
  inputSchema: { type: 'integer' },
  async execute() {
    entered.resolve()
    return held
  },
})
const bootstrap =
  composition === 'static' ? createCoreBootstrap : createPluginBootstrap
let confirmationLost = false
if (boundary === 'confirmation-lost') {
  const query = Database.prototype.query
  Database.prototype.query = function (this: Database, sql: string) {
    const statement = query.call(this, sql)
    if (
      sql === 'COMMIT' &&
      !confirmationLost &&
      query
        .call(this, "SELECT 1 FROM harness_jobs WHERE status = 'running'")
        .get()
    ) {
      const run = statement.run.bind(statement)
      statement.run = (...args) => {
        run(...args)
        confirmationLost = true
        entered.resolve()
        throw new Error('原 Job 与 Turn 已提交，确认回执丢失')
      }
    }
    return statement
  } as typeof query
}
const jobs = jobOptions(host)
const boot = await bootstrap({
  ...fixture.options,
  jobs: {
    ...jobs,
    resolveScope(request, signal) {
      if (deferJobSettlement && request.operation === 'maintain')
        return Promise.resolve(null)
      return jobs.resolveScope(request, signal)
    },
  },
  core: {
    ...fixture.options.core,
    async resolveOwnerScope(target) {
      // 将旧 Host 留在确认丢失处，冷启动用例由新 Host 收尾。
      if (confirmationLost) await held
      return fixture.options.core.resolveOwnerScope(target)
    },
    async resolveAdmissionPlan(...args) {
      if (boundary === 'claimed') {
        entered.resolve()
        return held
      }
      return fixture.options.core.resolveAdmissionPlan(...args)
    },
  },
})
assert(boot.jobs)
await boot.start()
const who = caller(host)
const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
const job = requireSuccess(
  await boot.jobs.submit(who, {
    threadId: thread.threadId,
    jobRequestId: 'original',
    input: [{ type: 'text', text: '检查 Job 重启' }],
  }),
)
await entered.promise
const db = new Database(path, { readonly: true })
if (boundary === 'turn-settled') {
  const terminal = db.query<{ status: string }, []>(
    'SELECT status FROM harness_turns',
  )
  const deadlineAt = performance.now() + 3_000
  while (
    terminal.get()?.status !== 'completed' &&
    performance.now() < deadlineAt
  )
    await Bun.sleep(5)
  assert.equal(terminal.get()?.status, 'completed')
}
assert.deepEqual(
  db
    .query(
      'SELECT status, turn_id IS NOT NULL AS linked FROM harness_jobs WHERE job_id = ?',
    )
    .get(job.jobId),
  boundary === 'claimed'
    ? { status: 'claimed', linked: 0 }
    : { status: 'running', linked: 1 },
)
if (boundary === 'confirmation-lost') assert.equal(model.requests.length, 0)
if (boundary === 'tool-dispatched')
  assert.deepEqual(
    db.query('SELECT dispatch_claimed FROM harness_tool_invocations').get(),
    { dispatch_claimed: 1 },
  )
db.close()
setInterval(() => {}, 60_000)
process.stdout.write(`${boundary}\n`)
await held
