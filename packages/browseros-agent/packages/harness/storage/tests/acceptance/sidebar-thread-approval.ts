import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import {
  type ApprovalRespondParams,
  type ApprovalRespondResult,
  type ApprovalTarget,
  PendingApprovalSchema,
} from '@browseros/harness-protocol/app/approval'
import type { TurnStartResult } from '@browseros/harness-protocol/app/turn'
import { verifyBrowserInterruptExit } from './sidebar-browser-interrupt'
import {
  reconnectThreadDelegation,
  verifyLiveDelegation,
  verifyThreadDelegation,
} from './sidebar-thread-delegation'
import type { HistoryTestPanel } from './sidebar-thread-history'
import {
  locateFinishedTurn,
  verifyThreadSummary,
} from './sidebar-thread-summary'

// 受控 Provider 收到的已提交请求数。批准才会进入 Browser 子执行。
export const threadApprovalScenarios = [
  {
    submitBrowserTurn: 'turn-approval-approve',
    requests: 4,
    state: 'completed',
  },
  {
    submitBrowserTurn: 'turn-approval-reject',
    requests: 2,
    state: 'completed',
  },
  { submitBrowserTurn: 'turn-approval-lost', requests: 4, state: 'completed' },
  {
    submitBrowserTurn: 'turn-approval-unsent',
    requests: 1,
    state: 'cancelled',
  },
  { submitBrowserTurn: 'turn-approval-stop', requests: 1, state: 'cancelled' },
  {
    submitBrowserTurn: 'turn-approval-revoked',
    requests: 1,
    state: 'cancelled',
  },
] as const
export type ThreadApprovalScenario =
  (typeof threadApprovalScenarios)[number]['submitBrowserTurn']
export function threadApprovalScenario(mode: unknown) {
  return threadApprovalScenarios.find((item) => item.submitBrowserTurn === mode)
}
export type ThreadApprovalProbe = {
  revoke(): Promise<void>
  verify(answer: ApprovalRespondParams): Promise<ApprovalRespondResult>
}
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const row = `${root}.querySelector('.thread-turn')`
const approval = `${row}?.querySelector('.browser-turn-approval')`
const actions = `${approval}?.querySelector('.browser-approval-actions')`
const online = 'harnessWorkspaceSocketCount()===1'
const ready = `${online} && ${actions}?.querySelectorAll('button:not([disabled])').length===2`
const recover = `${online} && !${actions} && ${approval}?.textContent.includes('核对审批回执')`
const records =
  "chrome.storage.session.get('harness.browser.approval-attempts').then(x=>x['harness.browser.approval-attempts']??[])"
const read = 'browser/turn/approval/read'
const respond = 'approval/respond'
const check = 'browser/turn/approval/receipt/read'
const cancel = 'browser/turn/interrupt'
const allowed = new Set([
  'initialize',
  'initialized',
  'thread/list/watch',
  'thread/list',
  'thread/read',
  'thread/turn/read',
  'thread/turn/locate',
  'agent/execution/read',
  'browser/turn/result/read',
  'history/watch',
  'history/read',
  'browser/turn/delegation/read',
  'browser/turn/delegation/watch',
  'browser/turn/delegation/unwatch',
  read,
  respond,
  check,
  cancel,
])
const settled = (status: string) =>
  `${online} && !${actions} && ${row}?.dataset.turnState===${JSON.stringify(status)} && ${row}.getAttribute('aria-busy')==='false'`

// 将两个明确的人机操作排到同一把原登记锁前。放开时两页都已看过同一项待审批。
async function compete(
  first: HistoryTestPanel,
  other: HistoryTestPanel,
  reject: boolean,
) {
  const key = "'session:harness.browser.approval-attempts'"
  await first.inspect(
    `new Promise(ready=>{navigator.locks.request(${key},()=>new Promise(release=>{globalThis.releaseApprovalTestLock=release;ready(true)}))})`,
  )
  const queued = (count: number) =>
    `navigator.locks.query().then(q=>q.pending.filter(l=>l.name===${key}).length===${count})`
  try {
    await first.press(reject ? '拒绝' : '批准一次')
    await first.until(queued(1))
    await other.press(reject ? '批准一次' : '拒绝')
    await other.until(queued(2))
  } finally {
    await first.inspect(
      'globalThis.releaseApprovalTestLock();delete globalThis.releaseApprovalTestLock',
    )
  }
}

