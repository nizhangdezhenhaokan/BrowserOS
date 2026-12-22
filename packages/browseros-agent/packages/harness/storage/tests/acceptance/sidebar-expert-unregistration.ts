import assert from 'node:assert/strict'
import {
  type AgentExpertRegistrationReceipt,
  type AgentExpertUnregistrationParams,
  AgentExpertUnregistrationParamsSchema,
  AgentExpertUnregistrationReceiptSchema,
} from '@browseros/harness-protocol/app/agent'
import { expertId } from '../fixtures/expert-catalog'
import {
  expertFrames,
  verifyReregistration,
} from './sidebar-expert-registration'
import type { progressControls } from './sidebar-progress'

type View = Parameters<typeof expertFrames>[0]
const idle = 'globalThis.harnessWorkspaceSocketCount()===0'
const directory =
  "document.querySelector('#harness-sidebar-progress-probe .harness-agent-list')"
const experts = `${directory}?.querySelectorAll('[aria-label="A2A 专家"] button')`
const settings = `${directory}?.querySelector('.agent-settings')`
const dialog = `document.querySelector('[role=dialog][aria-label="移除专家注册"]')`
const checkbox = `${dialog}?.querySelector('input[type=checkbox]')`
const confirm = `Array.from(${dialog}?.querySelectorAll('button') ?? []).find(item=>item.textContent==='确认移除')`
const write = 'agent/expert/unregister'
const read = 'agent/expert/unregistration/read'
const openButton = (id: string) =>
  `${settings}?.querySelector('[aria-label="移除专家注册 ${id}"]')`

async function open(view: View, id: string, version: string) {
  const trigger = openButton(id)
  await view.until(`!!${trigger} && !${trigger}.disabled && ${idle}`)
  await view.inspect(`${trigger}.focus(); ${trigger}.click()`)
  await view.until(`!!${dialog} && ${dialog}.firstElementChild.scrollTop===0 &&
    (document.activeElement===${checkbox} ||
      (${dialog}.firstElementChild.scrollHeight>${dialog}.firstElementChild.clientHeight &&
       document.activeElement===${dialog}.querySelector('[aria-label="关闭移除确认"]'))) &&
    ${confirm}?.disabled===true && ${checkbox}.checked===false`)
  assert.equal(
    await view.inspect(`${dialog}.textContent.includes('${id}（配置版本 ${version}）') &&
    ${dialog}.textContent.includes('历史回执会保留') &&
    ${dialog}.parentElement.parentElement===document.body &&
    getComputedStyle(${dialog}.parentElement).position==='fixed' &&
    ${dialog}.scrollWidth <= ${dialog}.clientWidth`),
    true,
  )
  await view.inspect(`${confirm}.click(); ${checkbox}.click()`)
  await view.until(`${confirm}?.disabled===false && ${checkbox}.checked===true`)
  // Portal 的键盘循环不能把焦点留在遮罩后的 Shell 或触发侧栏收起。
  assert.equal(
    await view.inspect(`(()=>{
    const close=${dialog}.querySelector('[aria-label="关闭移除确认"]')
    const action=${confirm}
    const tab=(shiftKey)=>new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true,shiftKey})
    action.focus()
    if(action.dispatchEvent(tab(false)) || document.activeElement!==close)return false
    return !close.dispatchEvent(tab(true)) && document.activeElement===action
  })()`),
    true,
  )
}

async function submit(view: View) {
  await view.inspect(`(()=>{const b=${confirm};b.click();b.click()})()`)
  await view.until(`!${dialog}`)
}

async function holdRemoval(view: View) {
  await view.inspect(
    `globalThis.harnessWorkspaceCardHoldNextResponse('${write}')`,
  )
  await submit(view)
  await view.until(`globalThis.harnessWorkspaceCardHasHeldResponse('${write}')`)
  return AgentExpertUnregistrationReceiptSchema.parse(
    await view.inspect(`globalThis.harnessWorkspaceCardHeldResult('${write}')`),
  )
}

