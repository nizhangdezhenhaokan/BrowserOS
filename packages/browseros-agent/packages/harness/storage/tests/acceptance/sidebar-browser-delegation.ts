import assert from 'node:assert/strict'
import {
  type BrowserTurnDelegationReadParams,
  BrowserTurnDelegationReadResultSchema,
} from '@browseros/harness-protocol/app/browser-turn'
import type { TurnStartResult } from '@browseros/harness-protocol/app/turn'
import { waitForValue } from '../fixtures/tool-task'

export const readDelegation = 'browser/turn/delegation/read'
export const watchDelegation = 'browser/turn/delegation/watch'
export const readBrowserRoot = 'browser/turn/approval/read'
export type BrowserRpc = string | { method: string; params: unknown }

/** 每组对应一次签名握手。根回读与详情可以交错，只允许已观察到的提示增加补读次数。 */
export async function verifyBrowserConnections(
  inspect: Inspect,
  { threadId, turnId, acceptedSeq }: TurnStartResult,
  expected: BrowserRpc[][],
  sockets = 0,
) {
  await controls(inspect).until(
    `globalThis.harnessWorkspaceSocketCount() === ${sockets}`,
  )
  const calls = await inspect('globalThis.harnessWorkspaceCardCalls')
  const hints = await inspect('globalThis.harnessDelegationHints')
  assert(Array.isArray(calls) && Array.isArray(hints))
  const groups: { method: string; params: unknown }[][] = []
  for (const frame of calls) {
    if (frame.method === 'initialize') groups.push([])
    const group = groups.at(-1)
    assert(group)
    group.push(frame)
  }
  assert.equal(groups.length, expected.length, JSON.stringify(calls))
  const target = { threadId, turnId }
  const receipt = { ...target, acceptedSeq }
  let automatic = 0
  for (const [index, frames] of groups.entries()) {
    assert.deepEqual(
      frames.slice(0, 2).map((f) => f.method),
      ['initialize', 'initialized'],
    )
    const actual = frames.slice(2)
    const group = expected[index]
    assert(group)
    const explicit = group.map((item) =>
      typeof item === 'string'
        ? {
            method: item,
            params: [readBrowserRoot, 'browser/turn/result/read'].includes(item)
              ? target
              : receipt,
          }
        : item,
    )
    if (group[0] !== watchDelegation) {
      assert.deepEqual(actual, explicit)
      continue
    }
    assert.deepEqual(actual[0], explicit[0])
    const control = actual.findIndex(
      (f) =>
        f.method === 'approval/respond' ||
        f.method === 'browser/turn/interrupt',
    )
    const status = (f: { method: string }) => f.method === readBrowserRoot
    const reads = actual.filter(status)
    for (const frame of reads) assert.deepEqual(frame.params, target)
    if (control >= 0)
      assert(
        actual.slice(0, control).filter(status).length >=
          (actual[control]?.method === 'approval/respond' ? 2 : 1),
      )
    const excess = reads.length - explicit.filter(status).length
    assert(excess >= 0, JSON.stringify(actual))
    automatic += excess
    assert.deepEqual(
      actual.filter((f) => !status(f)),
      explicit.filter((f) => !status(f)),
    )
  }
  assert(
    automatic <= hints.length,
    `原根多读了 ${automatic} 次，收到 ${hints.length} 个提示`,
  )
  return automatic
}

const card = `document.querySelector('#harness-sidebar-progress-probe .browser-turn-delegation')`
const row = `${card}?.querySelector('[data-disclosure-row]')`
const body = `${card}?.querySelector('section')`
const cases = {
  pending: ['尚无决定', '准备中', '暂无记录', '暂无记录'],
  approved: ['已批准一次', '成功', '已完成', '成功'],
  rejected: ['已拒绝', '失败', '暂无记录', '暂无记录'],
  failed: ['已批准一次', '成功', '已完成', '失败'],
  cancelled: ['已取消', '已取消', '暂无记录', '暂无记录'],
}
type Outcome = keyof typeof cases
type Inspect = (script: string) => Promise<unknown>
const live = `${body}?.textContent.includes('正在自动更新')`
const closed = `${row}?.getAttribute('aria-expanded')==='false' && !${body}`
const released = 'globalThis.harnessWorkspaceSocketCount() === 0'
const readCount = `globalThis.harnessWorkspaceCardCalls.filter(c=>c.method==='${readDelegation}').length`

