import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { ArtifactRef } from '@browseros/harness-protocol/artifacts/reference'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { createDiagnostics } from '../src/store/diagnostics'
import { ArtifactPanel } from '../src/views/ArtifactPanel'
import { fixture, target } from './diagnostic-reader'
import { setupReactRoot } from './react-root'

let main: HTMLElement, root: Root
setupReactRoot((node, el) => {
  main = el
  root = node
})
async function ready(set = fixture()) {
  const source = createDiagnostics(set.reader, target)
  await source.toggle()
  return { ...set, source }
}
test('确认前不生成文件，取消风险弹窗不导出', async () => {
  const { source, reader } = await ready()
  await act(async () =>
    root.render(
      <StrictMode>
        <ArtifactPanel source={source} />
      </StrictMode>,
    ),
  )
  await act(async () => main.querySelector('button')?.click())
  const dialog = document.querySelector('[role="dialog"]')
  assert(dialog)
  expect(dialog.textContent).toContain('保留窗口')
  const cancel = Array.from(dialog.querySelectorAll('button')).find(
    (b) => b.textContent === '取消',
  )
  assert(cancel)
  await act(async () => cancel.click())
  expect(reader.create).not.toHaveBeenCalled()
  expect(reader.download).not.toHaveBeenCalled()
  source.close()
})
test('提交不确定与响应丢失不自动重发，生成后必须再次显式下载，下载可中止', async () => {
  const { reader, source } = await ready()
  const hold = Promise.withResolvers<ArtifactRef>()
  reader.create = mock(() => hold.promise)
  const first = source.create('thread-diagnostics')
  await source.create('thread-rollout')
  await source.refresh()
  hold.reject(Error('private'))
  await first
  expect(source.getSnapshot().transfer?.phase).toBe('unconfirmed')
  await source.refresh()
  expect(reader.create).toHaveBeenCalledTimes(1)
  reader.create = fixture().reader.create
  await source.create('thread-diagnostics')
  expect(reader.download).not.toHaveBeenCalled()
  const waiting = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  reader.download = mock((_target, _artifact, active, progress) => {
    signal = active
    progress(7)
    return waiting.promise
  })
  const save = source.download()
  await source.download()
  expect(reader.download).toHaveBeenCalledTimes(1)
  expect(source.getSnapshot().transfer).toMatchObject({ received: 7 })
  source.abort()
  expect(signal?.aborted).toBe(true)
  waiting.resolve()
  await save
  expect(source.getSnapshot().transfer?.phase).toBe('aborted')
  expect(reader.release).toHaveBeenCalledTimes(1)
  source.close()
  expect(reader.release).toHaveBeenCalledTimes(1)
})
test('过期、撤权和卸载后拒绝交付，重新挂载不恢复文件能力', async () => {
  const { reader, source, live } = await ready()
  const original = await reader.create(
    target,
    'thread-diagnostics',
    live.signal,
  )
  reader.create = async () => ({ ...original, expiresAt: Date.now() - 1 })
  await source.create('thread-diagnostics')
  expect(source.getSnapshot().transfer?.phase).toBe('expired')
  await source.download()
  const hold = Promise.withResolvers<ArtifactRef>()
  reader.create = mock(() => hold.promise)
  const task = source.create('thread-diagnostics')
  live.abort()
  hold.resolve(original)
  await task
  expect(source.getSnapshot()).toEqual({ state: 'offline' })
  expect(reader.download).not.toHaveBeenCalled()
  source.close()
  source.toggle()
  expect(reader.create).toHaveBeenCalledTimes(1)
  expect(source.getSnapshot().transfer).toBeUndefined()
  source.close()
})

test('收起或晚到的引用只释放一次，不写到下一视图', async () => {
  const { reader, source } = await ready()
  await source.create('thread-diagnostics')
  const a = source.getSnapshot().transfer
  assert(a?.phase === 'issued')
  source.close()
  expect(reader.release).toHaveBeenCalledWith(target, a.ref)
  await source.toggle()
  const hold = Promise.withResolvers<ArtifactRef>()
  reader.create = mock(() => hold.promise)
  const pending = source.create('thread-diagnostics')
  source.close()
  await source.toggle()
  const late = { ...a.ref, artifactId: crypto.randomUUID() }
  hold.resolve(late)
  await pending
  expect(source.getSnapshot().transfer).toBeUndefined()
  expect(reader.release).toHaveBeenCalledWith(target, late)
  expect(reader.release).toHaveBeenCalledTimes(2)
  source.close()
})
