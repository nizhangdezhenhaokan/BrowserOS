import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  type BrowserTurnObservation,
  BrowserTurnProgress,
  createBrowserTurnProgress,
  type ReadBrowserTurn,
  type WatchTaskDetail,
} from '../src/browser-progress'
import type { BrowserDelegation } from '../src/store/browser-turn-progress'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
setupReactRoot((next, main) => {
  root = next
  container = main
})

const approved = {
  approval: 'approve_once',
  status: 'succeeded',
  child: {
    status: 'completed',
    throughSeq: 33,
    settled: true,
    axStatus: 'failed',
  },
} as const
const pending = {
  approval: 'pending',
  status: 'prepared',
  child: null,
} as const

function setup() {
  const read = mock(
    async (_signal: AbortSignal, _min: number): Promise<BrowserDelegation> =>
      approved,
  )
  const summary = mock(async () => '原根任务摘要')
  const status = mock<ReadBrowserTurn>(async () => ({
    status: 'completed',
    throughSeq: 18,
    approvalExpiresAt: null,
    readSummary: summary,
    readDelegation: read,
  }))
  const unwatch = mock(() => {})
  const progress = createBrowserTurnProgress((offer) => {
    offer(status)
    return unwatch
  })
  const render = () =>
    act(async () => {
      root.render(
        <StrictMode>
          <BrowserTurnProgress progress={progress} />
        </StrictMode>,
      )
    })
  return { read, summary, status, unwatch, progress, render }
}
function find(selector: string) {
  const element = container.querySelector<HTMLElement>(selector)
  if (!element) throw new Error(`缺少 ${selector}`)
  return element
}
const row = () => find('[data-disclosure-row]')
const details = () => find('section[aria-label="网页摘要委派详情"]')
async function click(element: HTMLElement) {
  await act(async () => {
    element.click()
  })
}
async function keyDown(key: string) {
  const event = Object.assign(
    new window.Event('keydown', { bubbles: true, cancelable: true }),
    { key },
  )
  await act(async () => {
    row().dispatchEvent(event)
  })
  return event.defaultPrevented
}

test('根任务结束后点击或键盘才查委派，子完成与 AX 失败分开，正文和刷新互不影响', async () => {
  const { read, summary, status, render } = setup()
  await render()
  expect(status).not.toHaveBeenCalled()
  await click(find('button'))
  expect(row().getAttribute('role')).toBe('button')
  expect(row().getAttribute('tabindex')).toBe('0')
  expect(row().getAttribute('aria-expanded')).toBe('false')
  await keyDown('Escape')
  expect(read).not.toHaveBeenCalled()
  expect(await keyDown('Enter')).toBe(true)
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0]?.[1]).toBe(18)
  expect(summary).not.toHaveBeenCalled()
  expect(row().getAttribute('aria-expanded')).toBe('true')
  expect(details().textContent).toContain(
    '原审批已批准一次委派调用成功Browser 子任务已完成原生 AX 快照失败',
  )
  expect(details().textContent).toContain('根任务已记录子任务结果')
  expect(details().textContent).not.toContain('点击上方')
  expect(details().querySelectorAll('[data-state="error"]')).toHaveLength(1)
  expect(find('[role="status"]').textContent).toContain('任务已结束')
  await click(find('.browser-turn-progress > button[aria-expanded]'))
  expect(find('.browser-turn-summary').textContent).toBe('原根任务摘要')
  const refresh = find('[aria-label="刷新网页委派详情"]')
  await act(async () => {
    refresh.click()
    refresh.click()
  })
  expect(read).toHaveBeenCalledTimes(2)
  expect(summary).toHaveBeenCalledTimes(1)
  expect(status).toHaveBeenCalledTimes(1)
  expect(await keyDown(' ')).toBe(true)
  expect(row().getAttribute('aria-expanded')).toBe('false')
  expect(container.textContent).not.toContain('原生 AX')
  expect(container.textContent).toContain('原根任务摘要')
})

