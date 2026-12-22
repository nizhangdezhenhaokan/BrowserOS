import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  createPluginPanel,
  type PluginActions,
  type PluginInventory,
  PluginInventoryPanel,
} from '../src/services'
import { setupReactRoot } from './react-root'

let main: HTMLElement
let root: Root
setupReactRoot((r, c) => {
  root = r
  main = c
})
const id = {
  pluginId: 'browseros.reports',
  version: '1',
  generation: crypto.randomUUID(),
  enabled: true,
}
const expert = {
  expertId: 'reports',
  expertRevision: crypto.randomUUID(),
  registration: 'c'.repeat(64),
  bindings: [],
}
const version = {
  revision: 2,
  configRevision: 'd'.repeat(64),
  observable: true,
}
function snapshot(): PluginInventory {
  return {
    plugins: [],
    observing: true,
    settings: {
      ...version,
      pluginApiVersion: 1,
      catalogRevision: 0,
      uiManaged: true,
      entries: [
        {
          ...id,
          side: 'client',
          canChange: false,
          phase: 'local',
          displayName: '报告文本',
        },
      ],
    },
    presentation: {
      ...version,
      uiContributionVersion: 1,
      catalogRevision: 9,
      canBind: true,
      modules: [
        {
          ...id,
          expertId: 'reports',
          apiVersion: 1,
          schemaVersion: 1,
          slot: 'sidebar.expert-result',
          key: 'reports.text',
        },
      ],
      experts: [{ ...expert }],
    },
  }
}
test('绑定明确确认，旧目录失效，持久请求和审批互相独立', async () => {
  const source = createPluginPanel()
  const change = mock<PluginActions['change']>(async () => '已写入')
  await source.connect({
    list: async () => snapshot(),
    actions: {
      watch(notify) {
        notify(null)
        return () => {}
      },
      change,
      check: async () => '',
      canDismiss: () => false,
    },
  })
  await act(async () =>
    root.render(
      <StrictMode>
        <PluginInventoryPanel source={source} />
      </StrictMode>,
    ),
  )
  const old = source.getSnapshot().inventory?.presentation
  const item = old?.modules[0],
    current = old?.experts[0]
  const button = main.querySelector<HTMLButtonElement>(
    '[data-presentation] button',
  )
  assert(button && item && current)
  await act(async () => button.click())
  expect(document.querySelector('[role=dialog]')?.textContent).toContain(
    expert.expertRevision,
  )
  const close = document.querySelector('button[aria-label="关闭展示绑定确认"]')
  assert(close)
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    await act(async () => {
      close.dispatchEvent(
        Object.assign(new window.Event('keydown', { bubbles: true }), {
          key: 'Escape',
          ...ime,
        }),
      )
    })
    expect(document.querySelector('[role=dialog]')).not.toBeNull()
  }
  const escapeEvent = Object.assign(
    new window.Event('keydown', { bubbles: true, cancelable: true }),
    { key: 'Escape' },
  )
  await act(async () => {
    close.dispatchEvent(escapeEvent)
  })
  expect(escapeEvent.defaultPrevented).toBe(true)
  expect(document.querySelector('[role=dialog]')).toBeNull()
  await act(async () => button.click())
  expect(change).not.toHaveBeenCalled()
  await act(async () => {
    await source.refresh()
    await source.bind(current, item)
  })
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(change).not.toHaveBeenCalled()
  const fresh = source.getSnapshot().inventory?.presentation
  const next = fresh?.modules[0],
    subject = fresh?.experts[0]
  assert(next && subject)
  await act(async () => {
    await source.bind(subject, next)
  })
  expect(change).toHaveBeenCalledTimes(1)
  expect(change.mock.calls[0]?.[0]).toEqual({
    ...id,
    side: 'client',
    expertId: 'reports',
    expertRevision: expert.expertRevision,
    registration: expert.registration,
    catalogRevision: 9,
    configRevision: version.configRevision,
    expectedRevision: 2,
    slot: 'sidebar.expert-result',
    key: 'reports.text',
    schemaVersion: 1,
  })
  await act(async () => {
    await source.connect(undefined)
  })
  expect(main.textContent).not.toContain(expert.expertRevision)
})
