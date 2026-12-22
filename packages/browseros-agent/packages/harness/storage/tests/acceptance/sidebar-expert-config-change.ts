import assert from 'node:assert/strict'
import {
  type AgentExpertConfigChangeParams,
  AgentExpertConfigChangeParamsSchema,
  AgentExpertConfigChangeReceiptSchema,
  type AgentExpertRegistrationReceipt,
} from '@browseros/harness-protocol/app/agent'
import { expertId } from '../fixtures/expert-catalog'
import { expertFrames } from './sidebar-expert-registration'
import type { progressControls } from './sidebar-progress'

type View = Parameters<typeof expertFrames>[0]
const write = 'agent/expert/config/change'
const read = 'agent/expert/config/change/read'
const idle = 'globalThis.harnessWorkspaceSocketCount()===0'
const directory =
  "document.querySelector('#harness-sidebar-progress-probe .harness-agent-list')"
const row = `${directory}?.querySelector('[data-disclosure-row]')`
const settings = `${directory}?.querySelector('.agent-settings')`
const experts = `${directory}?.querySelectorAll('[aria-label="A2A 专家"] button')`
const dialog = `document.querySelector('[role=dialog][aria-label="切换专家配置"]')`
const checkbox = `${dialog}?.querySelector('input[type=checkbox]')`
const confirm = `Array.from(${dialog}?.querySelectorAll('button')??[]).find(item=>item.textContent==='确认切换')`
const trigger = (id: string) =>
  `${settings}?.querySelector('[aria-label="切换专家配置 ${id}"]')`

async function manage(view: View) {
  await view.until(`${row}?.getAttribute('aria-expanded')==='false'`)
  await view.inspect(`${row}.click()`)
  await view.until(
    `!!${directory}?.querySelector('[aria-label="管理专家"]') && ${idle}`,
  )
  await view.click('管理专家', false)
  await view.until(`!!${settings} && ${idle}`)
}

async function open(view: View, id: string, from: string, to: string) {
  const button = trigger(id)
  await view.until(`!!${button} && !${button}.disabled && ${idle}`)
  await view.inspect(`${button}.focus();${button}.click()`)
  await view.until(`!!${dialog} && ${dialog}.firstElementChild.scrollTop===0 && ${confirm}?.disabled===true &&
    (${checkbox}===document.activeElement || document.activeElement===${dialog}.querySelector('[aria-label="关闭换版确认"]'))`)
  assert.equal(
    await view.inspect(`${dialog}.textContent.includes('专家 ${id} 从版本 ${from} 切换至 ${to}') &&
    ${dialog}.textContent.includes('服务端点') && ${dialog}.textContent.includes('认证方式') &&
    !${dialog}.textContent.includes('https://') && ${dialog}.parentElement.parentElement===document.body &&
    getComputedStyle(${dialog}.parentElement).position==='fixed' && ${dialog}.scrollWidth<=${dialog}.clientWidth &&
    ${settings}.scrollWidth<=${settings}.clientWidth`),
    true,
  )
  await view.inspect(`${confirm}.click();${checkbox}.click()`)
  await view.until(`${confirm}?.disabled===false && ${checkbox}.checked===true`)
  assert.equal(
    await view.inspect(`(()=>{
    const close=${dialog}.querySelector('[aria-label="关闭换版确认"]')
    const action=${confirm}
    const tab=(shiftKey)=>new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true,shiftKey})
    action.focus()
    if(action.dispatchEvent(tab(false))||document.activeElement!==close)return false
    return !close.dispatchEvent(tab(true))&&document.activeElement===action
  })()`),
    true,
  )
}

async function submit(view: View) {
  await view.inspect(`(()=>{const b=${confirm};b.click();b.click()})()`)
  await view.until(`!${dialog}`)
}

const settled = (
  id: string,
  version: string,
) => `${settings}?.textContent.includes('已确认切换配置') &&
  ${settings}.textContent.includes('版本 ${version}') && !${trigger(id)} &&
  Array.from(${experts}??[]).some(b=>b.textContent==='Expert successor') &&
  !${directory}.querySelector('.agent-list-detail') && ${idle}`

