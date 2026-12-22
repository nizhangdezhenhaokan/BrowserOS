import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import type { TurnStartResult } from '@browseros/harness-protocol/app/turn'
import { verifyBrowserInterruptExit } from './sidebar-browser-interrupt'
import { mountSignedProgress } from './sidebar-progress'
import {
  type ThreadApprovalProbe,
  type ThreadApprovalScenario,
  verifySignedThreadApproval,
} from './sidebar-thread-approval'
import { type HistoryTestPanel, page } from './sidebar-thread-history'

type Inspect = HistoryTestPanel['inspect']
const method = 'thread/turn/read'
const proof = 'browser/turn/delegation/read'
const write = 'browser/turn/interrupt'
const approvalRead = 'browser/turn/approval/read'
function target({ threadId, turnId, acceptedSeq }: TurnStartResult) {
  return { threadId, turnId, acceptedSeq }
}
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const card = `${root}.querySelector('.thread-turn')`
const open = `${card}?.querySelector('[data-disclosure-row]')`
const saved = "sessionStorage.getItem('browseros.harness.thread-selection.v1')"
const socket = 'harnessWorkspaceSocketCount()===1'
const idle = 'harnessWorkspaceSocketCount()===0'
// Browser 工具在等候审批期间的持久根执行仍是 running。审批 Item 单独核验。
const pending = 'running'
const state = (value: string) =>
  `${socket} && ${card}?.dataset.turnState===${JSON.stringify(value)} && ${card}.getAttribute('aria-busy')==='false'`

async function confirmCalls(
  panel: HistoryTestPanel,
  receipt: TurnStartResult,
  writes = 0,
  reconnects?: number,
) {
  const calls = (await panel.inspect(
    'harnessWorkspaceCardCalls.splice(0)',
  )) as { method: string; params?: Record<string, unknown> }[]
  if (reconnects !== undefined)
    assert.equal(
      calls.filter((c) => c.method === 'initialize').length,
      reconnects,
    )
  assert.equal(calls.filter((c) => c.method === write).length, writes)
  const reads = calls.filter((call) => call.method === method)
  assert(reads.length > 0)
  for (const call of calls) {
    assert(
      [
        'initialize',
        'initialized',
        'thread/list/watch',
        'thread/list',
        'thread/read',
        'history/watch',
        'history/read',
        method,
        proof,
        approvalRead,
        write,
      ].includes(call.method),
      call.method,
    )
    if (call.method === proof || call.method === write)
      assert.deepEqual(call.params, target(receipt))
    if (call.method === approvalRead)
      assert.deepEqual(call.params, {
        threadId: receipt.threadId,
        turnId: receipt.turnId,
      })
    if (call.method !== method) continue
    const seq = call.params?.throughSeq
    assert(typeof seq === 'number' && seq >= receipt.acceptedSeq)
    assert.deepEqual(call.params, {
      threadId: receipt.threadId,
      turnId: receipt.turnId,
      throughSeq: seq,
    })
  }
  const locator = String(await panel.inspect(saved))
  assert(locator.includes(receipt.turnId))
  for (const key of [
    'status',
    'clientRequestId',
    'startedAt',
    'completedAt',
    'approvalId',
    'ticket',
    'params',
    'cursor',
  ])
    assert(!locator.includes(key), key)
  return reads.length
}

export type ThreadTurnScenario =
  | 'turn-state'
  | 'turn-interrupt'
  | 'turn-interrupt-lost'
  | ThreadApprovalScenario

const control = `${card}?.querySelector('.turn-interrupt')`
const button = `${control}?.querySelector('button:not([disabled])')`
const stop = '取消本次摘要'
const verify = '核对原任务状态'
const again = '再次取消本次摘要'
const records = `chrome.storage.session.get('harness.browser.pending-interrupt')
  .then(v=>v['harness.browser.pending-interrupt']?.entries ?? [])`
function enabled(panel: HistoryTestPanel, label: string) {
  return panel.until(
    `${socket} && ${button}?.textContent===${JSON.stringify(label)}`,
  )
}

