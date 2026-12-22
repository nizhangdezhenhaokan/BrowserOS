import assert from 'node:assert/strict'
import {
  AgentExpertRegistrationParamsSchema,
  AgentExpertRegistrationReceiptSchema,
} from '@browseros/harness-protocol/app/agent'
import { expertId } from '../fixtures/expert-catalog'
import type { startNativeExpertFixture } from '../fixtures/native-product-experts'
import { waitForValue } from '../fixtures/tool-task'
import type { progressControls } from './sidebar-progress'

type Inspect = (script: string) => Promise<unknown>
type View = ReturnType<typeof progressControls> & { inspect: Inspect }
type Catalog = Pick<
  Awaited<ReturnType<typeof startNativeExpertFixture>>,
  'holdDiscovery' | 'calls'
>
const calls = 'globalThis.harnessWorkspaceCardCalls'
const idle = 'globalThis.harnessWorkspaceSocketCount()===0'
const launch = "document.querySelector('#harness-registration-probe button')"
const modal =
  'document.querySelector(\'[role=dialog][aria-label="注册 A2A 专家"]\')'
const choice = `${modal}?.querySelector('.expert-registration-items button')`
const directory =
  "document.querySelector('#harness-sidebar-progress-probe .harness-agent-list')"
const experts = `${directory}?.querySelectorAll('[aria-label="A2A 专家"] button')`
const settings = `${directory}?.querySelectorAll('.agent-settings li')`
const list = 'agent/expert/candidates/read'
const register = 'agent/expert/register'
const read = 'agent/expert/registration/read'
const button = (label: string) =>
  `Array.from(${modal}?.querySelectorAll('button') ?? []).find(item => item.textContent === '${label}')`
const submit = button('验证并注册')
async function open(view: View) {
  await view.inspect('globalThis.mountExpertRegistration()')
  await view.until(`!!${launch}`)
  await view.inspect(`${launch}.click()`)
  await view.until(
    `!!${modal} && ${idle} && !${modal}.textContent.includes('正在核对')`,
  )
}
async function close(view: View) {
  await view.inspect(
    `${modal}.querySelector('[aria-label="关闭注册窗口"]').click()`,
  )
  await view.until(`!${modal} && ${idle}`)
}
async function select(view: View, id: string, version: string) {
  await open(view)
  await view.until(
    `${choice}?.textContent === '${id}版本 ${version}' && ${submit}?.disabled === true`,
  )
  assert.equal(
    await view.inspect(`getComputedStyle(${modal}.parentElement).position`),
    'fixed',
  )
  assert.equal(
    await view.inspect(
      `${modal}.parentElement.parentElement === document.body`,
    ),
    true,
  )
  await view.inspect(`${choice}.click()`)
  await view.until(
    `${submit}?.disabled === false && ${modal}.textContent.includes('联网校验')`,
  )
}
async function confirm(view: View) {
  await view.inspect(`(()=>{const b=${submit};b.click();b.click()})()`)
}
export async function registerExpert(view: View, id: string, version: string) {
  await select(view, id, version)
  await confirm(view)
  await view.until(
    `${calls}.some(c=>c.method==='agent/expert/register')&&${idle}`,
  )
  if (await view.inspect(`!!${modal}`)) await close(view)
}
export async function expertFrames(
  view: View,
  operation?: 'removal' | 'config',
) {
  const all = await view.inspect(`${calls}.splice(0)`)
  assert(Array.isArray(all))
  for (const frame of all) {
    if (
      operation === 'removal' &&
      ['agent/expert/unregister', 'agent/expert/unregistration/read'].includes(
        frame.method,
      )
    )
      continue
    if (
      operation === 'config' &&
      [
        'agent/expert/config/change',
        'agent/expert/config/change/read',
      ].includes(frame.method)
    )
      continue
    if (['initialize', 'initialized', register, read].includes(frame.method))
      continue
    assert(
      [
        list,
        'agent/discovery/watch',
        'agent/list',
        'agent/expert/settings/read',
        'agent/expert/registration/list',
        'agent/expert/config/candidates/read',
      ].includes(frame.method),
      frame.method,
    )
    assert.deepEqual(frame.params, {})
  }
  assert.deepEqual(await view.inspect('globalThis.harnessSidebarGrants'), [])
  return (method: string) =>
    all.filter((item) => item.method === method).map((item) => item.params)
}

/** 在原生侧栏所在签名文档使用正式注册按钮。整进程重启后候选不复现。 */
export async function verifyStartupRegistration(
  inspect: Inspect,
  controls: typeof progressControls,
  mode: 'switch' | 'restore',
) {
  const view = { inspect, ...controls(inspect) }
  if (mode === 'switch') {
    await select(view, expertId, 'v1')
    await confirm(view)
    await view.until(`${modal}?.textContent.includes('注册已确认') && ${idle}`)
  } else {
    await open(view)
    await view.until(
      `${modal}?.textContent.includes('没有可注册') && !${choice}`,
    )
  }
  await close(view)
  const sent = await expertFrames(view)
  assert.deepEqual(sent(list), [{}])
  assert.deepEqual(sent(read), [])
  assert.equal(sent(register).length, mode === 'switch' ? 1 : 0)
  if (mode === 'switch') {
    const request = AgentExpertRegistrationParamsSchema.parse(sent(register)[0])
    assert.equal(request.expertId, expertId)
    assert.equal(request.configRevision, 'v1')
  }
}

