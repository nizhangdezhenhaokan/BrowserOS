import assert from 'node:assert/strict'
import {
  AgentDiscoveryReceiptSchema,
  AgentDiscoveryStateSchema,
  type AgentExpertEnabledParams,
  AgentExpertEnabledReceiptSchema,
  AgentExpertSettingsSchema,
} from '@browseros/harness-protocol/app/agent'
import { expertId } from '../fixtures/expert-catalog'
import type { startNativeExpertFixture } from '../fixtures/native-product-experts'
import { waitForValue } from '../fixtures/tool-task'
import { verifyConcurrentConfigChange } from './sidebar-expert-config-change'
import { verifyConcurrentRegistration } from './sidebar-expert-registration'
import {
  openSignedExpertTabs,
  verifySignedExpertTabs,
} from './sidebar-expert-tabs'
import { verifyConcurrentUnregistration } from './sidebar-expert-unregistration'
import type { progressControls } from './sidebar-progress'

type Catalog = Pick<
  Awaited<ReturnType<typeof startNativeExpertFixture>>,
  'calls' | 'holdDiscovery' | 'invalid' | 'update'
>
export interface SignedDiscoveryProbe {
  releaseStartup(): void
  catalog?: Catalog
}

const method = 'agent/discovery/refresh'
const calls = 'globalThis.harnessWorkspaceCardCalls'
const sockets = 'globalThis.harnessWorkspaceSocketCount()'
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const panel = `${root}?.querySelector('.harness-agent-list')`
const row = `${panel}?.querySelector('[data-disclosure-row]')`
const expert = `${panel}?.querySelector('[aria-label="A2A 专家"] button')`
const action = `${panel}?.querySelector('.agent-list-toolbar button:not([aria-label])')`
const selected = `${expert}?.getAttribute('aria-pressed') === 'true'`
type Inspect = (script: string) => Promise<unknown>
type View = ReturnType<typeof progressControls> & { inspect: Inspect }

async function readCompletion(
  view: View,
  previousDiscoveryId: string,
  submitted: boolean,
  observing: boolean,
) {
  await view.until(`${sockets} === 0`)
  const messages = await view.inspect('globalThis.harnessAgentHints.splice(0)')
  assert(Array.isArray(messages))
  assert.equal(messages.length, observing ? 1 : 0)
  const frames = await view.inspect(`${calls}.splice(0)`)
  assert(Array.isArray(frames))
  assert.deepEqual(
    frames.filter((f) => f.method === method).map((f) => f.params),
    submitted ? [{ afterDiscoveryId: previousDiscoveryId }] : [],
  )
  for (const frame of frames) {
    if (
      frame.method === 'initialize' ||
      frame.method === 'initialized' ||
      frame.method === method
    )
      continue
    assert(['agent/discovery/watch', 'agent/list'].includes(frame.method))
    assert.deepEqual(frame.params, {})
  }
  return observing ? AgentDiscoveryStateSchema.parse(messages[0]) : null
}