async function stopInHistory(
  a: HistoryTestPanel,
  b: HistoryTestPanel,
  receipt: TurnStartResult,
  lost: boolean,
) {
  await Promise.all([enabled(a, stop), enabled(b, stop)])
  if (lost) {
    // 首次取消未到 Host。连接恢复不能重发，普通刷新不能解锁。
    await b.inspect('harnessWorkspaceCardDropNextInterrupt()')
    await b.press(stop)
    await b.until('harnessWorkspaceCardEvidence.droppedInterrupt===true')
    await enabled(a, verify)
    await b.inspect('harnessWorkspaceCardDisconnect()')
    // 原尝试可在扩展会话恢复时先出现。必须等新连接上的根执行核对结束，再点击刷新。
    await b.until(state(pending))
    await enabled(b, verify)
    await b.press('刷新执行状态')
    await b.until(state(pending))
    await enabled(b, verify)
    await confirmCalls(b, receipt, 1, 1)
    await b.press(verify)
    await enabled(b, again)
    await b.hold(write, () => b.press(again))
    const response = (await b.inspect(
      `harnessWorkspaceCardHeldResult('${write}')`,
    )) as { status: string }
    assert(['cancelling', 'cancelled'].includes(response.status))
    // 第二次真实提交，丢失交付给原连接的回执，重挂后按原 ID 确认。
    await b.inspect('harnessWorkspaceCardDisconnect()')
    await enabled(b, verify)
    await b.release(write)
    await confirmCalls(b, receipt, 1, 1)
    await b.close()
    await b.press('打开历史')
    await enabled(b, verify)
    await b.until(state('cancelled'))
    await b.press(verify)
    // 重挂先核对原目录选择，释放目录连接后才由正文订阅接管。
    assert.deepEqual(
      await b.inspect(
        "harnessWorkspaceCardCalls.filter(c=>c.method.endsWith('/watch')).map(c=>c.method)",
      ),
      ['thread/list/watch', 'history/watch'],
    )
    await confirmCalls(b, receipt, 0, 2)
    await confirmCalls(a, receipt, 0, 0)
  } else {
    // 让左页在原任务锁内等待一次真实状态回包。右页此时仍持有有效的停止按钮。
    await a.inspect(`harnessWorkspaceCardHoldNextResponse('${write}');void 0`)
    await a.hold(method, () => a.press(stop))
    await b.press(stop)
    await b.until(`${control}?.textContent.includes('取消结果未确认')`)
    await a.release(method)
    await a.until(`harnessWorkspaceCardHasHeldResponse('${write}')`)
    await Promise.all([
      a.until(state('cancelled')),
      b.until(state('cancelled')),
    ])
    // 即使先收到提交提示和实际终态，回包仍在原连接，只允许该次操作结清。
    assert.equal(((await a.inspect(records)) as unknown[]).length, 1)
    await a.release(write)
    await confirmCalls(a, receipt, 1, 0)
    await confirmCalls(b, receipt, 0, 0)
  }
  for (const panel of [a, b]) {
    await panel.until(`${state('cancelled')} && !${control}`)
    assert.deepEqual(await panel.inspect(records), [])
    assert.equal(await panel.inspect(`${card}.dataset.turnId`), receipt.turnId)
    assert.equal(
      await panel.inspect(`${root}.querySelectorAll('.thread-turn').length`),
      1,
    )
  }
}