function controls(inspect: Inspect) {
  const until = (expr: string) =>
    waitForValue(async () => (await inspect(expr)) === true || undefined)
  const toggle = (key: string) =>
    inspect(
      `${row}.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`,
    )
  const facts = async (outcome: Outcome) => {
    await until(
      `${body}?.getAttribute('aria-busy')==='false' && ${body}.querySelectorAll('dd').length===4`,
    )
    assert.deepEqual(
      await inspect(
        `Array.from(${body}.querySelectorAll('dd'),e=>e.textContent)`,
      ),
      cases[outcome],
    )
    assert.equal(await inspect(`${body}.querySelectorAll('button').length`), 1)
    assert.equal(
      await inspect(`${body}.textContent.includes('根任务已记录子任务结果。')`),
      outcome === 'approved' || outcome === 'failed',
    )
  }
  return { until, toggle, facts }
}

function checkResponse(
  raw: unknown,
  params: BrowserTurnDelegationReadParams,
  outcome: Outcome,
) {
  const result = BrowserTurnDelegationReadResultSchema.parse(raw)
  const { throughSeq, delegation, ...ids } = result
  assert.deepEqual(ids, params)
  assert(throughSeq > params.acceptedSeq)
  switch (outcome) {
    case 'approved':
    case 'failed':
      assert(delegation?.child)
      assert.deepEqual(delegation, {
        approval: 'approve_once',
        status: 'succeeded',
        child: {
          status: 'completed',
          throughSeq: delegation.child.throughSeq,
          settled: true,
          axStatus: outcome === 'approved' ? 'succeeded' : 'failed',
        },
      })
      break
    case 'pending':
      assert.deepEqual(delegation, {
        approval: 'pending',
        status: 'prepared',
        child: null,
      })
      break
    case 'rejected':
      assert.deepEqual(delegation, {
        approval: 'reject',
        status: 'failed',
        child: null,
      })
      break
    case 'cancelled':
      assert.deepEqual(delegation, {
        approval: 'cancelled',
        status: 'cancelled',
        child: null,
      })
      break
  }
  return result
}

/** 同一原任务先卸载再断线，旧连接的在途响应不能覆盖重新取票后的基线。 */
export async function verifyDelegationRecovery(
  inspect: Inspect,
  params: BrowserTurnDelegationReadParams,
) {
  const { until, toggle, facts } = controls(inspect)
  const hold = async () => {
    await until(closed)
    await inspect(
      `globalThis.harnessWorkspaceCardHoldNextResponse('${readDelegation}')`,
    )
    await toggle('Enter')
    await until(
      `globalThis.harnessWorkspaceCardHasHeldResponse('${readDelegation}')`,
    )
    return checkResponse(
      await inspect(
        `globalThis.harnessWorkspaceCardHeldResult('${readDelegation}')`,
      ),
      params,
      'pending',
    )
  }
  const release = async () =>
    assert.equal(
      await inspect(
        `globalThis.harnessWorkspaceCardReleaseResponse('${readDelegation}')`,
      ),
      true,
    )
  const initial = await hold()
  await inspect('globalThis.showHarnessContributions(false)')
  await until(`!${card} && globalThis.harnessWorkspaceSocketCount() === 1`)
  await release()
  await inspect('globalThis.showHarnessContributions(true)')
  assert.deepEqual(await hold(), initial)
  await inspect('globalThis.harnessWorkspaceCardDisconnect()')
  await until(`${live} && globalThis.harnessWorkspaceSocketCount() === 1`)
  await release()
  await facts('pending')
  await inspect(
    `${body}.querySelector('button[aria-label="刷新网页委派详情"]').click()`,
  )
  await until(`${readCount} === 4 && ${live}`)
  await facts('pending')
  await toggle(' ')
  await until(`${closed} && globalThis.harnessWorkspaceSocketCount() === 1`)
  assert.deepEqual(await inspect('globalThis.harnessDelegationHints'), [])
  console.log(
    'Signed Browser watch PASS (remount, reconnect, in-place refresh and shared root)',
  )
}