type Call = { method: string; params?: unknown }
async function drain(panel: HistoryTestPanel, target: ApprovalTarget) {
  const calls = (await panel.inspect(
    'harnessWorkspaceCardCalls.splice(0)',
  )) as Call[]
  for (const { method, params } of calls) {
    assert(allowed.has(method), method)
    if (method === read)
      assert.deepEqual(params, {
        threadId: target.threadId,
        turnId: target.turnId,
      })
    if (method === check) assert.deepEqual(params, target)
  }
  return calls
}
const callsFor = (calls: Call[], method: string) =>
  calls.filter((item) => item.method === method).map((item) => item.params)
function original(path: string, receipt: TurnStartResult) {
  using db = new Database(path, { readonly: true })
  const data = db
    .query<{ request_json: string }, []>(
      'SELECT request_json FROM harness_tool_approvals WHERE decision_json IS NULL',
    )
    .all()
  assert.equal(data.length, 1)
  assert(data[0])
  const { approvalId, invocationId, threadId, turnId } =
    PendingApprovalSchema.parse(JSON.parse(data[0].request_json))
  assert.equal(threadId, receipt.threadId)
  assert.equal(turnId, receipt.turnId)
  return { approvalId, invocationId, threadId, turnId }
}
async function stopped(panel: HistoryTestPanel) {
  await panel.until(
    `${row}?.querySelector('.turn-interrupt button')?.textContent==='取消本次摘要'`,
  )
  await panel.press('取消本次摘要')
  await panel.until(settled('cancelled'))
}

async function lostReply(
  panel: HistoryTestPanel,
  unsent: boolean,
  answer: ApprovalRespondParams,
  probe: ThreadApprovalProbe,
) {
  if (unsent) {
    await panel.inspect('harnessDropNextApproval()')
    await panel.press('批准一次')
  } else {
    await panel.hold(respond, () => panel.press('批准一次'))
    const committed = await probe.verify(answer)
    assert.deepEqual(
      await panel.inspect(`harnessWorkspaceCardHeldResult('${respond}')`),
      committed,
    )
    // 已进入 Host 的决定可以在原文档失效后核对，旧连接不得影响恢复后的视图。
    await probe.revoke()
    await panel.inspect('harnessWorkspaceCardDisconnect()')
    await panel.release(respond)
  }
  await panel.until(recover)
  await panel.close()
  await panel.press('打开历史')
  await panel.until(recover)
  await panel.press('核对审批回执')
  if (unsent) {
    await panel.until(`${approval}?.textContent.includes('尚未查到持久决定')`)
    await panel.press('刷新执行状态')
    await panel.until(recover)
    await stopped(panel)
  } else {
    await panel.until(
      `${approval}?.textContent.includes('已记录批准') && ${settled('completed')}`,
    )
  }
}