/** 两份文档没有共享内存。各自核对原生取票、在途订阅、发现代次与实际选中项。 */
export async function verifyExpertRefresh(
  inspect: Inspect,
  inspectPeer: Inspect,
  controls: typeof progressControls,
  catalog: Catalog,
  startupId: string,
) {
  const main = { inspect, ...controls(inspect) }
  const peer = { inspect: inspectPeer, ...controls(inspectPeer) }
  const views = [main, peer]
  const both = (condition: string) =>
    Promise.all(views.map((view) => view.until(condition)))
  let previousDiscoveryId = startupId
  async function pending(count: number, name = 'first') {
    await waitForValue(() => catalog.calls() === count || undefined)
    // 点击本身已显示发现中。初读发出才证明原生订阅回执已成功写入。
    await both(`${sockets} === 1 && ${calls}.filter(f=>f.method==='agent/list').length === 1 &&
      ${panel}?.textContent.includes('正在发现专家') &&
      ${expert}?.textContent === 'Expert ${name}' && ${action}?.disabled === true`)
  }
  async function finished(
    status: 'ready' | 'failed',
    catalogRevision: number,
    initiator: 'main' | 'peer' | 'both' | 'remount',
  ) {
    const result = await readCompletion(
      main,
      previousDiscoveryId,
      initiator !== 'peer',
      true,
    )
    assert(result)
    assert.deepEqual(result, {
      previousDiscoveryId,
      discoveryId: result.discoveryId,
      status,
      catalogRevision,
    })
    const witness = await readCompletion(
      peer,
      previousDiscoveryId,
      initiator === 'both' || initiator === 'peer',
      initiator !== 'remount',
    )
    assert.deepEqual(witness, initiator === 'remount' ? null : result)
    previousDiscoveryId = result.discoveryId
  }

  await peer.until(`${row}?.getAttribute('aria-expanded') === 'false'`)
  await inspectPeer(`${row}.click()`)
  await peer.until(
    `${expert}?.textContent === 'Expert first' && ${sockets} === 0`,
  )
  assert.deepEqual(await inspectPeer(`${calls}.splice(0).map(f=>f.method)`), [
    'initialize',
    'initialized',
    'agent/discovery/watch',
    'agent/list',
  ])
  for (const view of views) await view.inspect(`${expert}.click()`)
  await both(selected)
  await verifySignedExpertTabs(main, peer)
  assert.equal(catalog.calls(), 1)

  // 拦住原生回执后断开。另一页仅获知前驱已失效，独立取票核权。
  const same = catalog.holdDiscovery()
  try {
    await main.hold('重新发现专家', method)
    const accepted = AgentDiscoveryReceiptSchema.parse(
      await inspect(`globalThis.harnessWorkspaceCardHeldResult('${method}')`),
    )
    assert.equal(accepted.previousDiscoveryId, startupId)
    await inspect('globalThis.harnessWorkspaceCardDisconnect()')
    await pending(2)
    await main.release(method)
    same()
    await finished('ready', 1, 'main')
    assert.equal(previousDiscoveryId, accepted.discoveryId)
    await both(selected)
    await main.until(`${panel}.textContent.includes('专家目录已核对')`)
  } finally {
    same()
  }

  // 从另一页发起失败批次，验证双向同步，原版仍可用。
  catalog.invalid(true)
  const failed = catalog.holdDiscovery()
  try {
    await peer.click('重新发现专家')
    await pending(3)
  } finally {
    failed()
  }
  await finished('failed', 1, 'peer')
  await both(`${selected} && ${action}?.textContent === '重试发现' &&
    ${panel}?.textContent.includes('仍显示上次验证的目录')`)

  // 两次真实请求先各自拿到回执再交给 UI，确保没有一方被对方的提示提前禁用。
  await openSignedExpertTabs(views)
  catalog.invalid(false)
  catalog.update('second')
  const changed = catalog.holdDiscovery()
  try {
    await Promise.all(views.map((view) => view.hold('重试发现', method)))
    const receipts = await Promise.all(
      views.map(async (view) =>
        AgentDiscoveryReceiptSchema.parse(
          await view.inspect(
            `globalThis.harnessWorkspaceCardHeldResult('${method}')`,
          ),
        ),
      ),
    )
    assert.deepEqual(receipts[0], receipts[1])
    assert.equal(receipts[0]?.previousDiscoveryId, previousDiscoveryId)
    await Promise.all(views.map((view) => view.release(method)))
    await pending(4)
  } finally {
    changed()
  }
  await finished('ready', 2, 'both')
  await both(`${expert}?.textContent === 'Expert second' &&
    ${expert}?.getAttribute('aria-pressed') === 'false' &&
    !${panel}.querySelector('.expert-tabs') && !${panel}.textContent.includes('Summarize') &&
    ${panel}?.textContent.includes('请重新选择')`)

  // 最后一批在途时释放两份视图。只让原生侧栏重挂，Host 继续发现。
  catalog.update('first')
  const restore = catalog.holdDiscovery()
  try {
    await main.click('重新发现专家')
    await pending(5, 'second')
    for (const view of views)
      await view.inspect("window.dispatchEvent(new Event('pagehide'))")
    await both(`!${panel} && ${sockets} === 0`)
    await inspect("window.dispatchEvent(new Event('pageshow'))")
    await main.until(`${row}?.getAttribute('aria-expanded') === 'false'`)
    await inspect(`${row}.click()`)
    await main.until(`${sockets} === 1 && ${panel}?.textContent.includes('正在发现专家') &&
      ${expert}?.textContent === 'Expert second'`)
  } finally {
    restore()
  }
  await finished('ready', 3, 'remount')
  await main.until(
    `${expert}?.textContent === 'Expert first' && !${action}?.disabled`,
  )
  assert.equal(catalog.calls(), 5)
  for (const view of views)
    assert.deepEqual(await view.inspect('globalThis.harnessSidebarGrants'), [])
  console.log(
    'Signed rediscovery PASS: two documents, bidirectional sync, lost receipt, failed batch, concurrent retry, replacement and remount',
  )
  await verifyExpertSettings(main, peer, catalog, previousDiscoveryId)
  const registration = await verifyConcurrentRegistration(main, peer, catalog)
  const replacement = await verifyConcurrentUnregistration(
    main,
    peer,
    catalog,
    registration,
  )
  await verifyConcurrentConfigChange(main, peer, replacement)
  assert.equal(catalog.calls(), 13)
}

const setEnabled = 'agent/expert/enabled/set'
const readSettings = 'agent/expert/settings/read'
const settings = `${panel}?.querySelector('.agent-settings')`
const toggle = `${settings}?.querySelector('button')`

