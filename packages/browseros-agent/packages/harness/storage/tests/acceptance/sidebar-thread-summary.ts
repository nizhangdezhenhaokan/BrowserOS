import assert from 'node:assert/strict'
import type { TurnStartResult } from '@browseros/harness-protocol/app/turn'
import { browserPresetRootSummary } from '../fixtures/deepseek-sse'
import type { HistoryTestPanel } from './sidebar-thread-history'

const root = "document.querySelector('#harness-sidebar-progress-probe')"
const section = `${root}.querySelector('.thread-turn .browser-turn-summary')`
const visible = `harnessWorkspaceSocketCount()===1 && ${section} && !${section}.hidden && ${section}.getAttribute('aria-busy')==='false'`
const original = JSON.stringify(browserPresetRootSummary)
const method = 'browser/turn/result/read'
export async function verifyThreadSummary(
  panel: HistoryTestPanel,
  { threadId, turnId }: TurnStartResult,
  approved: boolean,
  restored: boolean,
) {
  if (!restored) {
    await panel.until(`!!${section}`)
    await panel.press('查看摘要')
  }
  await panel.until(visible)
  assert.equal(
    await panel.inspect(
      "JSON.parse(sessionStorage.getItem('browseros.harness.thread-selection.v1')).turns?.open?.summaryOpen",
    ),
    true,
  )
  const responses = (await panel.inspect(
    `harnessWorkspaceCardCalls.filter(x=>x.method==='${method}').map(x=>x.params)`,
  )) as unknown[]
  assert(responses.length > 0)
  for (const params of responses) assert.deepEqual(params, { threadId, turnId })
  if (approved) {
    await panel.until(`${root}.textContent.split(${original}).length===2`)
    const inWindow = await panel.inspect(
      `Array.from(${root}.querySelectorAll('article[data-item-kind="assistant_message"]')).some(row=>row.firstElementChild?.textContent.includes(${original}))`,
    )
    if (inWindow) {
      await panel.until(`${section}.textContent.includes('定位摘要消息')`)
      await panel.press('定位摘要消息')
      assert.equal(
        await panel.inspect(`document.activeElement?.dataset.itemKind`),
        'assistant_message',
      )
    } else
      assert.equal(
        await panel.inspect(`${section}.textContent.includes(${original})`),
        true,
      )
  } else {
    assert.equal(
      await panel.inspect(
        `${section}.textContent.includes('本次任务暂无网页摘要')`,
      ),
      true,
    )
    if (!restored) await panel.press('重新核对摘要')
  }
  assert.equal(
    await panel.inspect(
      `sessionStorage.getItem('browseros.harness.thread-selection.v1').includes(${original})`,
    ),
    false,
  )
}
export async function locateFinishedTurn(
  panel: HistoryTestPanel,
  receipt: TurnStartResult,
) {
  await panel.inspect(
    "sessionStorage.removeItem('browseros.harness.thread-selection.v1')",
  )
  await panel.open(2)
  await panel.choose(0)
  await panel.selected(receipt.threadId)
  await panel.press('定位最近执行')
  await panel.until(
    `${root}.querySelector('.thread-turn')?.dataset.turnId===${JSON.stringify(receipt.turnId)} && !!${section}`,
  )
  await verifyThreadSummary(panel, receipt, true, false)
  await panel.press('查找更早执行')
  await panel.until(`${root}.textContent.includes('此范围暂无可见执行')`)
  await panel.close()
}
