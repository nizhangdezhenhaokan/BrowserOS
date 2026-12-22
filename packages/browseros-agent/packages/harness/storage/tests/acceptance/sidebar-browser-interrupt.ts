import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import {
  TurnInterruptResultSchema,
  type TurnStartResult,
} from '@browseros/harness-protocol/app/turn'
import { waitForValue } from '../fixtures/tool-task'
import {
  openLiveDelegation,
  readDelegation,
  verifyBrowserConnections,
  verifyBrowserDelegation,
  watchDelegation,
} from './sidebar-browser-delegation'
import { mountSignedProgress, progressControls } from './sidebar-progress'

type Inspect = (expression: string) => Promise<unknown>
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const panel = `${root}.querySelector('.browser-turn-interrupt')`
const approval = `${root}.querySelector('.browser-turn-approval')`
const read = 'browser/turn/approval/read'
const write = 'browser/turn/interrupt'
const check = '核对原任务状态'
const cancel = '取消本次摘要'
const again = '再次取消本次摘要'
const latest = '查看上次网页摘要'
const finished = '网页摘要 · 已取消收起'
const storage = `chrome.storage.session.get('harness.browser.pending-interrupt')
  .then(v => v['harness.browser.pending-interrupt']?.entries ?? [])`

function page(inspect: Inspect, receipt: TurnStartResult) {
  const { turnId } = receipt
  const actions = progressControls(inspect, '.browser-turn-progress')
  const { until, text } = actions
  const button = (label: string) =>
    until(
      `${panel}?.querySelector('button')?.textContent === ${JSON.stringify(label)} &&
     ${panel}.textContent.includes(${JSON.stringify(turnId)}) && !${panel}.querySelector('button').disabled`,
    )
  function verifyCalls(sockets: number, ...connections: string[][]) {
    return verifyBrowserConnections(inspect, receipt, connections, sockets)
  }
  async function remount() {
    await inspect('globalThis.changeHarnessConversation()')
    await text(latest)
    await button(check)
    assert.equal(await inspect(approval), null)
  }
  return { inspect, ...actions, button, verifyCalls, remount }
}

type Page = ReturnType<typeof page>

/** 阻断第一次请求，保留真实连接。另一签名文档可查状态，但不能在第一条请求上排队。 */
async function verifyPeer(
  source: Page,
  inspect: Inspect,
  receipt: TurnStartResult,
) {
  await mountSignedProgress(inspect)
  const peer = page(inspect, receipt)
  await peer.text(latest)
  await peer.click(latest)
  await peer.button(cancel)
  await peer.verifyCalls(1, [watchDelegation, read])
  await source.inspect('globalThis.harnessWorkspaceCardDropNextInterrupt()')
  await source.click(cancel)
  await source.until('globalThis.harnessWorkspaceCardEvidence.droppedInterrupt')
  await peer.button(check)
  await peer.until(`!${approval}`)
  await peer.click(check)
  await peer.button(again)
  await peer.click(again)
  await peer.button(check)
  await peer.verifyCalls(1, [watchDelegation, read], [watchDelegation, read])
  await source.inspect('globalThis.harnessWorkspaceCardDisconnect()')
  await source.button(check)
  await source.remount()
  await source.verifyCalls(0, [watchDelegation, read, write])
  await peer.click(check)
  await peer.button(again)
  await peer.verifyCalls(
    1,
    [watchDelegation, read],
    [watchDelegation, read],
    [watchDelegation, read],
  )
  await peer.hold(again, write)
  await source.button(check)
  return peer
}

export async function verifyBrowserInterruptExit(
  path: string,
  receipt: TurnStartResult,
) {
  using db = new Database(path, { readonly: true })
  const done = db.query(
    "SELECT 1 FROM harness_turns WHERE thread_id=? AND turn_id=? AND status='cancelled'",
  )
  await waitForValue(
    () => done.get(receipt.threadId, receipt.turnId) ?? undefined,
  )
  const events = db
    .query(`SELECT json_extract(event_json, '$.type') AS event,
    json_extract(event_json,'$.payload.turn.status') AS status FROM harness_events
    WHERE thread_id=? AND json_extract(event_json, '$.payload.turn.status') IN ('cancelling','cancelled')
    ORDER BY seq`)
    .all(receipt.threadId)
  assert.deepEqual(events, [
    { event: 'turn/status_changed', status: 'cancelling' },
    { event: 'turn/settled', status: 'cancelled' },
  ])
  assert.deepEqual(
    db
      .query(`SELECT
    (SELECT count(*) FROM harness_turns) AS turns,
    (SELECT count(*) FROM harness_delegations) AS children,
    (SELECT count(*) FROM harness_tool_invocations WHERE dispatch_claimed=1) AS dispatched,
    (SELECT count(*) FROM harness_tool_approvals) AS approvals,
    (SELECT count(*) FROM harness_tool_approvals WHERE decision_json IS NOT NULL OR consumption_id IS NOT NULL) AS decisions
    `)
      .get(),
    { turns: 1, children: 0, dispatched: 0, approvals: 1, decisions: 0 },
  )
}

