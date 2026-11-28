/** 模型已进入 execute，事件流和 finished 都由旧进程持有。 */
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import type { ModelPrepareRequest } from '@browseros/harness-core-api/ports/model'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { caller, requireSuccess } from './core-sqlite-harness'
import { loopFixture, modelFixture } from './native-loop'

const [boundary, path, composition] = process.argv.slice(2)
assert(path && (composition === 'static' || composition === 'cordis'))
assert(boundary === 'model-running' || boundary === 'model-cancelling')
const host = 'native-crash-old'
const entered = Promise.withResolvers<ModelPrepareRequest>()
const held = new Promise<void>(() => {})
const model = modelFixture({
  onExecute: (_, request) => entered.resolve(request),
  beforeStep: () => held,
  finished: held,
})
const fixture = loopFixture(path, model, false, undefined, host)
const bootstrap =
  composition === 'static' ? createCoreBootstrap : createPluginBootstrap
const boot = await bootstrap(fixture.options)
await boot.start()
const who = caller(host)
const {
  thread: { threadId },
} = requireSuccess(await boot.facade.createThread(who, {}))
const { turnId } = requireSuccess(
  await boot.facade.startTurn(who, {
    threadId,
    clientRequestId: 'native-crash',
    budget: { maxModelAttempts: 1, maxInputTokens: 128, maxOutputTokens: 64 },
    input: [{ type: 'text', text: '模型执行中' }],
  }),
)
const request = await entered.promise
const cancelling = boundary === 'model-cancelling'
if (cancelling)
  requireSuccess(await boot.facade.interruptTurn(who, { threadId, turnId }))
assert.equal(request.signal.aborted, cancelling)

// 另一条只读连接证明边界已提交，父进程无需按时间猜测何时终止。
const db = new Database(path, { readonly: true })
const rows = db
  .query<{ request_json: string; settlement_json: string | null }, []>(
    'SELECT request_json, settlement_json FROM harness_model_attempts',
  )
  .all()
assert.equal(rows.length, 1)
const [attempt] = rows
assert(attempt)
assert.deepEqual(JSON.parse(attempt.request_json), model.requests[0])
assert.equal(attempt.settlement_json, null)
assert.deepEqual(
  db
    .query('SELECT status FROM harness_turns WHERE thread_id=? AND turn_id=?')
    .get(threadId, turnId),
  { status: cancelling ? 'cancelling' : 'running' },
)
assert.deepEqual(fixture.values, [])
db.close()
setInterval(() => {}, 60_000)
process.stdout.write(`${boundary}\n`)
await held
