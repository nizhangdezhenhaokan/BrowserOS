import assert from 'node:assert/strict'
import { ExpertTaskTargetSchema } from '@browseros/harness-protocol/app/expert-task'
import {
  type ExpertTurnTarget,
  ExpertTurnTargetSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import type { ExpertTurnProbe } from './sidebar-expert-turn'
import { mountSignedProgress } from './sidebar-progress'
import { type HistoryTestPanel, ledger, page } from './sidebar-thread-history'

type Inspect = HistoryTestPanel['inspect']
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const row = `${root}.querySelector('.thread-turn')`
const task = `${row}?.querySelector('.thread-expert-task')`
const calls = 'harnessWorkspaceCardCalls'
const online = 'harnessWorkspaceSocketCount()===1'
const count = (method: string) =>
  `${calls}.filter(f=>f.method==='${method}').length`
const result = (text: string, kind = 'report') =>
  `${online} && ${task}?.querySelector('.expert-${kind}-text')?.textContent.includes(${JSON.stringify(text)})`
const first = result('专家已收到')
const queried = result('受控查询')
const cancelled = result('受控取消')
const answer = result('专家已收到', 'answer')
const watch = 'expert/turn/watch'
const unwatch = 'expert/turn/unwatch'
const read = 'expert/task/read'
const allowed = new Set([
  'initialize',
  'initialized',
  'thread/list/watch',
  'thread/list',
  'thread/read',
  'thread/turn/locate',
  'thread/turn/read',
  'history/watch',
  'history/read',
  watch,
  unwatch,
  'expert/turn/read',
  read,
])

async function select(
  panel: HistoryTestPanel,
  ref: ExpertTurnTarget,
  index: number,
  expected: string,
) {
  await panel.choose(index)
  await panel.selected(ref.threadId)
  await panel.until(`${root}.textContent.includes('定位最近执行')`)
  await panel.press('定位最近执行')
  await panel.until(expected)
  assert.equal(await panel.inspect(`${row}.dataset.turnId`), ref.turnId)
  assert.equal(
    await panel.inspect(`!!${task}.querySelector('b,i,script,img,a')`),
    false,
  )
  assert.equal(
    await panel.inspect(
      `/remote-task|remote-context|fixture-tenant|刷新远端任务|取消远端任务|批准一次/.test(${task}.textContent)`,
    ),
    false,
  )
}

async function verifyReads(
  panel: HistoryTestPanel,
  targets: readonly ExpertTurnTarget[],
) {
  const records = (await panel.inspect(calls)) as {
    method: string
    params: unknown
  }[]
  for (const frame of records) {
    assert(allowed.has(frame.method), frame.method)
    if (frame.method === watch)
      assert(
        targets.some(({ threadId, turnId, acceptedSeq }) => {
          const f = frame.params as Record<string, unknown>
          return (
            Object.keys(f).length === 3 &&
            f.threadId === threadId &&
            f.turnId === turnId &&
            f.acceptedSeq === acceptedSeq
          )
        }),
      )
  }
  assert.equal(
    await panel.inspect(
      "chrome.storage.session.get('harness.expert.text-turn').then(s=>Object.keys(s).length)",
    ),
    0,
  )
}
async function verifyRecovery(a: HistoryTestPanel, b: HistoryTestPanel) {
  await b.press('查看历史对话')
  await b.until(`!!${root}.querySelector('.thread-history') && ${cancelled}`)
  for (const p of [a, b]) {
    await p.press('首次回执')
    await p.until(first)
    await p.press('远端查询')
    await p.until(queried)
    await p.press('取消回执')
    await p.until(cancelled)
  }
  const handshakes = await a.inspect(count('initialize'))
  for (let i = 0; i < 3; i++) {
    const before = await a.inspect(count(unwatch))
    const toggle = `${row}.querySelector('[data-disclosure-row]').click()`
    await a.inspect(toggle)
    await a.until(`!${task} && ${count(unwatch)}===${before}+1 && ${online}`)
    await a.press('定位最近执行')
    await a.until(cancelled)
  }
  assert.equal(await a.inspect(count('initialize')), handshakes)
  await b.hold(read, () => b.press('核对本地记录'))
  const old = await b.inspect(count(watch))
  await b.inspect('harnessWorkspaceCardDisconnect()')
  await b.until(`${count(watch)}>${old} && ${cancelled}`)
  await b.release(read)
  await b.until(cancelled)
  await b.close()
  await b.press('打开历史')
  await b.until(cancelled)
  await b.close()
}

/** 在独立发起页和临时 Profile 上构造真实受控任务，两个历史页面只调用读取和观察。 */
export async function verifySignedThreadExpert(
  left: Inspect,
  right: Inspect,
  submit: Inspect,
  path: string,
  send: ExpertTurnProbe,
) {
  const panels = [page(left), page(right)] as const
  const [a, b] = panels
  const command = (action: string, target?: unknown) =>
    submit(`expertHistoryFixture(${JSON.stringify({ action, target })})`)
  await Promise.all(
    panels.map((p) => mountSignedProgress(p.inspect, 'thread-history')),
  )
  try {
    send.mode('task')
    const reports = ExpertTaskTargetSchema.parse(await command('reports'))
    const support = ExpertTurnTargetSchema.parse(await command('support'))
    const before = ledger(path)
    await a.open(3)
    await select(a, reports, 1, first)
    assert.deepEqual(ledger(path), before)
    const handshakes = await a.inspect(count('initialize'))
    send.answer('TASK_STATE_WORKING', '受控查询 <i>保留文本</i>')
    assert.equal(await command('query', reports), 'updated')
    await a.until(queried)
    send.answer('TASK_STATE_CANCELED', '受控取消')
    assert.equal(await command('cancel', reports), 'settled')
    await a.until(cancelled)
    assert.equal(await a.inspect(count('initialize')), handshakes)
    const settled = ledger(path)
    await b.open(3)
    await select(b, reports, 1, cancelled)
    await verifyRecovery(a, b)
    assert.deepEqual(ledger(path), settled)
    await select(a, support, 0, answer)
    await a.hold('expert/turn/read', () => a.press('核对本地记录'))
    const connections = await a.inspect(count('initialize'))
    assert.equal(await command('disable'), 'disabled')
    const revoked = `${task}?.textContent.includes('原专家版本或授权已失效') && !${task}.querySelector('.expert-result')`
    await a.until(revoked)
    await a.release('expert/turn/read')
    await a.until(revoked)
    assert.equal(await a.inspect(count('initialize')), connections)
    await a.close()
    await a.press('打开历史')
    await a.until(revoked)
    await a.close()
    for (const p of panels) await verifyReads(p, [reports, support])
    assert.deepEqual(ledger(path), settled)
    console.log(
      'Signed expert history PASS: two panels, original non-latest request, both renderers, query and cancel, no replay, revoked, drained',
    )
  } catch (error) {
    for (const panel of panels)
      console.error(
        '专家历史现场',
        await panel.inspect(
          `[${root}?.textContent.slice(-550),${calls}.map(x=>x.method).slice(-20),harnessWorkspaceSocketCount()]`,
        ),
      )
    throw error
  } finally {
    for (const p of panels) await p.inspect('unmountHarnessProgress()')
  }
}