test('展开中收起、重开和卸载只撤销本次查询，迟到结果不能覆盖新视图', async () => {
  const { read, render, status } = setup()
  const first = Promise.withResolvers<BrowserDelegation>()
  const last = Promise.withResolvers<BrowserDelegation>()
  read
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(null)
    .mockReturnValueOnce(last.promise)
  await render()
  await click(find('button'))
  await click(row())
  expect(details().getAttribute('aria-busy')).toBe('true')
  expect(find('[aria-label="刷新网页委派详情"]').hasAttribute('disabled')).toBe(
    true,
  )
  await click(row())
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  await click(row())
  await act(async () => first.resolve(approved))
  expect(details().textContent).toContain('暂未查到')
  expect(details().textContent).not.toContain('原生 AX')
  await click(find('[aria-label="刷新网页委派详情"]'))
  await act(async () => root.render(null))
  expect(read.mock.calls[2]?.[0].aborted).toBe(true)
  await render()
  await act(async () => last.resolve(approved))
  expect(container.textContent).toBe('查看上次网页摘要')
  expect(status).toHaveBeenCalledTimes(1)
  await click(find('button'))
  expect(row().getAttribute('aria-expanded')).toBe('false')
  expect(read).toHaveBeenCalledTimes(3)
  await click(row())
  expect(read).toHaveBeenCalledTimes(4)
  expect(details().textContent).toContain('原生 AX 快照失败')
})

test('失败局部降级，重试只读。审批提示消失和取消都不能代替子执行结算', async () => {
  const { read, render, status, progress } = setup()
  let clear!: () => void
  let cancel!: () => void
  status.mockResolvedValueOnce({
    status: 'running',
    throughSeq: 12,
    approvalExpiresAt: Date.now() + 60_000,
    readDelegation: read,
    onPending(_signal, clearHint) {
      clear = clearHint
    },
    onActive(_signal, settle) {
      cancel = () => settle({ status: 'cancelling', throughSeq: 14 })
    },
  })
  read
    .mockRejectedValueOnce(new Error('<img>Private'))
    .mockResolvedValueOnce(pending)
  await render()
  await click(find('button'))
  await click(row())
  expect(details().textContent).toContain('暂时无法核对')
  expect(container.textContent).not.toContain('Private')
  expect(find('[role="status"]').textContent).toContain('等待审批')
  await click(find('[aria-label="重试查询网页委派详情"]'))
  expect(details().textContent).toContain('尚无决定')
  expect(details().querySelectorAll('button')).toHaveLength(1)
  await act(async () => clear())
  expect(details().textContent).toContain('尚无决定')
  const late = Promise.withResolvers<BrowserDelegation>()
  read.mockReturnValueOnce(late.promise)
  await click(find('[aria-label="刷新网页委派详情"]'))
  await act(async () => cancel())
  expect(read.mock.calls[2]?.[0].aborted).toBe(true)
  await act(async () => late.resolve(approved))
  expect(progress.getSnapshot()).toMatchObject({
    state: 'status',
    status: 'cancelling',
  })
  expect(row().getAttribute('aria-expanded')).toBe('false')
  read.mockResolvedValueOnce({
    ...approved,
    status: 'dispatched',
    child: {
      status: 'cancelling',
      throughSeq: 5,
      axStatus: 'indeterminate',
      settled: false,
    },
  })
  await click(row())
  expect(read.mock.calls[3]?.[1]).toBe(14)
  expect(details().textContent).toContain('正在取消原生 AX 快照结果待核对')
  expect(details().textContent).toContain('尚未记录')
  expect(status).toHaveBeenCalledTimes(1)
})