/** 真实签名侧栏经原授权提交。同一接纳的取消仅能由 Shell 的独立按钮发起。 */
export async function verifyBrowserSidebarInterrupt(
  inspect: Inspect,
  other: Inspect,
  path: string,
  receipt: TurnStartResult,
  mode: 'receipt' | 'drop-request' | 'drop-receipt',
) {
  const source = page(inspect, receipt)
  await source.button(cancel)
  assert.equal(
    await inspect(
      `${root}.querySelector('.browser-turn-progress').contains(${panel})`,
    ),
    false,
  )
  // 卸载贡献不撤销停止或审批，也不额外请求原页面。
  await inspect('globalThis.showHarnessContributions(false)')
  await source.until(`!${root}.querySelector('.browser-turn-progress')`)
  await source.button(cancel)
  await source.verifyCalls(1, [watchDelegation, read])
  await inspect('globalThis.showHarnessContributions(true)')
  await source.text('网页摘要 · 等待审批刷新收起')

  const crossed = mode === 'drop-request'
  const owner = crossed ? await verifyPeer(source, other, receipt) : source
  if (mode === 'receipt') {
    await mountSignedProgress(other)
    assert.deepEqual(await other('globalThis.harnessWatchWorkspaceGrant()'), {
      status: 'watching',
    })
  }
  // 丢回执时由另一签名页保持详情折叠，只从共享根观察核实取消。
  let observer: Page | undefined
  if (mode === 'drop-receipt') {
    await mountSignedProgress(other)
    observer = page(other, receipt)
    await observer.text(latest)
    await observer.click(latest)
    await observer.button(cancel)
    await observer.verifyCalls(1, [watchDelegation, read])
  }
  const finish =
    mode === 'receipt' ? await openLiveDelegation(inspect) : undefined
  if (!crossed) await owner.hold(cancel, write)
  const { threadId, turnId } = receipt
  const response = TurnInterruptResultSchema.parse(
    await owner.inspect(
      `globalThis.harnessWorkspaceCardHeldResult('${write}')`,
    ),
  )
  assert.equal(response.threadId, threadId)
  assert.equal(response.turnId, turnId)
  assert(['cancelling', 'cancelled'].includes(response.status))
  const entries = await inspect(storage)
  assert(Array.isArray(entries) && entries.length === 1)
  assert.deepEqual(entries[0].target.receipt, receipt)
  assert.deepEqual(Object.keys(entries[0]).sort(), [
    'attemptId',
    'target',
    'throughSeq',
  ])
  assert(entries[0].throughSeq < response.throughSeq)
  await owner.until(
    `!${approval} && ${panel}?.getAttribute('aria-busy') === 'true'`,
  )
  await verifyBrowserInterruptExit(path, receipt)
  const expected: string[][] = crossed
    ? [
        [watchDelegation, read],
        [watchDelegation, read],
        [watchDelegation, read, write],
      ]
    : [[watchDelegation, read, write]]
  await owner.text(finished)
  // 根任务已退出，Shell 仍等待用户点击的回执。终态不能自行消费本次尝试。
  assert.deepEqual(await inspect(storage), entries)
  assert.equal(
    await owner.inspect('globalThis.harnessWorkspaceSocketCount()'),
    1,
  )
  if (mode === 'drop-receipt') {
    assert(observer)
    await observer.text(finished)
    assert((await observer.verifyCalls(0, [watchDelegation, read])) >= 1)
    await observer.button(check)
    await owner.remount()
    await owner.verifyCalls(0, ...expected)
    await owner.release(write)
    await owner.button(check)
    await owner.click(check)
    expected.push([watchDelegation, read])
  } else {
    await owner.release(write)
    if (finish) {
      const reads = await finish('cancelled')
      expected[0] = [
        watchDelegation,
        read,
        readDelegation,
        write,
        ...Array(reads).fill(readDelegation),
      ]
      assert.equal(await other('globalThis.harnessWorkspaceSocketCount()'), 1)
      await other('globalThis.harnessWorkspaceCardDisconnect()')
      await other('globalThis.unmountHarnessProgress()')
    }
  }
  await owner.text(finished)
  assert((await owner.verifyCalls(0, ...expected)) >= 1)
  await verifyBrowserDelegation(
    owner.inspect,
    receipt,
    'cancelled',
    async () => {
      expected.push([readDelegation])
      await owner.verifyCalls(0, ...expected)
    },
  )
  await owner.text(finished)
  await source.until(`!${panel} && !${approval}`)
  assert.deepEqual(await inspect(storage), [])
  if (crossed) {
    await source.verifyCalls(0, [watchDelegation, read, write])
    await source.click(latest)
    await source.text(finished)
    await source.verifyCalls(
      0,
      [watchDelegation, read, write],
      [watchDelegation, read],
    )
    assert.deepEqual(await other('globalThis.harnessSidebarGrants'), [])
    await other('globalThis.unmountHarnessProgress()')
  }
  if (observer) {
    await observer.until(`!${panel} && !${approval}`)
    await observer.verifyCalls(0, [watchDelegation, read])
    await other('globalThis.unmountHarnessProgress()')
  }
  assert.equal(await inspect('globalThis.harnessSidebarGrants.length'), 1)
  await inspect('globalThis.unmountHarnessProgress()')
  console.log(
    `Signed Browser cancel PASS (${mode}), original root settled, no approval decision or child dispatch`,
  )
}