/** 两个已打开的目录和两份注册表单，共用同一原请求。断线后仅换票回读。 */
export async function verifyConcurrentRegistration(
  main: View,
  peer: View,
  catalog: Catalog,
) {
  const id = 'registered-expert'
  await select(main, id, 'v2')
  await main.inspect(`${button('取消')}.click()`)
  await main.until(`!${modal}`)
  const cancelled = await expertFrames(main)
  assert.deepEqual(cancelled(list), [{}])
  assert.deepEqual(cancelled(register), [])
  assert.equal(catalog.calls(), 8)
  for (const view of [main, peer]) await select(view, id, 'v2')
  const resume = catalog.holdDiscovery()
  try {
    await peer.inspect(
      `globalThis.harnessWorkspaceCardHoldNextResponse('${register}')`,
    )
    await confirm(peer)
    await waitForValue(() => catalog.calls() === 9 || undefined)
    await confirm(main)
    await main.until(
      `${modal}?.textContent.includes('结果尚未确认') && ${idle}`,
    )
    for (const view of [main, peer]) {
      assert.equal(await view.inspect(`${experts}?.length`), 1)
      assert.equal(await view.inspect(`${settings}?.length`), 1)
    }
  } finally {
    resume()
  }
  await peer.until(
    `globalThis.harnessWorkspaceCardHasHeldResponse('${register}')`,
  )
  const receipt = AgentExpertRegistrationReceiptSchema.parse(
    await peer.inspect(
      `globalThis.harnessWorkspaceCardHeldResult('${register}')`,
    ),
  )
  await peer.inspect('globalThis.harnessWorkspaceCardDisconnect()')
  for (const view of [main, peer]) {
    await view.until(`${modal}?.textContent.includes('注册已确认')`)
    await view.until(
      `${experts}?.length===2 && ${settings}?.length===2 && ${idle}`,
    )
    assert.equal(
      await view.inspect(
        `${experts}[1].getAttribute('aria-label').includes('${id}')`,
      ),
      true,
    )
  }
  await peer.release(register)
  await close(main)
  await close(peer)
  const original = await expertFrames(peer)
  const observer = await expertFrames(main)
  assert.deepEqual(observer(register), [])
  assert.deepEqual(original(list), [{}])
  assert.deepEqual(observer(list), [{}])
  const target = {
    expertId: id,
    configRevision: 'v2',
    afterDiscoveryId: receipt.previousDiscoveryId,
    requestId: receipt.requestId,
  }
  assert.deepEqual(original(register), [target])
  assert.deepEqual(original(read), [target])
  assert.deepEqual(observer(read), [target])
  assert.equal(receipt.expertId, id)
  assert.equal(receipt.configRevision, 'v2')
  assert.equal(catalog.calls(), 10)
  console.log(
    'Signed expert registration PASS: explicit selection, cancel, dual confirmations, one write, lost receipt, both dialogs checked the original receipt and both directories updated',
  )
  return receipt
}

/** 移除后必须通过同一候选入口重新联网校验，返回新的注册身份。 */
export async function verifyReregistration(
  main: View,
  peer: View,
  id: string,
  version: string,
) {
  await select(main, id, version)
  await main.inspect(
    `globalThis.harnessWorkspaceCardHoldNextResponse('${register}')`,
  )
  await confirm(main)
  await main.until(
    `globalThis.harnessWorkspaceCardHasHeldResponse('${register}')`,
  )
  const receipt = AgentExpertRegistrationReceiptSchema.parse(
    await main.inspect(
      `globalThis.harnessWorkspaceCardHeldResult('${register}')`,
    ),
  )
  assert.equal(receipt.expertId, id)
  assert.equal(receipt.configRevision, version)
  await main.release(register)
  await main.until(`${modal}?.textContent.includes('注册已确认')`)
  await close(main)
  for (const view of [main, peer]) {
    await view.until(
      `${experts}?.length===2 && ${settings}?.length===2 && ${idle}`,
    )
    const sent = await expertFrames(view)
    assert.deepEqual(
      sent(register),
      view === main
        ? [
            {
              expertId: id,
              configRevision: version,
              afterDiscoveryId: receipt.previousDiscoveryId,
              requestId: receipt.requestId,
            },
          ]
        : [],
    )
    assert.deepEqual(sent(read), [])
    assert(sent('agent/expert/registration/list').length > 0)
  }
  return receipt
}