/** 两页分别确认同一代。先保留已提交的响应，另一页与断线重连只能查询原键。 */
export async function verifyConcurrentUnregistration(
  main: View,
  peer: View,
  catalog: { calls(): number },
  registration: AgentExpertRegistrationReceipt,
) {
  const { expertId: id, configRevision: version } = registration
  assert.equal(await main.inspect(`!!${openButton(expertId)}`), false)
  await open(main, id, version)
  await main.inspect(
    `${checkbox}.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));void 0`,
  )
  await main.until(`!${dialog} && document.activeElement===${openButton(id)}`)
  const cancelled = await expertFrames(main)
  assert.deepEqual(cancelled(write), [])
  for (const view of [main, peer]) {
    await view.inspect(`${experts}[1].click()`)
    await view.until(`${experts}[1].getAttribute('aria-pressed')==='true'`)
    await open(view, id, version)
  }
  const receipt = await holdRemoval(peer)
  const request = {
    expertId: id,
    configRevision: version,
    registrationId: registration.discoveryId,
    expectedRevision: 0,
    afterDiscoveryId: registration.discoveryId,
    requestId: receipt.requestId,
  }
  assert.deepEqual(receipt, {
    expertId: id,
    configRevision: version,
    registrationId: registration.discoveryId,
    expectedRevision: 0,
    previousDiscoveryId: registration.discoveryId,
    requestId: request.requestId,
    discoveryId: receipt.discoveryId,
  })
  await submit(main)
  const settled = `${settings}?.textContent.includes('已确认移除原注册') &&
    ${experts}?.length===1 && !${openButton(id)} &&
    !${directory}.querySelector('.agent-list-detail') && ${idle}`
  await main.until(settled)
  await peer.inspect('globalThis.harnessWorkspaceCardDisconnect()')
  await peer.until(settled)
  await peer.release(write)
  for (const view of [main, peer]) {
    const sent = await expertFrames(view, 'removal')
    assert.deepEqual(sent(write), view === peer ? [request] : [])
    assert.deepEqual(sent(read), [request])
    assert.deepEqual(sent('agent/expert/register'), [])
    assert(sent('agent/expert/registration/list').length > 0)
  }
  assert.equal(catalog.calls(), 10)
  const replacement = await verifyReregistration(main, peer, id, version)
  assert.equal(replacement.previousDiscoveryId, receipt.discoveryId)
  assert.notEqual(replacement.discoveryId, registration.discoveryId)
  assert.equal(catalog.calls(), 12)
  for (const view of [main, peer]) {
    assert.equal(
      await view.inspect(
        `!!${openButton(id)} && !${settings}.textContent.includes('已确认移除原注册')`,
      ),
      true,
    )
  }
  console.log(
    'Signed unregistration PASS: gated consent, Escape, two panels, one mutation, original receipt after disconnect, no GET, explicit registration with a new identity',
  )
  return replacement
}

export async function removeDisabledRegistration(
  inspect: View['inspect'],
  controls: typeof progressControls,
) {
  const view = { inspect, ...controls(inspect) }
  await open(view, expertId, 'v2')
  const receipt = await holdRemoval(view)
  assert.equal(receipt.expectedRevision, 1)
  assert.equal(receipt.expertId, expertId)
  await view.release(write)
  await view.until(`${settings}?.textContent.includes('已确认移除原注册') &&
    ${settings}.textContent.includes('当前没有已注册') && !${openButton(expertId)} && ${idle}`)
  const sent = await expertFrames(view, 'removal')
  assert.deepEqual(sent(read), [])
  assert.equal(sent(write).length, 1)
  const request = AgentExpertUnregistrationParamsSchema.parse(sent(write)[0])
  const { discoveryId: _, previousDiscoveryId, ...target } = receipt
  assert.deepEqual(request, {
    ...target,
    afterDiscoveryId: previousDiscoveryId,
  })
}

export type RemovalRecovery = {
  principal: { profileId: string; subjectId: string }
  request: AgentExpertUnregistrationParams
}

/** 整个浏览器进程退出后 session 被清空。只回填原键，移除事实必须由新 Host 签名回读。 */
export async function verifyRemovalRecovery(
  inspect: View['inspect'],
  controls: typeof progressControls,
  { principal, request }: RemovalRecovery,
) {
  const view = { inspect, ...controls(inspect) }
  const owner = JSON.stringify([principal.profileId, principal.subjectId])
  const key = `harness.expert.unregistration.${encodeURIComponent(owner)}`
  const pending = `chrome.storage.session.get('${key}').then(v=>v['${key}']??null)`
  assert.equal(await inspect(pending), null)
  await inspect(
    `chrome.storage.session.set(${JSON.stringify({ [key]: request })})`,
  )
  const row = `${directory}?.querySelector('[data-disclosure-row]')`
  await view.until(`${row}?.getAttribute('aria-expanded')==='false'`)
  await inspect(`${row}.click()`)
  await view.until(
    `!!${directory}?.querySelector('[aria-label="管理专家"]') && ${idle}`,
  )
  await view.click('管理专家', false)
  await view.until(`${settings}?.textContent.includes('已确认移除原注册') &&
    ${settings}.textContent.includes('当前没有已注册') && !${openButton(expertId)} && ${idle}`)
  const sent = await expertFrames(view, 'removal')
  assert.deepEqual(sent(write), [])
  assert.deepEqual(sent(read), [request])
  assert.deepEqual(sent('agent/expert/register'), [])
  assert.equal(await inspect(pending), null)
  console.log(
    'Signed removal recovery PASS: full browser restart, original key restored to session, exact SQLite receipt, no replay',
  )
}
