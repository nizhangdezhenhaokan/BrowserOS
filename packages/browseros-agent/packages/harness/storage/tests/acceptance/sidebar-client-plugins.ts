import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import {
  ExpertTurnApprovalParamsSchema,
  ExpertTurnStartParamsSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import { PresentationChangeSchema } from '@browseros/harness-protocol/app/plugins'
import { registerExpert } from './sidebar-expert-registration'
import { managedExpertPage } from './sidebar-expert-turn'
import { taskButton } from './sidebar-jobs'
import { confirmPlugin } from './sidebar-plugins'
import { mountSignedProgress, progressControls } from './sidebar-progress'
import {
  closeServices,
  type Inspect,
  serviceCount,
  services,
  serviceToggle,
  verifySignedCapacity,
} from './sidebar-service-catalog'
import { type HistoryTestPanel, ledger, page } from './sidebar-thread-history'

const root = "document.querySelector('#harness-sidebar-progress-probe')"
const directory = `${root}?.querySelector('.harness-agent-list')`
const toggle = `${directory}?.querySelector('[data-disclosure-row]')`
const expert = (id: string) =>
  `${directory}?.querySelector('[aria-label="A2A 专家"] button[title$="（${id}）"]')`
const modal = "document.querySelector('[data-harness-risk]')"
const moduleRow = (id: string) =>
  `${services}?.querySelector('[data-plugin="browseros.${id}"]')`
const option = (key: string) =>
  `${services}?.querySelector('[data-presentation="${key}"]')`
const tabs = `${directory}?.querySelector('[role=tablist]')`
const online = 'harnessWorkspaceSocketCount()===1'
const task = `${root}?.querySelector('.expert-turn-panel')`
const view = (name: string) => `${root}?.querySelector('.expert-${name}')`
async function openSettings(a: HistoryTestPanel) {
  await a.inspect('showSignedServices()')
  await a.until(`!!${services}`)
  await a.inspect(serviceToggle)
  await a.until(
    `${serviceCount('skill/list')}>=1&&${serviceCount('mcp/list')}>=1`,
  )
  await a.press('可信插件')
  await a.until(`!!${option('reports.text')}&&${online}`)
}
async function choose(a: HistoryTestPanel, key: string, bind = true) {
  const target = option(key)
  const btn = taskButton(bind ? '绑定展示' : '解除绑定', target)
  await a.until(`!!${target}&&${btn}?.disabled===false`)
  await a.inspect(`${btn}.click()`)
  const ok = taskButton(bind ? '确认绑定' : '确认解除', modal)
  await a.until(
    `!!${modal}&&${ok}?.disabled===true&&${modal}.textContent.includes('${key}')`,
  )
  await a.inspect(`${modal}.querySelector('input[type=checkbox]').click()`)
  await a.until(`!${ok}.disabled`)
  await a.inspect(`${ok}.click()`)
  await a.until(
    `!!${target}&&${taskButton(bind ? '解除绑定' : '绑定展示', target)}?.disabled===false`,
  )
}
export function signedClientPlugins(revoke: () => Promise<unknown>) {
  return async (left: Inspect, right: Inspect, path: string) => {
    const a = page(left),
      b = page(right)
    await mountSignedProgress(left)
    await mountSignedProgress(right)
    const before = ledger(path)
    try {
      await b.until(`!!${toggle}`)
      await right(`${toggle}.click()`)
      await b.until(
        `!!${expert('support')}&&!${expert('reports')}&&harnessWorkspaceSocketCount()===0`,
      )
      await registerExpert(
        { inspect: left, ...progressControls(left) },
        'reports',
        'v1',
      )
      await b.until(`!!${expert('reports')}`)
      await managedExpertPage(right).select('reports')
      await b.until(
        `!${tabs}&&${online}&&${serviceCount('ui/contributions/read')}>0`,
      )
      await openSettings(a)
      await choose(a, 'skills')
      await b.until(`${tabs}?.textContent.includes('技能详情')&&${online}`)
      await right(`${taskButton('技能详情', tabs)}.focus()`)
      await b.press('技能详情')
      await b.until(
        `${serviceCount('agent/expert/skills/read')}===1&&${online}`,
      )
      await b.until(`document.activeElement===${taskButton('技能详情', tabs)}`)
      const entry = moduleRow('a2a')
      for (let i = 0; i < 3; i++) {
        await (await confirmPlugin(a, '停用', entry))()
        await b.until(`!${tabs}&&${online}`)
        if (i === 0) {
          await b.until(`document.activeElement===${expert('reports')}`)
        }
        await (await confirmPlugin(a, '启用', entry))()
        await b.until(
          `${tabs}?.querySelector('[aria-selected=true]')?.textContent==='概览'&&${online}`,
        )
      }
      await right('harnessWorkspaceCardDisconnect()')
      await b.until(
        `!!${tabs}&&${online}&&${serviceCount('service/catalog/watch')}>=2`,
      )
      await choose(a, 'skills', false)
      await b.until(`!${tabs}&&${online}`)
      await choose(a, 'skills')
      await b.until(`!!${tabs}`)
      await revoke()
      await b.until(`!${tabs}&&!!${expert('reports')}`)
      assert.equal(await left(serviceCount('ui/presentation/set')), 3)
      assert.equal(await left(serviceCount('plugins/enabled/set')), 6)
      assert.equal(await left(serviceCount('agent/expert/register')), 1)
      assert.deepEqual(ledger(path), before)
      for (const panel of [a, b])
        console.log(
          'Signed client plugins PASS',
          await verifySignedCapacity(panel),
        )
    } finally {
      await closeServices([a, b])
    }
  }
}
async function submit(
  b: HistoryTestPanel,
  id: 'reports' | 'support',
  renderer: string,
) {
  await managedExpertPage(b.inspect).prepare(id)
  await b.press('提交任务')
  const approve = taskButton('批准一次', task)
  // 冷启动模型首响应与页面刷新相互独立，显式等待已持久的待审批行。
  const due = AbortSignal.timeout(15000)
  while (
    !(await b.inspect(
      `!!${task}&&${approve}?.disabled===false&&harnessWorkspaceSocketCount()===0`,
    ))
  ) {
    due.throwIfAborted()
    await Bun.sleep(70)
  }
  await b.press('批准一次')
  await b.until(
    `${view(renderer)}?.textContent.includes('专家已收到')&&${online}`,
  )
  assert.equal(
    await b.inspect(`!!${view(renderer)}.querySelector('b,i,script,img,a')`),
    false,
  )
}
/** 同一签名运行中，先由另一页确认注册，再以无专属组件的通用视图完成一次真实派发。 */
async function registerAndSubmit(
  a: HistoryTestPanel,
  b: HistoryTestPanel,
  path: string,
) {
  const before = ledger(path)
  await b.until(`!!${toggle}`)
  await b.inspect(`${toggle}.click()`)
  await b.until(
    `!!${expert('support')}&&!${expert('reports')}&&harnessWorkspaceSocketCount()===0`,
  )
  await registerExpert(
    { inspect: a.inspect, ...progressControls(a.inspect) },
    'reports',
    'v1',
  )
  await b.until(`!!${expert('reports')}`)
  assert.equal(await a.inspect(serviceCount('agent/expert/register')), 1)
  assert.deepEqual(ledger(path), before)
  using db = new Database(path, { readonly: true })
  assert.deepEqual(
    db
      .query(
        'SELECT expert_id,config_revision FROM harness_expert_registrations',
      )
      .values(),
    [['reports', 'v1']],
  )
  await submit(b, 'reports', 'result-generic')
  assert.equal(await b.inspect(`!!${view('report-text')}`), false)
  const after = ledger(path)
  assert(after && before)
  assert.equal(after.turns, before.turns + 1)
  assert.equal(after.tools, before.tools + 1)
}

async function verifyOriginalVersion(a: HistoryTestPanel, b: HistoryTestPanel) {
  const requests = async (p: HistoryTestPanel, method: string) => {
    const frames = await p.inspect(
      `harnessWorkspaceCardCalls.filter(x=>x.method===${JSON.stringify(method)}).map(x=>x.params)`,
    )
    assert(Array.isArray(frames))
    return frames
  }
  const submissions = (await requests(b, 'expert/turn/start')).map((p) =>
    ExpertTurnStartParamsSchema.parse(p),
  )
  const responses = (await requests(b, 'expert/turn/approval/respond')).map(
    (p) => ExpertTurnApprovalParamsSchema.parse(p),
  )
  const bindings = (await requests(a, 'ui/presentation/set')).map((p) =>
    PresentationChangeSchema.parse(p),
  )
  assert.deepEqual(
    submissions.map((row) => row.expertId),
    ['reports', 'support'],
  )
  assert.equal(responses.length, 2)
  assert.equal(bindings.length, 4)
  for (const params of submissions) {
    const { clientRequestId, threadId, expertId, expertRevision } = params
    assert.equal(
      responses.filter(
        (v) =>
          v.clientRequestId === clientRequestId &&
          v.threadId === threadId &&
          v.expertId === expertId &&
          v.expertRevision === expertRevision &&
          v.decision === 'approve_once',
      ).length,
      1,
    )
    const key = expertId === 'reports' ? 'reports.text' : 'support.answer'
    const same = bindings.filter(
      (v) =>
        v.expertId === expertId &&
        v.expertRevision === expertRevision &&
        v.key === key &&
        v.schemaVersion === 1 &&
        v.slot === 'sidebar.expert-result',
    )
    assert.deepEqual(
      same.map((v) => v.enabled),
      expertId === 'reports' ? [true, false, true] : [true],
    )
  }
}
export async function signedExpertPresentation(
  left: Inspect,
  right: Inspect,
  path: string,
  registerFirst = false,
) {
  const a = page(left),
    b = page(right)
  await mountSignedProgress(left)
  await mountSignedProgress(right)
  try {
    if (registerFirst) await registerAndSubmit(a, b, path)
    await openSettings(a)
    await choose(a, 'reports.text')
    await choose(a, 'support.answer')
    if (registerFirst)
      await b.until(
        `!!${view('report-text')}&&!${view('result-generic')}&&${online}`,
      )
    else await submit(b, 'reports', 'report-text')
    await choose(a, 'reports.text', false)
    await b.until(`!!${view('result-generic')}&&!${view('report-text')}`)
    await choose(a, 'reports.text')
    await b.until(`!!${view('report-text')}`)
    await b.press('移除本地记录')
    // 已核实的即时 Message 只移除本地定位。未知回执的二次确认由原 --expert-turn 单独覆盖。
    await b.until(`!${task}&&!${view('report-text')}`)
    assert.equal(
      await right(
        "chrome.storage.session.get('harness.expert.text-turn').then(v=>v['harness.expert.text-turn']??null)",
      ),
      null,
    )
    await submit(b, 'support', 'answer-text')
    const original = ledger(path)
    assert(original)
    await right('showSignedHistory()')
    await b.until(
      `${root}.querySelectorAll('.thread-directory li button').length===3&&${online}`,
    )
    for (const [i, renderer] of ['answer-text', 'report-text'].entries()) {
      await b.choose(i)
      await b.until(`${root}.textContent.includes('定位最近执行')`)
      await b.press('定位最近执行')
      await b.until(`!!${view(renderer)}&&${online}`)
    }
    const count = await right(serviceCount('initialize'))
    const entry = moduleRow('reports')
    await (await confirmPlugin(a, '停用', entry))()
    await b.until(
      `!!${view('result-generic')}&&!${view('report-text')}&&${online}`,
    )
    await (await confirmPlugin(a, '启用', entry))()
    await b.until(`!!${view('report-text')}&&${online}`)
    assert.equal(await right(serviceCount('initialize')), count)
    await right('harnessWorkspaceCardDisconnect()')
    await b.until(
      `!!${view('report-text')}&&${online}&&${serviceCount('initialize')}>${count}`,
    )
    await right('changeHarnessConversation()')
    await b.until(`!!${view('answer-text')}&&${online}`)
    await verifyOriginalVersion(a, b)
    assert.deepEqual(ledger(path), original)
    for (const panel of [a, b])
      console.log(
        'Signed expert presentation PASS',
        await verifySignedCapacity(panel),
      )
  } finally {
    await closeServices([a, b])
  }
}
