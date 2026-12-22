import assert from 'node:assert/strict'
import {
  AgentExpertSkillsParamsSchema,
  AgentExpertSkillsResultSchema,
} from '@browseros/harness-protocol/app/agent'
import { expertId } from '../fixtures/expert-catalog'
import type { progressControls } from './sidebar-progress'

type View = ReturnType<typeof progressControls> & {
  inspect(script: string): Promise<unknown>
}
const method = 'agent/expert/skills/read'
const panel =
  "document.querySelector('#harness-sidebar-progress-probe .harness-agent-list')"
const active = `${panel}?.querySelector('[role="tab"][aria-selected="true"]')`
const skills = `${panel}?.querySelector('.expert-skills')`
const idle = 'globalThis.harnessWorkspaceSocketCount() === 0'
const overview = `${active}?.textContent==='概览' && !${skills} && ${panel}.textContent.includes('Read reports')`
const ready = `${active}?.textContent==='技能详情' && ${skills}?.textContent==='ReadSummarizeread' &&
  !${panel}.textContent.includes('Read reports') && ${idle}`

async function checkCalls(view: View, count: number) {
  const frames = await view.inspect(
    'globalThis.harnessWorkspaceCardCalls.splice(0)',
  )
  assert(Array.isArray(frames))
  assert.deepEqual(
    frames.map((f) => f.method),
    Array.from({ length: count }, () => [
      'initialize',
      'initialized',
      method,
    ]).flat(),
  )
  const requests = frames
    .filter((f) => f.method === method)
    .map((f) => AgentExpertSkillsParamsSchema.parse(f.params))
  const first = requests[0]
  assert(first)
  assert.equal(first.expertId, expertId)
  assert.deepEqual(requests, Array(count).fill(first))
  return first
}

/** 两套签名文档独立换票，使用原目录专家。没有长期连接、额外订阅或授权动作。 */
export async function openSignedExpertTabs(views: readonly View[]) {
  const requests = await Promise.all(
    views.map(async (view) => {
      await view.until(overview)
      await view.click('技能详情')
      await view.until(ready)
      return checkCalls(view, 1)
    }),
  )
  assert.deepEqual(requests[0], requests[1])
}

export async function verifySignedExpertTabs(main: View, peer: View) {
  await main.until(overview)
  await peer.until(overview)
  await main.hold('技能详情', method)
  const held = AgentExpertSkillsResultSchema.parse(
    await main.inspect(
      `globalThis.harnessWorkspaceCardHeldResult('${method}')`,
    ),
  )
  assert.deepEqual(held, {
    expertId,
    expertRevision: held.expertRevision,
    catalogRevision: 1,
    skills: [{ name: 'Read', description: 'Summarize', tags: ['read'] }],
  })
  await main.inspect('globalThis.harnessWorkspaceCardDisconnect()')
  await main.until(ready)
  await main.release(method)
  assert.equal((await checkCalls(main, 2)).expertRevision, held.expertRevision)
  // 签名页按键导航，只有活动项可进入 Tab 顺序。版本来自原回执。
  await main.inspect(
    `${panel}.querySelector('.expert-skills-panel [data-disclosure-row]').click()`,
  )
  await main.until(`${panel}.textContent.includes('${held.expertRevision}') &&
    ${skills}.scrollWidth <= ${skills}.clientWidth && !${skills}.querySelector('button,a')`)
  await main.inspect(
    `${active}.focus();${active}.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}))`,
  )
  await main.until(`${overview} && document.activeElement===${active} &&
    ${active}.tabIndex===0 && ${panel}.querySelector('[role="tab"][aria-selected="false"]').tabIndex===-1`)

  // 第二页撤销视图，再放行老套接字的答复，不能重新出现正文。
  await peer.hold('技能详情', method)
  await peer.click('概览', false)
  await peer.until(`${overview} && ${idle}`)
  await peer.release(method)
  assert.equal((await checkCalls(peer, 1)).expertRevision, held.expertRevision)
  await peer.until(overview)
  console.log(
    'Signed expert tabs PASS: exact version, two pages, keyboard, reconnect, late reply and socket release',
  )
}