/** 原生侧栏与独立签名页同时确认。故意丢失发送页响应，两个文档都只能回读同一请求。 */
export async function verifyConcurrentConfigChange(
  main: View,
  peer: View,
  registration: AgentExpertRegistrationReceipt,
) {
  const { expertId: id, configRevision } = registration
  await open(main, id, configRevision, 'v3')
  await main.inspect(
    `${checkbox}.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));void 0`,
  )
  await main.until(`!${dialog} && document.activeElement===${trigger(id)}`)
  const cancelled = await expertFrames(main)
  assert.deepEqual(cancelled(write), [])
  for (const view of [main, peer]) {
    assert.equal(await view.inspect(`!!${trigger(expertId)}`), false)
    await view.inspect(`${experts}[1].click()`)
    await view.until(`${experts}[1].getAttribute('aria-pressed')==='true'`)
    await open(view, id, configRevision, 'v3')
  }
  await peer.inspect(
    `globalThis.harnessWorkspaceCardHoldNextResponse('${write}')`,
  )
  await submit(peer)
  await peer.until(`globalThis.harnessWorkspaceCardHasHeldResponse('${write}')`)
  const receipt = AgentExpertConfigChangeReceiptSchema.parse(
    await peer.inspect(`globalThis.harnessWorkspaceCardHeldResult('${write}')`),
  )
  const original = {
    expertId: id,
    configRevision,
    registrationId: registration.discoveryId,
    targetConfigRevision: 'v3',
    expectedRevision: 0,
    requestId: receipt.requestId,
  }
  assert.deepEqual(receipt, {
    ...original,
    previousDiscoveryId: registration.discoveryId,
    discoveryId: receipt.discoveryId,
  })
  const request = { ...original, afterDiscoveryId: registration.discoveryId }
  await submit(main)
  await main.until(settled(id, 'v3'))
  await peer.inspect('globalThis.harnessWorkspaceCardDisconnect()')
  await peer.until(settled(id, 'v3'))
  await peer.release(write)
  for (const view of [main, peer]) {
    const sent = await expertFrames(view, 'config')
    assert.deepEqual(sent(write), view === peer ? [request] : [])
    assert.deepEqual(sent(read), [request])
    assert.deepEqual(sent('agent/expert/register'), [])
    assert(sent('agent/expert/config/candidates/read').length > 0)
  }
  await main.inspect("window.dispatchEvent(new Event('pagehide'))")
  await main.until(`!${directory} && ${idle}`)
  await main.inspect("window.dispatchEvent(new Event('pageshow'))")
  await manage(main)
  await main.until(
    `!${trigger(id)} && ${experts}?.[1]?.textContent==='Expert successor' && ${idle}`,
  )
  const remounted = await expertFrames(main)
  assert.deepEqual(remounted(write), [])
  assert.deepEqual(remounted(read), [])
  console.log(
    'Signed expert config PASS: scoped consent, Escape, one write from two panels, matching receipts after disconnect, remount without replay',
  )
}

export type ConfigRecovery = {
  principal: { profileId: string; subjectId: string }
  configRequest: AgentExpertConfigChangeParams
}

export async function switchStartupConfig(
  inspect: View['inspect'],
  controls: typeof progressControls,
) {
  const view = { inspect, ...controls(inspect) }
  await manage(view)
  await open(view, expertId, 'v1', 'v2')
  await submit(view)
  await view.until(settled(expertId, 'v2'))
  const sent = await expertFrames(view, 'config')
  assert.equal(sent(write).length, 1)
  assert.deepEqual(sent(read), [])
  const request = AgentExpertConfigChangeParamsSchema.parse(sent(write)[0])
  assert.equal(request.expertId, expertId)
  assert.equal(request.configRevision, 'v1')
  assert.equal(request.targetConfigRevision, 'v2')
  assert.equal(request.expectedRevision, 0)
}

/** 整进程退出会清空 session。只恢复待核对的原请求，持久回执和启用版本来自新 Host。 */
export async function verifyConfigRecovery(
  inspect: View['inspect'],
  controls: typeof progressControls,
  { principal, configRequest }: ConfigRecovery,
) {
  const view = { inspect, ...controls(inspect) }
  const owner = JSON.stringify([principal.profileId, principal.subjectId])
  const key = `harness.expert.config-change.${encodeURIComponent(owner)}`
  const pending = `chrome.storage.session.get('${key}').then(v=>v['${key}']??null)`
  assert.equal(await inspect(pending), null)
  await inspect(
    `chrome.storage.session.set(${JSON.stringify({ [key]: configRequest })})`,
  )
  await manage(view)
  await view.until(settled(expertId, 'v2'))
  const sent = await expertFrames(view, 'config')
  assert.deepEqual(sent(write), [])
  assert.deepEqual(sent(read), [configRequest])
  assert.deepEqual(sent('agent/expert/register'), [])
  assert.equal(await inspect(pending), null)
  await inspect(`${row}.click()`)
  console.log(
    'Signed config recovery PASS: full restart, selected successor only, exact SQLite receipt without replay',
  )
}
