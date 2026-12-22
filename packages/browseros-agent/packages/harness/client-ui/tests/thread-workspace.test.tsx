import { expect, mock, test } from 'bun:test'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { createThreadWorkspace } from '../src/store/thread-workspace'
import { WorkspaceReadPreviewPanel } from '../src/views/WorkspaceReadPreviewPanel'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((renderer, el) => {
  root = renderer
  main = el
})
function read(invalidated: AbortSignal) {
  return { text: '<img>原正文', bytes: 16, omittedBytes: 2, invalidated }
}
test('展开才取原任务预览，撤权立即清空，重试不重放原文件操作，收起释放监听', async () => {
  const owner = new AbortController()
  const revoked = new AbortController()
  const load = mock(async (signal: AbortSignal) =>
    read(AbortSignal.any([signal, revoked.signal])),
  )
  const workspace = createThreadWorkspace(owner.signal, load)
  await expect(workspace.source.read(owner.signal)).rejects.toThrow()
  workspace.allow(true)
  await act(async () =>
    root.render(
      <StrictMode>
        <WorkspaceReadPreviewPanel readPreview={workspace.source.read} />
      </StrictMode>,
    ),
  )
  expect(load).not.toHaveBeenCalled()
  const click = () => act(async () => main.querySelector('button')?.click())
  await click()
  expect(main.textContent).toContain('<img>原正文')
  expect(main.querySelector('img')).toBeNull()
  expect(main.textContent).toContain('已省略 2 字节')
  await click()
  expect(load.mock.calls[0]?.[0].aborted).toBeTrue()
  expect(main.textContent).not.toContain('原正文')
  await click()
  await act(async () => revoked.abort())
  expect(main.textContent).not.toContain('原正文')
  expect(main.textContent).toContain('暂时无法预览')
  await click()
  expect(main.textContent).not.toContain('原正文')
  owner.abort()
  expect(workspace.source.getSnapshot()).toBeFalse()
})
test('换执行拒绝迟到预览，按展开意图重挂只重查当前行，空文件保留独立语义', async () => {
  const owner = new AbortController()
  const first = Promise.withResolvers<ReturnType<typeof read>>()
  const old = mock(async (_signal: AbortSignal) => first.promise)
  const next = mock(async (signal: AbortSignal) => ({
    text: '',
    bytes: 0,
    omittedBytes: 0,
    invalidated: signal,
  }))
  async function show(load: typeof old | typeof next) {
    const workspace = createThreadWorkspace(owner.signal, load)
    workspace.allow(true)
    await act(async () =>
      root.render(
        <StrictMode>
          <WorkspaceReadPreviewPanel
            expanded
            readPreview={workspace.source.read}
          />
        </StrictMode>,
      ),
    )
  }
  await show(old)
  await show(next)
  expect(old.mock.calls[0]?.[0].aborted).toBeTrue()
  await act(async () => first.resolve(read(owner.signal)))
  expect(main.textContent).toContain('空文件')
  expect(main.textContent).not.toContain('原正文')
  await act(async () => root.render(null))
  expect(next.mock.calls[0]?.[0].aborted).toBeTrue()
  await show(next)
  expect(next).toHaveBeenCalledTimes(2)
})