/** 只点一次展开，之后只由 Host 的变化提示驱动正式页面补读。 */
export async function openLiveDelegation(inspect: Inspect) {
  const { until, toggle, facts } = controls(inspect)
  await until(closed)
  await toggle('Enter')
  await until(`${live} && globalThis.harnessWorkspaceSocketCount() === 1`)
  await facts('pending')
  const before = Number(await inspect(readCount))
  return async (outcome: Exclude<Outcome, 'pending'>) => {
    await until(
      `${released} && globalThis.harnessDelegationHints.at(-1)==='ended' && !${live}`,
    )
    await facts(outcome)
    assert.equal(
      await inspect(`${body}.textContent.includes('点击上方')`),
      false,
    )
    assert.equal(
      await inspect(
        '!!document.querySelector(\'#harness-sidebar-progress-probe [aria-label="刷新网页摘要进度"]\')',
      ),
      false,
    )
    const hints = await inspect('globalThis.harnessDelegationHints')
    assert(Array.isArray(hints))
    assert.deepEqual(hints, [
      ...Array(hints.length - 1).fill('watching'),
      'ended',
    ])
    const reads = Number(await inspect(readCount)) - before
    assert(reads >= 1 && reads <= hints.length)
    await toggle(' ')
    await until(closed)
    console.log(
      `Signed Browser watch PASS (${outcome}), ${hints.length} hints, ${reads} automatic reads`,
    )
    return reads
  }
}

/** 真实扩展和 Host 之间只暂扣回复。验证原请求、受控展开、重挂与局部断线。 */
export async function verifyBrowserDelegation(
  inspect: Inspect,
  { threadId, turnId, acceptedSeq }: TurnStartResult,
  outcome: Outcome,
  verifyRead: (params: BrowserTurnDelegationReadParams) => Promise<void>,
  remount = false,
) {
  const { until, toggle, facts } = controls(inspect)
  const params = { threadId, turnId, acceptedSeq }
  const release = async () => {
    assert.equal(
      await inspect(
        `globalThis.harnessWorkspaceCardReleaseResponse('${readDelegation}')`,
      ),
      true,
    )
  }
  async function hold(action: 'open' | 'refresh' | 'retry') {
    await inspect(
      `globalThis.harnessWorkspaceCardHoldNextResponse('${readDelegation}')`,
    )
    if (action === 'open') await toggle('Enter')
    else {
      const label =
        action === 'refresh' ? '刷新网页委派详情' : '重试查询网页委派详情'
      await inspect(
        `(()=>{const b=${body}.querySelector('button[aria-label="${label}"]');b.click();b.click()})()`,
      )
    }
    await until(
      `globalThis.harnessWorkspaceCardHasHeldResponse('${readDelegation}')`,
    )
    assert.equal(
      await inspect(
        `${body}?.getAttribute('aria-busy')==='true' && ${body}.querySelector('button').disabled`,
      ),
      true,
    )
    return checkResponse(
      await inspect(
        `globalThis.harnessWorkspaceCardHeldResult('${readDelegation}')`,
      ),
      params,
      outcome,
    )
  }
  async function displayed() {
    await release()
    await facts(outcome)
    await verifyRead(params)
  }
  await until(closed)
  assert.equal(await inspect(`${row}?.getAttribute('role')`), 'button')
  assert.equal(await inspect(`${row}.tabIndex`), 0)
  assert.equal(await inspect(`getComputedStyle(${row}).height`), '24px')
  const original = await hold('open')
  if (remount) {
    await inspect('globalThis.showHarnessContributions(false)')
    await until(`!${card}`)
    await verifyRead(params)
    await release()
    await inspect('globalThis.showHarnessContributions(true)')
    await until(closed)
    assert.deepEqual(await hold('open'), original)
    await inspect('globalThis.harnessWorkspaceCardDisconnect()')
    await until(`${body}?.textContent.includes('暂时无法核对')`)
    await verifyRead(params)
    await release()
    assert.deepEqual(await hold('retry'), original)
  }
  await displayed()
  assert.deepEqual(await hold('refresh'), original)
  await displayed()
  await toggle(' ')
  await until(closed)
  console.log(
    `Signed Browser delegation PASS (${outcome}), original parent, explicit refresh${remount ? ', remount and retry' : ''}`,
  )
}