test('只在展开后订阅。审批和收尾更新不换绑，Slot 卸载释放，重挂重新展开复查原接纳', async () => {
  const { read, render, status, progress } = setup()
  type Watch = NonNullable<
    Awaited<ReturnType<ReadBrowserTurn>>['watchDelegation']
  >
  const refresh = mock(() => {})
  const watch = mock<ReturnType<Watch>>(() => ({ refresh }))
  const bind = mock<Watch>(() => watch)
  let clear!: () => void
  let cancel!: () => void
  status.mockResolvedValueOnce({
    status: 'running',
    throughSeq: 12,
    approvalExpiresAt: Date.now() + 60000,
    readDelegation: read,
    watchDelegation: bind,
    onPending(_signal, clearHint) {
      clear = clearHint
    },
    onActive(_signal, settle) {
      cancel = () => settle({ status: 'cancelling', throughSeq: 18 })
    },
  })
  const shell = progress.subscribe(() => {})
  await render()
  await click(find('button'))
  expect(watch).not.toHaveBeenCalled()
  await click(row())
  expect(watch).toHaveBeenCalledTimes(1)
  const first = watch.mock.calls[0]
  assert(first)
  const [signal, update] = first
  expect(bind.mock.calls[0]?.[0]()).toBe(12)
  await act(async () =>
    update({ state: 'ready', detail: pending, mode: 'watching' }),
  )
  expect(details().textContent).toContain('正在自动更新')
  await act(async () => clear())
  expect(signal.aborted).toBe(false)
  await act(async () => {
    const button = find('[aria-label="刷新网页委派详情"]')
    button.click()
    button.click()
  })
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(read).not.toHaveBeenCalled()
  await act(async () => update({ state: 'reconnecting' }))
  expect(details().textContent).toContain('连接已断开')
  expect(details().getAttribute('aria-busy')).toBe('true')
  await act(async () => cancel())
  expect(bind.mock.calls[0]?.[0]()).toBe(18)
  expect(watch).toHaveBeenCalledTimes(1)
  expect(row().getAttribute('aria-expanded')).toBe('true')
  await act(async () => root.render(null))
  expect(signal.aborted).toBe(true)
  await render()
  expect(row().getAttribute('aria-expanded')).toBe('false')
  await click(row())
  expect(watch).toHaveBeenCalledTimes(2)
  const second = watch.mock.calls[1]
  assert(second)
  const [restored, push] = second
  await act(async () => {
    push({ state: 'ready', detail: approved, mode: 'ended' })
    update({ state: 'ready', detail: pending, mode: 'watching' })
  })
  expect(restored.aborted).toBe(true)
  expect(details().textContent).toContain('原生 AX 快照失败')
  expect(details().textContent).not.toContain('尚无决定')
  expect(details().textContent).toContain('点击上方「刷新」核对网页摘要进度')
  expect(progress.getSnapshot()).toMatchObject({ status: 'cancelling' })
  expect(status).toHaveBeenCalledTimes(1)
  // 已收到委派结束提示，原根仍不能在取消回执的同一水位变为完成。
  await click(find('[aria-label="刷新网页摘要进度"]'))
  expect(status).toHaveBeenCalledTimes(2)
  expect(progress.getSnapshot()).toMatchObject({ state: 'unavailable' })
  status.mockResolvedValueOnce({
    status: 'completed',
    throughSeq: 19,
    approvalExpiresAt: null,
    readDelegation: read,
  })
  await click(find('[aria-label="重试查询网页摘要进度"]'))
  expect(status).toHaveBeenCalledTimes(3)
  expect(progress.getSnapshot()).toMatchObject({ status: 'completed' })
  expect(row().getAttribute('aria-expanded')).toBe('false')
  shell()
})

test('旧 Host 保留手动刷新，失败仅影响详情，收起进度撤回观察', async () => {
  const { read, render, status } = setup()
  type Watch = NonNullable<
    Awaited<ReturnType<ReadBrowserTurn>>['watchDelegation']
  >
  const watch = mock<ReturnType<Watch>>(() => ({ refresh() {} }))
  status.mockResolvedValueOnce({
    status: 'running',
    throughSeq: 12,
    approvalExpiresAt: null,
    readDelegation: read,
    watchDelegation: () => watch,
  })
  await render()
  await click(find('button'))
  await click(row())
  await act(async () => watch.mock.calls[0]?.[1]({ state: 'unavailable' }))
  expect(details().textContent).toContain('暂时无法核对')
  expect(watch.mock.calls[0]?.[0].aborted).toBe(true)
  await click(find('[aria-label="重试查询网页委派详情"]'))
  await act(async () =>
    watch.mock.calls[1]?.[1]({
      state: 'ready',
      mode: 'manual',
      detail: pending,
    }),
  )
  expect(details().textContent).toContain('当前仅支持手动刷新')
  await click(find('[aria-label="刷新网页委派详情"]'))
  expect(read).toHaveBeenCalledTimes(1)
  expect(details().textContent).toContain('当前仅支持手动刷新')
  expect(watch).toHaveBeenCalledTimes(2)
  await click(row())
  await click(row())
  expect(watch).toHaveBeenCalledTimes(3)
  await click(find('[aria-label="收起网页摘要进度"]'))
  expect(watch.mock.calls[2]?.[0].aborted).toBe(true)
  expect(container.textContent).toBe('查看上次网页摘要')
})

