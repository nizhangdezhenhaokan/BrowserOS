import { expect, mock, test } from 'bun:test'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { matchThreadSummary } from '../src/store/thread-turn-summary'
import { createThreadTurns } from '../src/thread-history'
import { BrowserTurnSummaryPanel } from '../src/views/BrowserTurnSummaryPanel'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((renderer, el) => {
  root = renderer
  main = el
})
const summary = {
  threadId: 'thread',
  turnId: 'turn',
  acceptedSeq: 2,
  throughSeq: 14,
  itemId: 'assistant',
  itemSeq: 9,
  text: '<script>摘要</script>',
}
const item: ThreadItem = {
  threadId: 'thread',
  profileId: 'p',
  turnId: 'turn',
  itemId: summary.itemId,
  createdAt: 1,
  updatedAt: 2,
  createdSeq: 4,
  lastSeq: 9,
  payload: {
    type: 'assistant_message',
    text: summary.text,
    status: 'completed',
  },
}
const history = { items: [item], throughSeq: 11 }
test('仅按原 Thread、Turn、完成助手 Item 及其完成序号和正文定位，绝不改写旧页', async () => {
  const read = mock(async () => summary)
  async function render(throughSeq: number) {
    await act(async () =>
      root.render(
        <StrictMode>
          <BrowserTurnSummaryPanel
            readSummary={read}
            expanded
            history={{ ...history, throughSeq }}
          />
        </StrictMode>,
      ),
    )
  }
  await render(6)
  expect(main.textContent).toContain('当前窗口未载入')
  expect(main.textContent).toContain(summary.text)
  expect(main.querySelector('script')).toBeNull()
  await render(11)
  expect(main.textContent).toContain('定位摘要消息')
  expect(main.textContent).not.toContain(summary.text)
  expect(read).toHaveBeenCalledTimes(1)
  for (const patch of [
    { threadId: 'other' },
    { turnId: 'other' },
    { itemId: 'other' },
    { itemSeq: 8 },
    { text: 'other' },
  ])
    expect(matchThreadSummary({ ...summary, ...patch }, history).kind).toBe(
      'invalid',
    )
  expect(matchThreadSummary(summary, { ...history, items: [] }).kind).toBe(
    'separate',
  )
  expect(
    matchThreadSummary(summary, {
      ...history,
      items: [
        {
          ...item,
          payload: {
            type: 'assistant_message',
            text: summary.text,
            status: 'interrupted',
          },
        },
      ],
    }).kind,
  ).toBe('invalid')
})
test('无活动槽时显式定位原接纳，逐条向前，同次点击防重，换连接丢弃旧响应', async () => {
  const source = createThreadTurns(() => {})
  const thread = {
    profileId: 'p',
    threadId: 'thread',
    title: 't',
    archived: false,
    createdAt: 1,
    updatedAt: 2,
    agentDefinitionId: 'orchestrator',
    driver: 'native-loop',
    origin: { type: 'root' },
  } as const
  const rows = [
    { threadId: 'thread', turnId: 'new', acceptedSeq: 9 },
    { threadId: 'thread', turnId: 'old', acceptedSeq: 2 },
  ]
  const locate = mock(
    async ({ throughSeq }: { throughSeq: number }) =>
      rows.find((row) => row.acceptedSeq <= throughSeq) ?? null,
  )
  const readTurn = mock(async ({ turnId }: { turnId: string }) => {
    const row = rows.find((item) => item.turnId === turnId)
    if (!row) throw new Error('未知执行')
    return {
      ...row,
      status: 'completed' as const,
      createdAt: 1,
      startedAt: 2,
      completedAt: 3,
      throughSeq: 14,
    }
  })
  source.confirm(
    { thread, activeTurnId: null, throughSeq: 14 },
    { signal: new AbortController().signal, locate, readTurn },
  )
  expect(locate).not.toHaveBeenCalled()
  await Promise.all([source.locate(false), source.locate(false)])
  await Bun.sleep(0)
  expect(source.locator()?.open?.turnId).toBe('new')
  await source.locate(true)
  await Bun.sleep(0)
  expect(source.locator()?.open?.turnId).toBe('old')
  await source.locate(true)
  expect(source.getSnapshot().locating).toBe('empty')
  expect(locate.mock.calls.map(([t]) => t.throughSeq)).toEqual([14, 8, 1])
  // 新执行已接纳在 9，固定快照只允许找到旧执行。越过已核验上限的定位不出站。
  await source.locate(false, 15)
  expect(locate).toHaveBeenCalledTimes(3)
  expect(await source.locate(false, 8)).toBe('old')
  expect(locate.mock.calls.at(-1)?.[0].throughSeq).toBe(8)
  const pending = source.locate(false)
  source.reset()
  await pending
  expect(source.locator()).toBeUndefined()
  expect(readTurn).toHaveBeenCalledTimes(2)
})