/** 原只读基线由独立控制页取消。停止场景始终通过目录或固定历史当前连接。 */
export async function verifySignedThreadTurn(
  left: Inspect,
  right: Inspect,
  receipt: TurnStartResult,
  path: string,
  release: () => void,
  scenario: ThreadTurnScenario,
  verifyAdmission: () => Promise<unknown>,
  cancel: () => Promise<unknown>,
  approvalProbe: ThreadApprovalProbe,
) {
  const a = page(left),
    b = page(right)
  const panels = [a, b]
  await Promise.all(
    panels.map((panel) => mountSignedProgress(panel.inspect, 'thread-history')),
  )
  try {
    await Promise.all(
      panels.map(async (panel) => {
        await panel.open(2)
        await panel.choose(0)
        await panel.selected(receipt.threadId)
        await panel.until(state('running'))
        assert.equal(
          await panel.inspect(`${card}.dataset.turnId`),
          receipt.turnId,
        )
        assert.equal(await confirmCalls(panel, receipt), 1)
      }),
    )
    // 一个面板停留目录，一个面板进入固定历史。不得分别为状态再开一条连接。
    await b.press('查看历史对话')
    await b.until(
      `${state('running')} && !!${root}.querySelector('.history-messages article .thread-turn')`,
    )
    await confirmCalls(b, receipt)
    release()
    await b.until(`!!${root}.querySelector('[data-item-kind="approval"]')`)
    using check = new Database(path, { readonly: true })
    assert.deepEqual(
      check
        .query('SELECT status FROM harness_turns WHERE turn_id=?')
        .get(receipt.turnId),
      { status: pending },
    )
    await Promise.all(
      panels.map((p) =>
        p.until(
          `${state(pending)} && harnessWorkspaceCardCalls.some(c=>c.method==='${method}')`,
        ),
      ),
    )
    assert.equal(
      await right(`${root}.querySelectorAll('.thread-turn').length`),
      1,
    )
    const row = check
      .query<{ through_seq: number }, [string]>(
        'SELECT through_seq FROM harness_threads WHERE thread_id=?',
      )
      .get(receipt.threadId)
    assert(row && row.through_seq > receipt.acceptedSeq)
    for (const panel of panels) {
      await panel.inspect(`${open}.click()`)
      await panel.until(
        `${card}?.textContent.includes('当前核验水位 ${row.through_seq}')`,
      )
      await panel.until(state(pending))
      await confirmCalls(panel, receipt)
    }
    await b.hold(method, () => b.press('刷新执行状态'))
    await right('harnessWorkspaceCardDisconnect()')
    await b.until(state(pending))
    await b.release(method)
    await confirmCalls(b, receipt)
    await verifyAdmission()
    if (
      scenario !== 'turn-state' &&
      scenario !== 'turn-interrupt' &&
      scenario !== 'turn-interrupt-lost'
    ) {
      await verifySignedThreadApproval(
        a,
        b,
        path,
        receipt,
        scenario,
        approvalProbe,
      )
      return
    }
    if (scenario === 'turn-state') {
      // 保留一条观察连接，释放另一条给独立控制页，显式取消原接纳。
      await b.close()
      await a.hold(method, () => a.press('刷新执行状态'))
      const held = (await left(
        `harnessWorkspaceCardHeldResult('${method}')`,
      )) as Record<string, unknown>
      assert.equal(held.status, pending)
      assert.deepEqual(Object.keys(held).sort(), [
        'acceptedSeq',
        'completedAt',
        'createdAt',
        'startedAt',
        'status',
        'threadId',
        'throughSeq',
        'turnId',
      ])
      const decision = (await cancel()) as { status: string }
      assert(['cancelling', 'cancelled'].includes(decision.status))
      await a.until(
        `${root}.querySelector('.thread-details')?.textContent.includes('暂无活动任务')`,
      )
      await a.release(method)
      await a.until(state('cancelled'))
      await a.until(`${card}.textContent.includes('执行时长')`)
      await confirmCalls(a, receipt)
    } else {
      await stopInHistory(a, b, receipt, scenario === 'turn-interrupt-lost')
      await verifyBrowserInterruptExit(path, receipt)
      await b.close()
    }
    for (let i = 0; i < 2; i++) {
      await b.press('打开历史')
      await b.until(
        `${state('cancelled')} && !!${root}.querySelector('.thread-history .thread-turn-info')`,
      )
      assert.equal(await right(`${card}.dataset.turnId`), receipt.turnId)
      await confirmCalls(b, receipt)
      await b.close()
    }
    await a.close()
    await a.open(2)
    await a.until(state('cancelled'))
    await confirmCalls(a, receipt)
    await a.close()
    using db = new Database(path, { readonly: true })
    assert.deepEqual(
      db.query('SELECT thread_id,turn_id,status FROM harness_turns').all(),
      [
        {
          thread_id: receipt.threadId,
          turn_id: receipt.turnId,
          status: 'cancelled',
        },
      ],
    )
    console.log(
      scenario === 'turn-state'
        ? 'Signed root Turn PASS: directory and fixed history, two panels, pending approval, late reply, actual cancellation, reconnect and remount'
        : 'Signed root Turn stop PASS: ' +
            scenario +
            ', original admission, two signed panels, no extra connection, actual exit and remount',
    )
  } finally {
    release()
    for (const panel of panels) {
      await panel.inspect('unmountHarnessProgress()')
      await panel.until(idle)
    }
  }
}
