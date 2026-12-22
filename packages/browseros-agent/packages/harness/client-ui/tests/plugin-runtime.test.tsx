import { expect, mock, test } from 'bun:test'
import type {
  ClientPlugin,
  UiContributions,
} from '@browseros/harness-protocol/app/ui-contributions'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  type ClientPluginModule,
  createClientPlugins,
} from '../src/plugins/runtime'
import { SlotRegistry } from '../src/slots'
import { createThreadExpertTask } from '../src/store/thread-expert-task'
import { ExpertResultPanel } from '../src/views/ExpertResultPanel'
import { answer, report, text, view } from './expert-result-fixture'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((r, container) => {
  root = r
  main = container
})
const moduleRow: ClientPlugin = {
  pluginId: report.pluginId,
  version: '1',
  apiVersion: 1,
  expertId: 'reports',
  key: report.key,
  schemaVersion: 1,
  slot: 'sidebar.expert-result',
}
const dispose = mock(() => {})
function fixture() {
  const activate = mock(() => ({ renderer: report, dispose }))
  const entry: ClientPluginModule = { ...moduleRow, activate }
  const { apiVersion: _, ...binding } = moduleRow
  const data: UiContributions = {
    revision: 1,
    configRevision: 'a'.repeat(64),
    catalogRevision: 3,
    observable: true,
    canBind: true,
    uiContributionVersion: 1,
    modules: [{ ...moduleRow, enabled: true, generation: crypto.randomUUID() }],
    experts: [
      {
        expertId: 'reports',
        expertRevision: view.expertRevision,
        registration: 'd'.repeat(64),
        bindings: [{ ...binding, expertRevision: view.expertRevision }],
      },
    ],
  }
  return { entry, activate, data }
}
test('静态工厂精确激活，跨代清理，重复行、缺装、API、注册冲突与过期响应仅影响专属展示', () => {
  const { entry, data, activate } = fixture()
  for (const group of [
    [],
    [entry, entry],
    [{ ...entry, key: 'wrong' }],
    [{ ...entry, version: '2' }],
    [
      {
        ...entry,
        activate: () => {
          throw Error('incompatible')
        },
      },
    ],
  ]) {
    const runtime = createClientPlugins(group)
    runtime.sync('a', data)
    expect(runtime.size()).toBe(0)
    expect(runtime.source.getSnapshot().renderers).toEqual([])
    runtime.close()
  }
  const runtime = createClientPlugins([entry])
  const first = dispose.mock.calls.length
  runtime.sync('a', data)
  runtime.sync('a', data)
  expect(activate).toHaveBeenCalledTimes(1)
  const [binding] = runtime.source.getSnapshot().renderers
  expect(binding?.expertRevision).toBe(view.expertRevision)
  runtime.sync('a', { ...data, revision: 0, modules: [] })
  expect(runtime.size()).toBe(1)
  runtime.sync('a', { ...data, catalogRevision: 2, modules: [] })
  expect(runtime.size()).toBe(1)
  runtime.sync('b', { ...data, revision: 0 })
  expect(dispose.mock.calls.length - first).toBe(1)
  runtime.sync('b', { ...data, modules: [...data.modules, ...data.modules] })
  expect(dispose.mock.calls.length - first).toBe(2)
  expect(runtime.size()).toBe(0)
  runtime.close()
  runtime.sync('b', data)
  expect(runtime.size()).toBe(0)
})
test('原版本、Schema、标签/结果角色与未知组件不匹配不回退静态配置', () => {
  const { entry, data } = fixture()
  const runtime = createClientPlugins([entry])
  for (const change of [
    { modules: data.modules.map((m) => ({ ...m, apiVersion: 2 })) },
    { experts: [...data.experts, ...data.experts] },
    ...[
      { expertId: 'support' },
      { expertRevision: crypto.randomUUID() },
      { schemaVersion: 7 },
      { key: 'support.answer' },
      { slot: 'sidebar.expert-tabs' },
    ].map((c) => ({
      experts: data.experts.map((e) => ({
        ...e,
        bindings: e.bindings.map((b) => ({ ...b, ...c })),
      })),
    })),
  ]) {
    runtime.sync('a', { ...data, ...change } as UiContributions)
    expect(runtime.source.getSnapshot()).toEqual({ tabs: [], renderers: [] })
  }
  runtime.close()
})
test('受管历史只用当前原结果，停用撤槽，异常局部降级，清除后不能复活旧任务', async () => {
  const { entry, data } = fixture()
  const runtime = createClientPlugins([entry])
  const registry = new SlotRegistry()
  const name = 'sidebar.expert-result'
  const release = registry.declare(name)
  const controller = new AbortController()
  const refresh = mock(() => {})
  const { source, show } = createThreadExpertTask(controller.signal, refresh)
  show({ state: 'ready', view, presentation: runtime.source })
  const renderers = {
    registry,
    bindings: [report, answer],
    onConflict: () => {},
  }
  await act(async () =>
    root.render(
      <StrictMode>
        <ExpertResultPanel source={source.result} renderers={renderers} />
      </StrictMode>,
    ),
  )
  const check = (managed: boolean) => {
    expect(main.textContent).toContain(text)
    expect(!!main.querySelector('.expert-result-generic')).toBe(!managed)
    expect(!!main.querySelector('.expert-report-text')).toBe(managed)
    expect(registry.entries(name).length).toBe(Number(managed))
    expect(main.querySelector('img,script,a')).toBeNull()
  }
  check(false)
  for (let i = 0; i < 4; ++i) {
    await act(async () =>
      runtime.sync('page', { ...data, revision: 2 * i + 1 }),
    )
    check(true)
    await act(async () =>
      runtime.sync('page', {
        ...data,
        revision: 2 * i + 2,
        modules: data.modules.map((m) => ({ ...m, enabled: false })),
      }),
    )
    check(false)
  }
  await act(async () => {
    controller.abort()
    runtime.close()
  })
  expect(main.textContent).not.toContain(text)
  expect(refresh).not.toHaveBeenCalled()
  release()
})