async function verifyCallsAndRemount(
  panels: readonly [HistoryTestPanel, HistoryTestPanel],
  receipt: TurnStartResult,
  answer: ApprovalRespondParams,
  target: ApprovalTarget,
  scenario: (typeof threadApprovalScenarios)[number],
) {
  const { submitBrowserTurn: mode, state } = scenario
  const unsent = mode === 'turn-approval-unsent'
  const lost = unsent || mode === 'turn-approval-lost'
  const stopping = state === 'cancelled'
  const outcome = stopping
    ? 'cancelled'
    : answer.decision === 'reject'
      ? 'rejected'
      : 'approved'
  const [a, b] = panels
  const active: Call[] = []
  for (const panel of panels) {
    await panel.until(settled(state))
    if (!lost) await verifyLiveDelegation(panel, outcome)
    if (!lost && !stopping)
      await verifyThreadSummary(panel, receipt, outcome === 'approved', false)
    const calls = await drain(panel, target)
    if (!lost || panel === a)
      assert.deepEqual(callsFor(calls, 'initialize'), [])
    active.push(...calls)
    assert.equal(await panel.inspect(`${row}.dataset.turnId`), receipt.turnId)
  }
  assert.deepEqual(
    callsFor(active, respond),
    stopping && !unsent ? [] : [answer],
  )
  assert.deepEqual(callsFor(active, check), lost ? [target] : [])
  assert.deepEqual(
    callsFor(active, cancel),
    stopping
      ? [
          {
            threadId: receipt.threadId,
            turnId: receipt.turnId,
            acceptedSeq: receipt.acceptedSeq,
          },
        ]
      : [],
  )
  await b.until(`${records}.then(items=>items.length===${unsent ? 1 : 0})`)
  for (const panel of panels) {
    await panel.close()
    await panel.press('打开历史')
    await panel.until(settled(state))
    if (unsent) await panel.until(recover)
    if (!lost) await verifyThreadDelegation(panel, receipt, outcome, true)
    if (!lost && !stopping)
      await verifyThreadSummary(panel, receipt, outcome === 'approved', true)
    const restored = await drain(panel, target)
    for (const method of [respond, check, cancel])
      assert.deepEqual(callsFor(restored, method), [])
    await panel.close()
  }
  if (mode === 'turn-approval-approve') await locateFinishedTurn(a, receipt)
}

export async function verifySignedThreadApproval(
  a: HistoryTestPanel,
  b: HistoryTestPanel,
  path: string,
  receipt: TurnStartResult,
  mode: ThreadApprovalScenario,
  probe: ThreadApprovalProbe,
) {
  const target = original(path, receipt)
  const reject = mode === 'turn-approval-reject'
  const unsent = mode === 'turn-approval-unsent'
  const lost = unsent || mode === 'turn-approval-lost'
  const scenario = threadApprovalScenario(mode)
  assert(scenario)
  const answer: ApprovalRespondParams = {
    ...target,
    decision: reject ? 'reject' : 'approve_once',
  }
  const panels = [a, b] as const
  for (const panel of panels) {
    await panel.until(ready)
    assert.equal(
      await panel.inspect(
        `${root}.querySelectorAll('.browser-turn-approval').length`,
      ),
      1,
    )
    assert.equal(
      await panel.inspect(
        `${root}.querySelector('.browser-approval-actions')?.closest('.thread-turn')?.dataset.turnId`,
      ),
      receipt.turnId,
    )
    if (!lost) await verifyThreadDelegation(panel, receipt, 'pending')
    if (mode === 'turn-approval-approve' && panel === b) {
      await reconnectThreadDelegation(panel)
      await panel.until(ready)
    }
    const opened = await drain(panel, target)
    for (const method of [respond, check, cancel])
      assert.deepEqual(callsFor(opened, method), [])
  }
  if (lost) {
    await lostReply(b, unsent, answer, probe)
  } else if (mode === 'turn-approval-stop') {
    await b.hold(read, () => b.press('批准一次'))
    await stopped(a)
    await b.until(settled('cancelled'))
    await b.release(read)
  } else if (mode === 'turn-approval-revoked') {
    await probe.revoke()
    for (const panel of panels) {
      await panel.press('刷新执行状态')
      await panel.until(
        `harnessWorkspaceCardCalls.some(c=>c.method==='${read}') && !${actions}`,
      )
    }
    await stopped(a)
  } else {
    await compete(reject ? b : a, reject ? a : b, reject)
  }
  if (scenario.state === 'cancelled')
    await verifyBrowserInterruptExit(path, receipt)
  else {
    const recorded = await probe.verify(answer)
    const owner = reject || lost ? b : a
    await owner.until(
      `${approval}?.textContent.includes('审批记录序号 ${recorded.decidedSeq}')`,
    )
  }
  await verifyCallsAndRemount(panels, receipt, answer, target, scenario)
  console.log(
    `Signed root approval PASS: ${mode}, original target, two signed panels, verified durable outcome, no replay`,
  )
}
