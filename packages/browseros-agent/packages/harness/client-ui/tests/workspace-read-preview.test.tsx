import { expect, mock, test } from 'bun:test'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { WorkspaceReadPreviewPanel } from '../src/views/WorkspaceReadPreviewPanel'
import type { WorkspacePreview } from '../src/workspace-progress'
import { setupReactRoot } from './react-root'

let root: Root
let container: HTMLElement
setupReactRoot((next, main) => {
  root = next
  container = main
})

function render(read: (signal: AbortSignal) => Promise<WorkspacePreview>) {
  return act(async () => {
    root.render(
      <StrictMode>
        <WorkspaceReadPreviewPanel readPreview={read} />
      </StrictMode>,
    )
  })
}
function preview(text: string, omittedBytes = 0) {
  const grant = new AbortController()
  const response = {
    text,
    bytes: Buffer.byteLength(text) + omittedBytes,
    omittedBytes,
    invalidated: grant.signal,
  }
  return { grant, response }
}
function panel() {
  const node = container.querySelector('section[aria-label="工作区读取结果"]')
  if (!node) throw new Error('缺少预览面板')
  return node
}
async function click(label: string) {
  const button = container.querySelector('button')
  if (!button) throw new Error('缺少预览按钮')
  expect(button.textContent).toBe(label)
  expect(button.getAttribute('aria-controls')).toBe(panel().id)
  await act(async () => {
    button.click()
    button.click()
  })
}

test('预览显式读取一次，保留字面内容与省略字节，隐藏后释放并清空', async () => {
  const text =
    '# 文件\n<img src=x><script>bad()</script>\n[链接](https://example.invalid)'
  const pending = Promise.withResolvers<WorkspacePreview>()
  const read = mock((_signal: AbortSignal) => pending.promise)
  await render(read)
  expect(read).not.toHaveBeenCalled()
  expect(panel().hasAttribute('hidden')).toBe(true)
  await click('查看结果')
  expect(read).toHaveBeenCalledTimes(1)
  expect(panel().getAttribute('aria-busy')).toBe('true')
  expect(container.querySelector('button')?.disabled).toBe(true)
  await act(async () => pending.resolve(preview(text, 17).response))
  expect(panel().querySelector('small')?.textContent).toBe(
    '结果预览 · 已省略 17 字节',
  )
  expect(panel().querySelector('div')?.textContent).toBe(text)
  expect(panel().querySelector('h1, a, img, script')).toBeNull()
  expect(read.mock.calls[0]?.[0].aborted).toBe(false)
  await click('隐藏结果')
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  expect(panel().textContent).toBe('')
  expect(panel().hasAttribute('hidden')).toBe(true)
  expect(read).toHaveBeenCalledTimes(1)
})

test('正文显示后撤权立即移除，重试读取空文件，旧监听不能清除新结果', async () => {
  const original = preview('旧内容', 10)
  const empty = preview('')
  const read = mock(async (_signal: AbortSignal) => empty.response)
  read.mockResolvedValueOnce(original.response)
  await render(read)
  await click('查看结果')
  expect(panel().textContent).toContain('旧内容')
  await act(async () => original.grant.abort(new Error('secret')))
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  expect(read).toHaveBeenCalledTimes(1)
  expect(panel().textContent).not.toMatch(/旧内容|已省略|secret/)
  expect(panel().querySelector('div')).toBeNull()
  await click('重试读取')
  expect(panel().textContent).toBe('空文件')
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => root.render(null))
  expect(read.mock.calls[1]?.[0].aborted).toBe(true)
})

test('收到已失效的结果和查询异常都只显示本地提示，重试需重新调用读取动作', async () => {
  const expired = preview('过期')
  expired.grant.abort()
  const full = `${'中'.repeat(2730)}ab`
  const read = mock(async () => preview(full).response)
  read
    .mockResolvedValueOnce(expired.response)
    .mockRejectedValueOnce(new Error('secret/file.txt'))
  await render(read)
  await click('查看结果')
  expect(panel().textContent).toContain('暂时无法预览')
  expect(panel().textContent).not.toContain('过期')
  await click('重试读取')
  expect(panel().textContent).not.toContain('secret')
  await click('重试读取')
  expect(panel().querySelector('div')?.textContent).toBe(full)
  expect(panel().textContent).not.toContain('已省略')
  expect(read).toHaveBeenCalledTimes(3)
})

test('隐藏后重新展开，旧授权失效不影响新的正文', async () => {
  const original = preview('A')
  const next = preview('B')
  const read = mock(async () => next.response)
  read.mockResolvedValueOnce(original.response)
  await render(read)
  await click('查看结果')
  await click('隐藏结果')
  await click('查看结果')
  await act(async () => original.grant.abort())
  expect(panel().querySelector('div')?.textContent).toBe('B')
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => next.grant.abort())
  expect(panel().querySelector('div')).toBeNull()
})

test('原任务改变后迟到的旧正文不能覆盖新预览，卸载丢弃在途失败', async () => {
  const late = Promise.withResolvers<WorkspacePreview>()
  const first = mock((_signal: AbortSignal) => late.promise)
  const next = mock(async (_signal: AbortSignal) => preview('新任务').response)
  await render(first)
  await click('查看结果')
  await render(next)
  expect(first.mock.calls[0]?.[0].aborted).toBe(true)
  expect(panel().textContent).toBe('')
  await click('查看结果')
  await act(async () => late.resolve(preview('旧任务').response))
  expect(panel().querySelector('div')?.textContent).toBe('新任务')
  const pending = Promise.withResolvers<WorkspacePreview>()
  const last = mock((_signal: AbortSignal) => pending.promise)
  await render(last)
  expect(next.mock.calls[0]?.[0].aborted).toBe(true)
  expect(panel().textContent).toBe('')
  await click('查看结果')
  await act(async () => root.render(null))
  expect(last.mock.calls[0]?.[0].aborted).toBe(true)
  await act(async () => pending.reject(new Error('late')))
  expect(container.textContent).toBe('')
})
