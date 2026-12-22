import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { InspectionAccess } from '@browseros/harness-protocol/app/inspection'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  createDiagnostics,
  type InspectionReader,
} from '../src/store/diagnostics'
import { DiagnosticsPanel } from '../src/views/DiagnosticsPanel'
import { fixture, grant, target } from './diagnostic-reader'
import { setupReactRoot } from './react-root'

let main: HTMLElement, root: Root
setupReactRoot((node, el) => {
  main = el
  root = node
})
function show(reader: InspectionReader, throughSeq = 8) {
  return act(async () =>
    root.render(
      <StrictMode>
        <DiagnosticsPanel reader={reader} target={{ ...target, throughSeq }} />
      </StrictMode>,
    ),
  )
}
const toggle = () =>
  act(async () => {
    const row = main.querySelector<HTMLElement>('[data-disclosure-row]')
    assert(row)
    row.click()
  })
test('StrictMode 仅展开读取，显示上界、估算、实用和原范围，关闭与断线清空', async () => {
  const { live, reader } = fixture()
  await show(reader)
  expect(reader.access).not.toHaveBeenCalled()
  await toggle()
  for (const label of [
    '最新持久序号 11',
    '会话事件 3',
    '公开说明',
    '检查点',
    '输入估算 30',
    '上界 60',
    '输入 32',
    '输出 4',
    '窗口内另有 2 条',
    '模型请求异常',
    '结果未知',
    '导出会话 JSONL',
  ])
    expect(main.textContent).toContain(label)
  expect(main.querySelector('script')).toBeNull()
  await toggle()
  expect(main.textContent).not.toContain('输入估算')
  await toggle()
  await act(async () => live.abort())
  expect(main.textContent).not.toContain('模型请求')
  expect(main.textContent).not.toContain('JSON')
  expect(reader.diagnostics).toHaveBeenCalledTimes(2)
  expect(reader.create).not.toHaveBeenCalled()
  expect(reader.download).not.toHaveBeenCalled()
})
test('刷新单在途、换水位和重挂均拒收旧授权', async () => {
  const { reader } = fixture()
  const hold = Promise.withResolvers<InspectionAccess>()
  reader.access = mock(() => hold.promise)
  await show(reader)
  await toggle()
  await show(reader, 12)
  await act(async () => hold.resolve(grant))
  expect(reader.diagnostics).not.toHaveBeenCalled()
  expect(reader.context).not.toHaveBeenCalled()
  expect(reader.access).toHaveBeenCalledTimes(1)
  const source = createDiagnostics(reader, target)
  source.toggle()
  await Promise.all([source.refresh(), source.refresh()])
  expect(reader.access).toHaveBeenCalledTimes(2)
  source.close()
})
test('无上下文和下载授权时只读允许的窗口，Host 换代不显示旧用量', async () => {
  const { reader } = fixture()
  reader.access = async () => ({ ...grant, context: false, download: false })
  reader.diagnostics = async () => ({
    threadId: 'thread',
    coverage: 'retained-window',
    entries: [],
    omittedInWindow: 0,
    unavailable: 'previous-host',
  })
  await show(reader)
  await toggle()
  expect(main.textContent).toContain('上一代 Host')
  expect(main.textContent).toContain('未授权查看上下文')
  expect(reader.context).not.toHaveBeenCalled()
  expect(main.textContent).not.toContain('导出诊断 JSON')
})
test('原能力缺失、权限拒绝、过期与旧版本缺证据分别降级', async () => {
  for (const [code, label] of [
    ['CAPABILITY_UNSUPPORTED', '未启用'],
    ['PERMISSION_DENIED', '没有此项'],
    ['STALE_RESOURCE', '不可核验'],
  ] as const) {
    const { reader } = fixture()
    reader.access = async () => {
      throw { data: { code }, message: 'SECRET' }
    }
    await show(reader)
    await toggle()
    expect(main.textContent).toContain(label)
    expect(main.textContent).not.toContain('SECRET')
    expect(reader.context).not.toHaveBeenCalled()
  }
  const { reader } = fixture()
  const value = await reader.context(target, reader.connected)
  assert(value.latestAttempt)
  value.latestAttempt.evidence = null
  reader.context = async () => value
  await show(reader)
  await toggle()
  expect(main.textContent).toContain('来源不可核验')
})
