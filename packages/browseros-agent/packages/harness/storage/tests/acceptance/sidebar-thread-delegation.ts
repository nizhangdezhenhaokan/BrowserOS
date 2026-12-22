import assert from 'node:assert/strict'
import type { TurnStartResult } from '@browseros/harness-protocol/app/turn'
import type { HistoryTestPanel } from './sidebar-thread-history'

const row =
  "document.querySelector('#harness-sidebar-progress-probe .thread-turn')"
const detail = `${row}?.querySelector('.browser-turn-delegation')`
const body = `${detail}?.querySelector('section')`
const ready = `harnessWorkspaceSocketCount()===1 && ${body}?.getAttribute('aria-busy')==='false'`

/** 在真实目录和固定历史中各自展开。只读核验审批、子执行与 AX，另由调用方核对写入次数。 */
export async function verifyThreadDelegation(
  panel: HistoryTestPanel,
  target: TurnStartResult,
  outcome: 'pending' | 'approved' | 'rejected' | 'cancelled',
  restored = false,
) {
  if (!restored) {
    await panel.until(`!!${detail}`)
    await panel.inspect(
      `${detail}.querySelector('[data-disclosure-row]').click()`,
    )
  }
  await panel.until(`${ready} && !!${body}.querySelector('dl')`)
  const execution = `${row}?.querySelector('.agent-execution')`
  await panel.until(`!!${execution}`)
  const expand = `${execution}.querySelector('[data-disclosure-row]').click()`
  await panel.inspect(expand)
  await panel.until(
    `harnessWorkspaceSocketCount()===1&&${execution}?.querySelector('section')?.textContent.includes('orchestrator')`,
  )
  const evidence = (await panel.inspect(
    "harnessWorkspaceCardCalls.filter(c=>c.method==='agent/execution/read').at(-1).params",
  )) as Record<string, unknown>
  assert(
    typeof evidence.throughSeq === 'number' &&
      evidence.throughSeq >= target.acceptedSeq,
  )
  assert.deepEqual(evidence, {
    threadId: target.threadId,
    turnId: target.turnId,
    acceptedSeq: target.acceptedSeq,
    throughSeq: evidence.throughSeq,
  })
  await panel.inspect(expand)
  const facts = () =>
    panel.inspect(
      `Array.from(${body}.querySelectorAll('dd'), node=>node.textContent.trim())`,
    )
  const expected = {
    pending: ['尚无决定', '准备中', '暂无记录', '暂无记录'],
    approved: ['已批准一次', '成功', '已完成', '成功'],
    rejected: ['已拒绝', '失败', '暂无记录', '暂无记录'],
    cancelled: ['已取消', '已取消', '暂无记录', '暂无记录'],
  }[outcome]
  assert.deepEqual(await facts(), expected)
  assert.equal(await panel.inspect(`${row}.dataset.turnId`), target.turnId)
  if (outcome === 'approved')
    assert.equal(
      await panel.inspect(
        `${body}.textContent.includes('根任务已记录子任务结果')`,
      ),
      true,
    )
  const method = 'browser/turn/delegation/read'
  const count = `harnessWorkspaceCardCalls.filter(call=>call.method==='${method}').length`
  const before = Number(await panel.inspect(count))
  await panel.inspect(`${body}.querySelector('button').click()`)
  await panel.until(`${ready} && ${count}>${before}`)
  if (outcome === 'pending') await rebind(panel, target)
  const { threadId, turnId, acceptedSeq } = target
  assert.deepEqual(
    await panel.inspect(
      `harnessWorkspaceCardCalls.filter(call=>call.method==='${method}').at(-1).params`,
    ),
    { threadId, turnId, acceptedSeq },
  )
  assert.deepEqual(await facts(), expected)
}

const live = `${ready} && ${body}.textContent.includes('正在自动更新')`
async function rebind(
  panel: HistoryTestPanel,
  { threadId, turnId, acceptedSeq }: TurnStartResult,
) {
  const click = `${detail}.querySelector('[data-disclosure-row]').click()`
  const watch = 'browser/turn/delegation/watch'
  const release = 'browser/turn/delegation/unwatch'
  const starts = `harnessWorkspaceCardCalls.filter(c=>c.method==='${watch}')`
  const stops = `harnessWorkspaceCardCalls.filter(c=>c.method==='${release}')`
  await panel.until(live)
  // 暂扣第一次退订回执。新展开不能在旧名额归还前申请观察。
  const before = Number(await panel.inspect(`${starts}.length`))
  await panel.hold(release, () => panel.inspect(click))
  await panel.inspect(click)
  assert.equal(await panel.inspect(`${starts}.length`), before)
  await panel.release(release)
  await panel.until(`${live} && ${starts}.length===${before + 1}`)
  await panel.inspect(click)
  await panel.until(`!${body} && ${stops}.length===2`)
  await panel.inspect(click)
  await panel.until(`${live} && ${starts}.length===${before + 2}`)
  const sent = (await panel.inspect(`${starts}.map(c=>c.params)`)) as unknown[]
  for (const request of sent)
    assert.deepEqual(request, {
      threadId,
      turnId,
      acceptedSeq,
      releasable: true,
    })
  const ended = (await panel.inspect(`${stops}.map(c=>c.params)`)) as {
    watchId: string
  }[]
  assert.notEqual(ended[0]?.watchId, ended[1]?.watchId)
  for (const params of ended)
    assert.deepEqual(params, {
      threadId,
      turnId,
      acceptedSeq,
      watchId: params.watchId,
    })
}
export async function verifyLiveDelegation(
  panel: HistoryTestPanel,
  outcome: 'approved' | 'rejected' | 'cancelled',
) {
  const status = {
    approved: '根任务已记录子任务结果',
    rejected: '已拒绝',
    cancelled: '已取消',
  }[outcome]
  await panel.until(
    `${ready} && ${body}.textContent.includes('${status}') && !${body}.textContent.includes('正在自动更新') && harnessDelegationHints.includes('ended')`,
  )
  if (outcome === 'approved')
    assert.deepEqual(
      await panel.inspect(
        `Array.from(${body}.querySelectorAll('dd'),node=>node.textContent.trim())`,
      ),
      ['已批准一次', '成功', '已完成', '成功'],
    )
}

/** 暂扣旧代只读响应，断开后只按本页意图恢复原目标。 */
export async function reconnectThreadDelegation(panel: HistoryTestPanel) {
  const method = 'browser/turn/delegation/read'
  const starts = `harnessWorkspaceCardCalls.filter(c=>c.method==='browser/turn/delegation/watch').length`
  const before = Number(await panel.inspect(starts))
  await panel.hold(method, () =>
    panel.inspect(`${body}.querySelector('button').click()`),
  )
  await panel.inspect('harnessWorkspaceCardDisconnect()')
  await panel.release(method)
  await panel.until(
    `${live} && ${starts}===${before + 1} && ${body}.textContent.includes('尚无决定')`,
  )
}