/** 只在首次配置专家的 Profile 显式禁用。下一次 Chromium 启动只读，不靠本地缓存。 */
export async function verifyStartupExpertSetting(
  inspect: Inspect,
  controls: typeof progressControls,
  mode: 'disable' | 'restore',
) {
  const view = { inspect, ...controls(inspect) }
  await view.until(`${row}?.getAttribute('aria-expanded') === 'false'`)
  await inspect(`${row}.click()`)
  await view.until(
    `${panel}?.querySelector('[aria-label="管理专家"]') != null && ${sockets} === 0`,
  )
  await view.hold('管理专家', readSettings)
  const current = AgentExpertSettingsSchema.parse(
    await inspect(
      `globalThis.harnessWorkspaceCardHeldResult('${readSettings}')`,
    ),
  )
  const disable = mode === 'disable'
  const config = { expertId, configRevision: 'v2' }
  assert.deepEqual(current.items, [
    { ...config, enabled: disable, revision: disable ? 0 : 1 },
  ])
  await view.release(readSettings)
  if (disable) {
    await view.until(`${toggle}?.textContent === '禁用' && ${sockets} === 0`)
    await view.click('禁用')
  }
  await view.until(
    `${toggle}?.textContent === '重新启用' && !${expert} && ${sockets} === 0`,
  )
  await checkSettingsReads(
    view,
    disable
      ? {
          ...config,
          afterDiscoveryId: current.discoveryId,
          expectedRevision: 0,
          enabled: false,
        }
      : undefined,
  )
}

async function checkSettingsReads(
  view: View,
  expected?: AgentExpertEnabledParams,
  refreshFrom?: string,
) {
  const frames = await view.inspect(`${calls}.splice(0)`)
  assert(Array.isArray(frames))
  assert.deepEqual(
    frames.filter((f) => f.method === setEnabled).map((f) => f.params),
    expected ? [expected] : [],
  )
  assert.deepEqual(
    frames.filter((f) => f.method === method).map((f) => f.params),
    refreshFrom ? [{ afterDiscoveryId: refreshFrom }] : [],
  )
  assert(frames.some((f) => f.method === readSettings))
  for (const frame of frames) {
    if (
      frame.method === setEnabled ||
      frame.method === method ||
      frame.method === 'initialize' ||
      frame.method === 'initialized'
    )
      continue
    assert(
      [
        'agent/discovery/watch',
        'agent/list',
        readSettings,
        'agent/expert/registration/list',
        'agent/expert/config/candidates/read',
      ].includes(frame.method),
    )
    assert.deepEqual(frame.params, {})
  }
  assert.deepEqual(await view.inspect('globalThis.harnessSidebarGrants'), [])
}

/** 在已验证的同一 Profile 中分别从原生侧栏和签名扩展页操作，另一端只读。 */
async function verifyExpertSettings(
  main: View,
  peer: View,
  catalog: Catalog,
  afterDiscoveryId: string,
) {
  const views = [main, peer]
  const both = (condition: string) =>
    Promise.all(views.map((view) => view.until(condition)))
  await peer.inspect("window.dispatchEvent(new Event('pageshow'))")
  await peer.until(`${row}?.getAttribute('aria-expanded') === 'false'`)
  await peer.inspect(`${row}.click()`)
  await peer.until(
    `${expert}?.textContent === 'Expert first' && ${sockets} === 0`,
  )
  await peer.inspect(`${expert}.click()`)
  await peer.until(selected)
  for (const view of views) await view.click('管理专家', false)
  await both(`${toggle}?.textContent === '禁用' && ${sockets} === 0`)
  for (const view of views) await checkSettingsReads(view)
  await main.inspect(`${expert}.click()`)
  await openSignedExpertTabs(views)

  const config = { expertId, configRevision: 'v1' }
  await main.hold('禁用', setEnabled)
  const receipt = AgentExpertEnabledReceiptSchema.parse(
    await main.inspect(
      `globalThis.harnessWorkspaceCardHeldResult('${setEnabled}')`,
    ),
  )
  assert.deepEqual(receipt, {
    ...config,
    enabled: false,
    revision: 1,
    previousDiscoveryId: afterDiscoveryId,
    discoveryId: receipt.discoveryId,
  })
  // 丢弃已落库的禁用回执，只能用新票回读原设置，旧选项和详情必须一起消失。
  await main.inspect('globalThis.harnessWorkspaceCardDisconnect()')
  await both(`${toggle}?.textContent === '重新启用' && !${expert} && ${sockets} === 0 &&
    !${panel}.querySelector('.expert-tabs') && !${panel}.textContent.includes('Summarize') &&
    !${panel}.textContent.includes('Expert first') && !${panel}.textContent.includes('Read reports')`)
  await main.until(`${panel}.textContent.includes('专家已禁用')`)
  await main.release(setEnabled)
  await checkSettingsReads(main, {
    ...config,
    enabled: false,
    expectedRevision: 0,
    afterDiscoveryId,
  })
  await checkSettingsReads(peer)
  assert.equal(catalog.calls(), 5)

  // 仅配置启用不能提前恢复旧 Card，两个订阅同时等待这一次重新验证。
  const release = catalog.holdDiscovery()
  try {
    await peer.click('重新启用')
    await waitForValue(() => catalog.calls() === 6 || undefined)
    await both(`${toggle}?.textContent === '禁用' && !${expert} && ${sockets} === 1 &&
      ${settings}?.textContent.includes('正在发现')`)
  } finally {
    release()
  }
  await both(`${expert}?.textContent === 'Expert first' && ${sockets} === 0 &&
    ${expert}?.getAttribute('aria-pressed') === 'false' && ${settings}?.textContent.includes('可用')`)
  await peer.until(`${panel}.textContent.includes('专家已启用')`)
  await checkSettingsReads(peer, {
    ...config,
    enabled: true,
    expectedRevision: 1,
    afterDiscoveryId: receipt.discoveryId,
  })
  await checkSettingsReads(main)
  const hints = await Promise.all(
    views.map((view) => view.inspect('globalThis.harnessAgentHints.splice(0)')),
  )
  assert.deepEqual(hints[0], hints[1])
  assert(Array.isArray(hints[0]) && hints[0].length === 1)
  const complete = AgentDiscoveryStateSchema.parse(hints[0][0])
  assert.equal(complete.status, 'ready')
  assert.equal(complete.previousDiscoveryId, receipt.discoveryId)
  assert.equal(complete.catalogRevision, 5)
  console.log(
    'Signed expert settings PASS: persisted disable, lost receipt, selection cleared, peer re-enable and one authorized GET',
  )
  await verifyWithdrawDuringDiscovery(main, peer, catalog, complete.discoveryId)
}