test('根订阅更新待批、断线与实际终态时保持详情展开。终态解除控制，正文仍须显式读取', async () => {
  const refresh = mock(() => {})
  const observe = mock<BrowserTurnObservation['watch']>(() => ({ refresh }))
  const detail = mock<WatchTaskDetail<BrowserDelegation>>(() => ({
    refresh() {},
  }))
  const readSummary = mock(
    async (_signal: AbortSignal, _minimum: number) => '原根任务正文',
  )
  const data = {
    status: 'running',
    throughSeq: 7,
    approvalExpiresAt: null,
    readSummary,
    readDelegation: async () => pending,
    watchDelegation: () => detail,
  } as const
  const progress = createBrowserTurnProgress((offer) => {
    offer({ watch: observe })
    return () => {}
  })
  await act(async () => {
    root.render(
      <StrictMode>
        <BrowserTurnProgress progress={progress} />
      </StrictMode>,
    )
  })
  await click(find('button'))
  const call = observe.mock.calls[0]
  assert(call)
  const [lifetime, update] = call
  const progressRow = () => find('.browser-turn-progress')
  await act(async () =>
    update({ state: 'ready', mode: 'watching', detail: data }),
  )
  expect(progressRow().dataset.mode).toBe('watching')
  expect(detail).not.toHaveBeenCalled()
  await click(row())
  const expanded = detail.mock.calls[0]
  assert(expanded)
  const [view, push] = expanded
  const shown = mock((_signal: AbortSignal) => {})
  const stop = mock((_signal: AbortSignal) => {})
  await act(async () => {
    update({
      state: 'ready',
      mode: 'watching',
      detail: {
        ...data,
        throughSeq: 8,
        approvalExpiresAt: Date.now() + 60000,
        onPending: shown,
        onActive: stop,
      },
    })
    push({ state: 'ready', mode: 'watching', detail: pending })
  })
  expect(progressRow().textContent).toContain('网页摘要 · 等待审批')
  expect(shown.mock.calls[0]?.[0].aborted).toBe(false)
  expect(stop.mock.calls[0]?.[0].aborted).toBe(false)
  await click(find('[aria-label="刷新网页摘要进度"]'))
  expect(refresh).toHaveBeenCalledTimes(1)
  await act(async () => {
    update({ state: 'reconnecting' })
    push({ state: 'reconnecting' })
  })
  expect(progressRow().textContent).toContain('网页摘要 · 正在重连')
  expect(shown.mock.calls[0]?.[0].aborted).toBe(true)
  expect(stop.mock.calls[0]?.[0].aborted).toBe(true)
  expect(container.querySelector('[aria-label="刷新网页摘要进度"]')).toBeNull()
  expect(details().textContent).toContain('正在重新核对')
  expect(view.aborted).toBe(false)
  await act(async () => {
    update({
      state: 'ready',
      mode: 'watching',
      detail: { ...data, throughSeq: 12 },
    })
    push({ state: 'ready', mode: 'ended', detail: approved })
  })
  expect(view.aborted).toBe(true)
  expect(lifetime.aborted).toBe(false)
  expect(progressRow().textContent).toContain('网页摘要 · 运行中')
  expect(progressRow().textContent).not.toContain('查看摘要')
  expect(details().textContent).not.toContain('点击上方')
  await act(async () =>
    update({
      state: 'ready',
      mode: 'ended',
      detail: { ...data, status: 'completed', throughSeq: 20 },
    }),
  )
  expect(lifetime.aborted).toBe(true)
  expect(progressRow().textContent).toContain('任务已结束')
  expect(details().textContent).toContain('原生 AX 快照失败')
  expect(row().getAttribute('aria-expanded')).toBe('true')
  expect(observe).toHaveBeenCalledTimes(1)
  expect(detail).toHaveBeenCalledTimes(1)
  expect(readSummary).not.toHaveBeenCalled()
  await click(find('.browser-turn-progress > button'))
  expect(readSummary.mock.calls[0]?.[1]).toBe(20)
  expect(progressRow().textContent).toContain('原根任务正文')
  expect(row().getAttribute('aria-expanded')).toBe('true')
})
