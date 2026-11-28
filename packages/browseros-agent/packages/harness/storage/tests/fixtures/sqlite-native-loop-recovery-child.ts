/** 新进程经 Boot 扫描旧 Turn，复用正常门面查询历史和重试原请求。 */
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { caller, requireSuccess, scope } from './core-sqlite-harness'
import { loopFixture, modelFixture } from './native-loop'

const [path, composition, mode] = process.argv.slice(2)
assert(path && (composition === 'static' || composition === 'cordis'))
assert(
  mode === 'recover' ||
    mode === 'repeat' ||
    mode === 'deny-domain' ||
    mode === 'deny-owner',
)
const host = `native-${mode}`
const model = modelFixture()
const fixture = loopFixture(path, model, false, undefined, host)
const db = new Database(path, { readonly: true })
const row = db
  .query<{ thread_id: string; turn_id: string; admission_json: string }, []>(
    'SELECT thread_id,turn_id,admission_json FROM harness_admissions JOIN harness_turns USING (profile_id,thread_id,client_request_id)',
  )
  .get()
assert(row)
const admission = JSON.parse(row.admission_json)
const target = { threadId: row.thread_id, turnId: row.turn_id }
let handoff = false
let ownerChecks = 0
let checks = 0
let denied = false
const recovery = createBootStartupRecovery({
  clock: fixture.options.core.clock,
  maxTargets: 1,
  maxRecoveryFacts: 4,
  async resolveScope() {
    return scope(host, 'write')
  },
  async verifyRecovery({ admission: old }, signal) {
    signal.throwIfAborted()
    checks++
    assert(handoff)
    assert.equal(old.hostEpoch, 'native-crash-old')
    assert.equal(old.proposedExecution.turnId, target.turnId)
    // 父进程已确认本地 FakeModel 所在进程死亡，且有同一执行的未结算请求。
    const pending = db
      .query(
        'SELECT attempt FROM harness_model_attempts WHERE host_epoch=? AND thread_id=? AND turn_id=? AND settlement_json IS NULL',
      )
      .all(old.hostEpoch, target.threadId, target.turnId)
    assert.deepEqual(pending, [{ attempt: 1 }])
    if (mode === 'deny-domain') {
      denied = true
      throw new Error('缺少旧执行退出证据')
    }
    return { ok: true, value: null }
  },
})
const bootstrap =
  composition === 'static' ? createCoreBootstrap : createPluginBootstrap
async function start() {
  const boot = await bootstrap({
    ...fixture.options,
    storage: {
      ...fixture.options.storage,
      async verifyPreviousHost(previous) {
        ownerChecks++
        handoff =
          previous.hostEpoch === 'native-crash-old' &&
          previous.generation === 1n &&
          mode !== 'deny-owner'
        return handoff
      },
    },
    core: { ...fixture.options.core, checkStartup: recovery.checkStartup },
  })
  try {
    await boot.start()
    return boot
  } catch (error) {
    await boot.shutdown({
      signal: AbortSignal.timeout(5000),
      deadlineAt: Date.now() + 5000,
    })
    throw error
  }
}
try {
  if (mode === 'deny-owner' || mode === 'deny-domain') {
    await assert.rejects(start)
    assert.equal(ownerChecks, 1)
    assert.equal(checks, mode === 'deny-domain' ? 1 : 0)
    assert.equal(denied, mode === 'deny-domain')
  } else {
    const boot = await start()
    try {
      assert.equal(checks, mode === 'recover' ? 1 : 0)
      const who = caller(host)
      assert.equal(
        requireSuccess(await boot.facade.readTurn(who, target)).turn.status,
        'interrupted',
      )
      const thread = requireSuccess(
        await boot.facade.readThread(who, { threadId: target.threadId }),
      )
      assert.equal(thread.activeTurnId, null)
      const history = requireSuccess(
        await boot.facade.readHistory(who, { threadId: target.threadId }),
      )
      assert.equal(history.throughSeq, thread.throughSeq)
      assert.deepEqual(
        history.items.map((item) => item.payload.type),
        ['user_message'],
      )
      assert.deepEqual(
        requireSuccess(await boot.facade.startTurn(who, admission.request)),
        admission.receipt,
      )
    } finally {
      const stopped = await boot.shutdown({
        signal: AbortSignal.timeout(5000),
        deadlineAt: Date.now() + 5000,
      })
      assert.equal(stopped.status, 'stopped')
    }
  }
  assert.deepEqual(model.requests, [])
  assert.deepEqual(fixture.values, [])
} finally {
  db.close()
}