/** 两个名额已占用。发起禁用的一页让出原观察，另一页收到被中止批次的完成通知。 */
async function verifyWithdrawDuringDiscovery(
  main: View,
  peer: View,
  catalog: Catalog,
  previousDiscoveryId: string,
) {
  const config = { expertId, configRevision: 'v1' }
  const both = (condition: string) =>
    Promise.all([main, peer].map((view) => view.until(condition)))
  const release = catalog.holdDiscovery()
  let disabledId: string
  try {
    await peer.hold('重新发现专家', method)
    const batch = AgentDiscoveryReceiptSchema.parse(
      await peer.inspect(
        `globalThis.harnessWorkspaceCardHeldResult('${method}')`,
      ),
    )
    assert.equal(batch.previousDiscoveryId, previousDiscoveryId)
    await peer.release(method)
    await waitForValue(() => catalog.calls() === 7 || undefined)
    await both(`${sockets} === 1 && ${action}?.disabled === true &&
      ${toggle}?.textContent === '禁用' && !${toggle}?.disabled &&
      ${calls}.some(f=>f.method==='${readSettings}')`)
    await main.hold('禁用', setEnabled)
    const receipt = AgentExpertEnabledReceiptSchema.parse(
      await main.inspect(
        `globalThis.harnessWorkspaceCardHeldResult('${setEnabled}')`,
      ),
    )
    disabledId = receipt.discoveryId
    assert.deepEqual(receipt, {
      ...config,
      enabled: false,
      revision: 3,
      previousDiscoveryId: batch.discoveryId,
      discoveryId: disabledId,
    })
    await main.release(setEnabled)
    await both(
      `${sockets} === 0 && !${expert} && ${toggle}?.textContent === '重新启用'`,
    )
    assert.deepEqual(
      await peer.inspect('globalThis.harnessAgentHints.splice(0)'),
      [{ ...batch, status: 'failed', catalogRevision: 5 }],
    )
    await checkSettingsReads(main, {
      ...config,
      enabled: false,
      expectedRevision: 2,
      afterDiscoveryId: batch.discoveryId,
    })
    await checkSettingsReads(peer, undefined, previousDiscoveryId)
    assert.equal(catalog.calls(), 7)
  } finally {
    release()
  }
  await main.click('重新启用')
  await both(`${sockets} === 0 && ${expert}?.textContent === 'Expert first' &&
    ${toggle}?.textContent === '禁用' && !${toggle}?.disabled`)
  await checkSettingsReads(main, {
    ...config,
    enabled: true,
    expectedRevision: 3,
    afterDiscoveryId: disabledId,
  })
  await checkSettingsReads(peer)
  assert.equal(catalog.calls(), 8)
  console.log(
    'Signed expert withdrawal PASS: both observers occupied, old batch interrupted, one re-enable and slots released',
  )
}
