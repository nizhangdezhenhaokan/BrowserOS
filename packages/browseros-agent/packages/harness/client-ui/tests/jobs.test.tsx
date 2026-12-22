import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { JobRow } from '@browseros/harness-protocol/app/jobs'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  createJobDirectory,
  JobListPanel,
  type JobReader,
  type JobsWatch,
  jobKey,
} from '../src/background'
import { jobDuration } from '../src/views/JobListPanel'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((r, container) => {
  root = r
  main = container
})
const statuses = [
  'queued',
  'claimed',
  'running',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
] as const
const rows = statuses.map(
  (status, i): JobRow => ({
    jobId: `job${i}`,
    threadId: `thread${i}`,
    status,
    kind: 'agent',
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(1000).toISOString(),
    seq: 1,
    turnId: null,
    workflowRunId: null,
    failure: null,
    priority: 20,
    deadlineAt: null,
  }),
)
function rowAt(index: number) {
  const row = rows[index]
  assert(row)
  return row
}
const config = { submitRevision: 'a'.repeat(64), canObserve: true }
function fixture() {
  const stop = mock(() => {})
  const reader: JobReader = {
    identity: 'first',
    watching: true,
    watch(cb) {
      cb(null)
      return stop
    },
    selection: () => null,
    remember: mock(() => {}),
    async list(cursor) {
      return cursor
        ? { items: rows.slice(5), nextCursor: null, config }
        : { items: rows.slice(0, 5), nextCursor: 'page', config }
    },
    async detail(key) {
      const job = rows.find((row) => row.jobId === key.id)
      assert(job)
      return {
        job,
        canCancel: true,
        canReadEvents: true,
        execution: null,
        events: [job],
        truncated: false,
      }
    },
    submit: mock(async () => ({ message: 'ok' })),
    verify: mock(async () => ({ message: 'ok' })),
    dismiss: mock(async () => ({ message: 'ok' })),
    cancel: mock(async () => ({ message: 'ok' })),
  }
  return { reader, stop }
}
test('固定窗口换代后保留原选择，重复页、跨版本和详情失效关闭交付', async () => {
  const source = createJobDirectory()
  const { reader, stop } = fixture()
  await source.connect(reader)
  await source.more()
  expect(source.getSnapshot().items).toEqual(rows)
  const key = jobKey(rowAt(6))
  await source.select(key)
  const list = reader.list
  reader.list = async (cursor, signal) =>
    cursor
      ? { items: [rowAt(0)], nextCursor: null, config }
      : list(cursor, signal)
  await source.refresh()
  expect(source.getSnapshot()).toMatchObject({
    state: 'unavailable',
    items: [],
    detail: null,
  })
  reader.list = async (cursor, signal) =>
    cursor
      ? {
          items: [],
          nextCursor: null,
          config: { ...config, submitRevision: null },
        }
      : list(cursor, signal)
  await source.refresh()
  expect(source.getSnapshot().state).toBe('unavailable')
  reader.list = list
  await source.refresh()
  expect(source.getSnapshot().detail?.job).toEqual(rowAt(6))
  reader.detail = async () => {
    throw Error('lost')
  }
  await source.refresh()
  expect(source.getSnapshot()).toMatchObject({
    selected: key,
    detailFailed: true,
    detail: null,
  })
  await source.connect(undefined)
  expect(stop).toHaveBeenCalledTimes(1)
})
test('连续提示单飞，卸载和换主体丢弃迟到基线与回执，旧任务操作不能命中后继', async () => {
  const source = createJobDirectory()
  const { reader, stop } = fixture()
  const wait = Promise.withResolvers<void>()
  const list = reader.list
  const read = mock(async () => {
    await wait.promise
    return list(undefined, new AbortController().signal)
  })
  reader.list = read
  const pending = source.connect(reader)
  await source.refresh()
  await source.refresh()
  wait.resolve()
  await pending
  expect(read).toHaveBeenCalledTimes(2)
  await source.select(jobKey(rowAt(0)))
  await source.cancel(jobKey(rowAt(1)))
  expect(reader.cancel).not.toHaveBeenCalled()
  const slow = Promise.withResolvers<{ message: string }>()
  reader.cancel = mock(() => slow.promise)
  const a = source.cancel(jobKey(rowAt(0)))
  await source.cancel(jobKey(rowAt(0)))
  expect(reader.cancel).toHaveBeenCalledTimes(1)
  await source.connect({ ...fixture().reader, identity: 'second' })
  slow.resolve({ message: 'old' })
  await a
  expect(source.getSnapshot()).toMatchObject({
    identity: 'second',
    message: '',
    selected: null,
  })
  expect(stop).toHaveBeenCalledTimes(1)
  await source.connect(undefined)
})
test('八态独立渲染，只有非终态时长继续计时，StrictMode 重挂不提交或取消', async () => {
  const { reader, stop } = fixture()
  const watch: JobsWatch = mock(async (signal, events) => {
    events.ready(reader)
    await new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    )
  })
  await act(async () =>
    root.render(
      <StrictMode>
        <JobListPanel watch={watch} />
      </StrictMode>,
    ),
  )
  const more = Array.from(main.querySelectorAll('button')).find(
    (b) => b.textContent === '加载更多任务',
  )
  assert(more)
  await act(async () => more.click())
  expect(
    Array.from(main.querySelectorAll('.task-state')).map((e) => e.textContent),
  ).toEqual([
    '排队中',
    '已认领',
    '运行中',
    '取消中',
    '已完成',
    '失败',
    '已取消',
    '中断',
  ])
  for (const [i, row] of rows.entries())
    expect(jobDuration(row, 3700000)).toBe(i < 4 ? '1小时1分' : '1秒')
  await act(async () =>
    main.querySelector<HTMLButtonElement>('[data-job="job0"]')?.click(),
  )
  expect(main.querySelector('[data-job-detail]')?.textContent).toContain('job0')
  await act(async () => root.render(null))
  expect(stop).toHaveBeenCalledTimes(2)
  expect(reader.submit).not.toHaveBeenCalled()
  expect(reader.cancel).not.toHaveBeenCalled()
})

test('弹窗的 Esc 只关闭确认，输入法按键不收起详情，下一次目录 Esc 才取消选择', async () => {
  const { reader } = fixture()
  const watch: JobsWatch = async (_, events) => events.ready(reader)
  await act(async () => root.render(<JobListPanel watch={watch} />))
  await act(async () =>
    main.querySelector<HTMLButtonElement>('[data-job="job0"]')?.click(),
  )
  const cancel = main.querySelector<HTMLButtonElement>(
    '[aria-haspopup="dialog"]',
  )
  assert(cancel)
  await act(async () => cancel.click())
  const box = document.querySelector('[role="dialog"] input')
  assert(box)
  expect(
    box.closest('[role="dialog"]')?.hasAttribute('data-harness-risk'),
  ).toBe(true)
  const pressEscape = (el: Element, isComposing = false) =>
    act(async () => {
      el.dispatchEvent(
        Object.assign(
          new window.Event('keydown', { bubbles: true, cancelable: true }),
          { key: 'Escape', isComposing },
        ),
      )
    })
  await pressEscape(box)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(main.contains(cancel)).toBe(true)
  await pressEscape(cancel, true)
  expect(main.contains(cancel)).toBe(true)
  await pressEscape(cancel)
  expect(main.querySelector('[data-job-detail]')).toBeNull()
  expect(reader.cancel).not.toHaveBeenCalled()
})
