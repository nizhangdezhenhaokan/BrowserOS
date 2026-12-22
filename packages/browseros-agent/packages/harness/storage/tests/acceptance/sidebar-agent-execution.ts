import assert from 'node:assert/strict'
import type { seedAgentExecutions } from '../fixtures/agent-execution'
import {
  ACP_FIXTURE_SESSION,
  ACP_FIXTURE_STDERR,
} from '../fixtures/stdio-acp-agent'
import { mountSignedProgress } from './sidebar-progress'
import { type Inspect, verifySignedCapacity } from './sidebar-service-catalog'
import { type HistoryTestPanel, ledger, page } from './sidebar-thread-history'

const root = "document.querySelector('#harness-sidebar-progress-probe')"
const online = 'harnessWorkspaceSocketCount()===1'
const current = `${root}.querySelector('.thread-turn:has(.agent-execution)')`
const details = `${current}?.querySelector('.agent-execution')`
const body = `${details}?.querySelector('section')`
const ready = `${online} && ${body}?.textContent.includes('preset-acp-1')`
const method = 'agent/execution/read'
const reads = `harnessWorkspaceCardCalls.filter(c=>c.method==='${method}')`
const action = `${details}.querySelector('[data-disclosure-row]').click()`
const saved = "sessionStorage.getItem('browseros.harness.thread-selection.v1')"

async function expectDriver(p: HistoryTestPanel, turnId: string) {
  await p.until(
    `${ready} && ${current}.dataset.turnId===${JSON.stringify(turnId)}`,
  )
  assert.deepEqual(await p.inspect('harnessVisibleExecutionRows()'), [turnId])
  const text = String(await p.inspect(`${body}.textContent`))
  for (const value of [
    'stdio-acp',
    'acp-1',
    '中断驱动支持',
    '恢复会话不支持',
    '调整输入不支持',
    '审批桥接不支持',
    '驱动上下文不可见',
    '未获 ACP 停止授权',
  ])
    assert(text.includes(value), value)
  assert.equal(await p.inspect(`${current}.dataset.turnState`), 'completed')
  assert.deepEqual(
    await p.inspect(
      `Array.from(${current}.querySelectorAll('button')).map(e=>e.textContent).filter(t=>t.includes('停止')||t.includes('批准'))`,
    ),
    [],
  )
  for (const secret of [
    ACP_FIXTURE_SESSION,
    ACP_FIXTURE_STDERR,
    'fixture-acp-command',
    'stdio-agent',
    'HARNESS_FIXTURE_ACP_MODE',
  ]) {
    assert(!text.includes(secret))
    assert(!String(await p.inspect(saved)).includes(secret))
  }
  assert(!String(await p.inspect(saved)).includes('preset-acp-1'))
}

export function verifySignedAgentExecution(
  history: Awaited<ReturnType<typeof seedAgentExecutions>>,
) {
  return async (left: Inspect, right: Inspect, path: string) => {
    const { threadId, original, next } = history
    const before = ledger(path)
    assert(before && typeof before === 'object')
    const a = page(left),
      b = page(right)
    const panels = [a, b]
    await Promise.all(
      panels.map((p) => mountSignedProgress(p.inspect, 'thread-history')),
    )
    try {
      await Promise.all(
        panels.map(async (p) => {
          await p.open(2)
          await p.choose(0)
          await p.selected(threadId)
          await p.press('定位最近执行')
          await p.until(
            `${online} && ${current}?.dataset.turnId===${JSON.stringify(next.turnId)}`,
          )
          assert.equal(await p.inspect(`${reads}.length`), 0)
          await p.inspect(action)
          await expectDriver(p, next.turnId)
        }),
      )
      await a.hold(method, () => a.press('重新核对配置'))
      await a.press('查找更早执行')
      await a.until(
        `${current}?.dataset.turnId===${JSON.stringify(original.turnId)}`,
      )
      await a.inspect(action)
      await expectDriver(a, original.turnId)
      await a.release(method)
      await expectDriver(a, original.turnId)
      await expectDriver(b, next.turnId)
      await b.press('查看历史对话')
      await b.until(
        `!!${root}.querySelector('.history-messages article .thread-turn')`,
      )
      await expectDriver(b, next.turnId)
      await b.hold(method, () => b.press('重新核对配置'))
      const count = Number(await right(`${reads}.length`))
      await right('harnessWorkspaceCardDisconnect()')
      await b.until(`${reads}.length>${count} && ${ready}`)
      await b.release(method)
      await expectDriver(b, next.turnId)
      for (let i = 0; i < 2; i++) {
        await a.inspect(action)
        await a.until(`!${body} && ${online}`)
        await a.inspect(action)
        await expectDriver(a, original.turnId)
        await a.close()
        await a.open(2)
        await expectDriver(a, original.turnId)
      }
      for (const p of panels) {
        await verifySignedCapacity(p)
        const records = (await p.inspect('harnessWorkspaceCardCalls')) as {
          method: string
          params?: Record<string, unknown>
        }[]
        const allowed = new Set([
          'initialize',
          'initialized',
          'thread/list',
          'thread/list/watch',
          'thread/read',
          'history/read',
          'history/watch',
          'thread/turn/locate',
          'thread/turn/read',
          method,
        ])
        for (const item of records) {
          assert(allowed.has(item.method), item.method)
          if (item.method !== method) continue
          const target =
            item.params?.turnId === original.turnId ? original : next
          const throughSeq = item.params?.throughSeq
          assert(
            typeof throughSeq === 'number' && throughSeq >= target.acceptedSeq,
          )
          assert.deepEqual(item.params, {
            threadId,
            turnId: target.turnId,
            acceptedSeq: target.acceptedSeq,
            throughSeq,
          })
        }
      }
      assert.deepEqual(ledger(path), before)
      history.check()
      console.log(
        'Signed ACP history PASS: two processes exited, two original admissions, directory + history, late reply, remount, reconnect and zero dispatch',
      )
    } finally {
      for (const p of panels) {
        await p.inspect('unmountHarnessProgress()')
        await p.until('harnessWorkspaceSocketCount()===0')
      }
      history.check()
      assert.deepEqual(ledger(path), before)
    }
  }
}
