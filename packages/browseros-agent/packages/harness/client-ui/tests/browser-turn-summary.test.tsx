import { expect, mock, test } from 'bun:test'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { BrowserTurnSummaryPanel } from '../src/views/BrowserTurnSummaryPanel'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
setupReactRoot((next, main) => {
  root = next
  container = main
})

const render = (read: (signal: AbortSignal) => Promise<string | null>) =>
  act(async () => {
    root.render(
      <StrictMode>
        <BrowserTurnSummaryPanel readSummary={read} />
      </StrictMode>,
    )
  })

function panel() {
  const node = container.querySelector('section[aria-label="网页摘要正文"]')
  if (!node) throw new Error('缺少正文面板')
  return node
}

async function click(label: string) {
  const button = container.querySelector('button')
  if (!button) throw new Error('缺少正文按钮')
  expect(button.textContent).toBe(label)
  expect(button.getAttribute('aria-controls')).toBe(panel().id)
  await act(async () => {
    button.click()
    button.click()
  })
}

test('点击才读取，保留字面 Markdown、换行和标签，不解析远端内容，隐藏清空正文', async () => {
  const text =
    '# line1\n`line2`\n<img src=x onerror=alert(1)><script>bad()</script>\n[链接](https://example.invalid)'
  const response = Promise.withResolvers<string>()
  const read = mock(() => response.promise)
  await render(read)
  expect(read).not.toHaveBeenCalled()
  expect(panel().hasAttribute('hidden')).toBe(true)
  await click('查看摘要')
  expect(read).toHaveBeenCalledTimes(1)
  expect(panel().getAttribute('aria-busy')).toBe('true')
  expect(container.querySelector('button')?.disabled).toBe(true)
  await act(async () => response.resolve(text))
  expect(panel().textContent).toBe(text)
  expect(panel().querySelector('h1, code, script, img, a')).toBeNull()
  expect(container.querySelector('button')?.getAttribute('aria-expanded')).toBe(
    'true',
  )
  await click('隐藏摘要')
  expect(panel().textContent).toBe('')
  expect(panel().hasAttribute('hidden')).toBe(true)
  expect(read).toHaveBeenCalledTimes(1)
})

test('失败只显示本地错误，用户重试后区分明确的空结果', async () => {
  const read = mock(async () => null)
  read.mockRejectedValueOnce(new Error('private data'))
  await render(read)
  await click('查看摘要')
  expect(panel().textContent).toBe('暂时无法读取原网页摘要。')
  expect(read).toHaveBeenCalledTimes(1)
  await click('重试读取')
  expect(panel().textContent).toBe('本次任务暂无网页摘要。')
  expect(read).toHaveBeenCalledTimes(2)
})

test('更换原任务时取消旧读取，迟到响应不能覆盖新任务或让原文重新出现', async () => {
  const late = Promise.withResolvers<string>()
  const first = mock((_signal: AbortSignal) => late.promise)
  const full = `${'页'.repeat(21_845)}a`
  const second = mock(async () => full)
  await render(first)
  await click('查看摘要')
  await render(second)
  expect(first.mock.calls[0]?.[0].aborted).toBe(true)
  expect(second).not.toHaveBeenCalled()
  expect(panel().textContent).toBe('')
  await click('查看摘要')
  await act(async () => late.resolve('旧任务'))
  expect(panel().textContent).toBe(full)
  await render(first)
  expect(panel().textContent).toBe('')
  expect(first).toHaveBeenCalledTimes(1)
})

test('卸载期间终止本视图的等待，忽略迟到的失败', async () => {
  const late = Promise.withResolvers<string>()
  const read = mock((_signal: AbortSignal) => late.promise)
  await render(read)
  await click('查看摘要')
  await act(async () => root.render(null))
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  await act(async () => late.reject(new Error('late')))
  expect(container.textContent).toBe('')
})
