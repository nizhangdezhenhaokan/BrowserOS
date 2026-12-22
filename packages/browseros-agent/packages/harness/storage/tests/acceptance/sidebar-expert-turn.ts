import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import {
  ExpertTaskCancelApprovalParamsSchema,
  ExpertTaskCancelParamsSchema,
  ExpertTaskRefreshParamsSchema,
  ExpertTaskTargetSchema,
} from '@browseros/harness-protocol/app/expert-task'
import {
  ExpertTurnStartParamsSchema,
  ExpertTurnTargetSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import { expertTextDigest } from '../../../core/src/runtime/expert-turn'
import { readExpertTaskBindings } from '../fixtures/expert-catalog'
import type { expertSendFixture } from '../fixtures/expert-turn'
import { mountSignedProgress, progressControls } from './sidebar-progress'

type Sender = ReturnType<typeof expertSendFixture>
export type ExpertTurnProbe = Sender & {
  threadHistory?: boolean
  support: Sender
  holdUpgrade(): () => void
}
type Inspect = (script: string) => Promise<unknown>
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const directory = `${root}?.querySelector('.harness-agent-list')`
const row = `${directory}?.querySelector('[data-disclosure-row]')`
const expert = (id: string) =>
  `${directory}?.querySelector('[aria-label="A2A 专家"] button[title$="（${id}）"]')`
const composer = `${directory}?.querySelector('.expert-text-composer')`
const task = `${root}?.querySelector('.expert-turn-panel')`
const result = `${task}?.querySelector('.expert-result')`
const report = `${result}?.querySelector('.expert-report-text')`
const answer = `${result}?.querySelector('.expert-answer-text')`
const progress = `${root}?.querySelector('.expert-task-progress')`
const idle = 'globalThis.harnessWorkspaceSocketCount()===0'
const session =
  "chrome.storage.session.get('harness.expert.text-turn').then(v=>v['harness.expert.text-turn']??null)"
const calls = 'globalThis.harnessWorkspaceCardCalls'
const start = 'expert/turn/start'
const approval = 'expert/turn/approval/respond'
const read = 'expert/turn/read'
const interrupt = 'expert/turn/interrupt'
const admission = 'expert/turn/admission'
const query = 'expert/task/refresh'
const snapshot = 'expert/task/read'
const cancel = 'expert/task/cancel'
const cancelApproval = 'expert/task/cancel/approval/respond'
const text = '  仅本次转交 "原文" 🔔  '
const has = (label: string) => `${task}?.textContent.includes('${label}')`
const button = (label: string) =>
  `Array.from(${task}?.querySelectorAll('button')??[]).find(b=>b.textContent==='${label}')`
const pending = `${button('批准一次')}?.disabled===false && ${idle}`

function page(inspect: Inspect, rest = idle) {
  const { until, click, hold, release } = progressControls(inspect)
  async function select(id: string) {
    await until(`!!${row}`)
    if (await inspect(`${row}.getAttribute('aria-expanded')==='false'`))
      await inspect(`${row}.click()`)
    const choice = expert(id)
    await until(`!!${choice} && ${rest}`)
    await inspect(`${choice}.click()`)
    await until(`${choice}?.getAttribute('aria-pressed')==='true' && ${rest}`)
  }
  async function prepare(id: string) {
    await select(id)
    await until(
      `${composer}?.querySelector('input')!==null && !!${composer} && ${rest}`,
    )
    await inspect(`(()=>{const input=${composer}.querySelector('input')
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(text)})
   input.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
    await until(`${composer}.querySelector('button').disabled===false`)
  }
  async function disconnect(method: string) {
    await inspect('globalThis.harnessWorkspaceCardDisconnect()')
    await release(method)
  }
  async function remount(condition: string) {
    await inspect('window.dispatchEvent(new Event("pagehide"))')
    await until(`!${task} && ${idle}`)
    await inspect(
      'globalThis.changeHarnessConversation();window.dispatchEvent(new Event("pageshow"))',
    )
    await until(condition)
  }
  return { inspect, until, click, hold, select, prepare, disconnect, remount }
}

export function managedExpertPage(inspect: Inspect) {
  return page(inspect, 'harnessWorkspaceSocketCount()<=1')
}
async function checkRequests(inspect: Inspect) {
  const frames = await inspect(`${calls}.map(f=>f)`)
  assert(Array.isArray(frames))
  assert.deepEqual(await inspect('globalThis.harnessSidebarGrants'), [])
  for (const { method } of frames)
    assert(
      [
        'initialize',
        'initialized',
        'agent/discovery/watch',
        'agent/list/watch',
        'agent/list',
        'agent/expert/skills/read',
        'agent/discovery/refresh',
        'agent/expert/settings/read',
        'agent/expert/registration/list',
        'agent/expert/config/candidates/read',
        'agent/expert/enabled/set',
        'expert/turn/capability',
        'expert/turn/thread/create',
        start,
        approval,
        read,
        admission,
        interrupt,
        query,
        snapshot,
        cancel,
        cancelApproval,
      ].includes(method),
    )
  return frames
}

const dialog = `document.querySelector('[role=dialog][aria-label="取消远端任务"]')`
const checkbox = `${dialog}?.querySelector('input[type=checkbox]')`
const apply = `Array.from(${dialog}?.querySelectorAll('button') ?? []).find(b=>b.textContent==='申请取消')`

async function acknowledge(view: ReturnType<typeof page>) {
  await view.until(`${button('取消远端任务')}?.disabled===false && ${idle}`)
  await view.click('取消远端任务', false)
  await view.until(`${apply}?.disabled===true && ${checkbox}?.checked===false`)
  assert.equal(
    await view.inspect(
      `${dialog}.textContent.includes('已完成的操作无法撤回') && !${dialog}.textContent.includes('remote-task')`,
    ),
    true,
  )
  await view.inspect(`${apply}.click(); ${checkbox}.click()`)
  await view.until(`${apply}?.disabled===false && ${checkbox}?.checked===true`)
}

async function checkRemoteCancellation(
  main: ReturnType<typeof page>,
  peer: ReturnType<typeof page>,
  send: ExpertTurnProbe,
) {
  const pages = [main, peer]
  const both = (condition: string) =>
    Promise.all(pages.map((v) => v.until(condition)))
  const approve = `${pending} && ${has('取消已接纳，等待审批')} && !${button('停止本地执行')} && !${button('移除本地记录')}`
  const submit = `(()=>{const b=${apply};b?.click();b?.click()})()`
  // Esc、未勾选和关闭弹窗均无接纳。两页同时按同一管理前驱确认，只有一份审批。
  await acknowledge(main)
  await main.inspect(
    `${checkbox}.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));void 0`,
  )
  await main.until(
    `!${dialog} && document.activeElement===${button('取消远端任务')}`,
  )
  assert.equal(
    await main.inspect(`${calls}.some(f=>f.method==='${cancel}')`),
    false,
  )
  await Promise.all(pages.map(acknowledge))
  await Promise.all(pages.map((v) => v.inspect(submit)))
  await both(approve)
  await main.remount(approve)
  await peer.click('拒绝')
  await both(`${has('已拒绝取消')} && ${idle}`)
  assert.equal(send.cancels.length, 0)
  assert.equal(send.reads.length, 2)
  // 明确拒绝后重新申请，依次丢弃已到达扩展的接纳及审批回执。
  await acknowledge(main)
  await main.inspect(
    `globalThis.harnessWorkspaceCardHoldNextResponse('${cancel}');void 0`,
  )
  await main.inspect(submit)
  await main.until(
    `globalThis.harnessWorkspaceCardHasHeldResponse('${cancel}')`,
  )
  await main.disconnect(cancel)
  await main.remount(approve)
  await both(approve)
  assert.equal(send.cancels.length, 0)
  send.answer('TASK_STATE_WORKING', '已收到取消 <i>请等待</i>')
  await peer.hold('批准一次', cancelApproval)
  await peer.disconnect(cancelApproval)
  const settled = `${has('取消调用已结算，远端尚未确认终态')} && ${has('已收到取消 <i>请等待</i>')} && ${idle}`
  await peer.remount(settled)
  await both(settled)
  assert.equal(send.cancels.length, 1)
  assert.equal(send.reads.length, 2)
  const [call] = send.cancels
  assert.equal(call?.method, 'CancelTask')
  assert.equal(call?.params.id, 'remote-task')
  assert.equal(call?.params.tenant, 'fixture-tenant')
  for (const view of pages) {
    assert.equal(
      await view.inspect(
        `!!${button('取消远端任务')} || !!${task}.querySelector('.expert-result i')`,
      ),
      false,
    )
    const shown = await view.inspect(`${task}.textContent`)
    assert(typeof shown === 'string' && send.cancelKey)
    for (const hidden of [
      send.cancelKey,
      'remote-task',
      'remote-context',
      'fixture-tenant',
    ])
      assert(!shown.includes(hidden))
  }
}

const cleared = `${has('原专家版本或任务权限已失效')} && !${result} && !${progress} && !${has('专家已收到')} && ${idle}`

async function checkUpgrade(
  main: ReturnType<typeof page>,
  peer: ReturnType<typeof page>,
  send: ExpertTurnProbe,
) {
  await main.select('reports')
  const release = send.holdUpgrade()
  const initialReads = await peer.inspect(
    `${calls}.filter(f=>f.method==='${read}').length`,
  )
  try {
    await main.click('重新发现专家', false)
    await main.until(
      `${directory}?.textContent.includes('正在发现专家') && ${calls}.some(f=>f.method==='agent/discovery/refresh')`,
    )
    await peer.until(
      `${calls}.filter(f=>f.method==='${read}').length>${initialReads} && globalThis.harnessWorkspaceSocketCount()===1 && !${result}`,
    )
  } finally {
    release()
  }
  await main.until(`${expert('reports')}?.textContent==='Expert updated'`)
  await Promise.all([main.until(cleared), peer.until(cleared)])
  await main.remount(cleared)
}

async function checkAnswer(
  main: ReturnType<typeof page>,
  peer: ReturnType<typeof page>,
  send: ExpertTurnProbe,
) {
  const instant = `${has('即时回复')} && ${has('本地执行已结束')} && ${answer}?.textContent.includes('专家已收到 <b>原文</b>') && ${idle}`
  await Promise.all([main.until(instant), peer.until(instant)])
  await peer.remount(instant)
  for (const view of [main, peer]) {
    assert.equal(
      await view.inspect(
        `!!${progress} || !!${report} || !!${result}.querySelector('b,script,a') || ${result}.dataset.resultOrigin!=='first'`,
      ),
      false,
    )
    const reply = await view.inspect(`${result}.textContent`)
    assert(typeof reply === 'string' && !reply.includes(send.support.key))
  }
  assert.equal(send.support.requests.length, 1)
  await main.select('support')
  await main.click('管理专家', false)
  const disable = `${directory}?.querySelector('[aria-label="禁用专家 support"]')`
  await main.until(`${disable}?.disabled===false && ${idle}`)
  await main.inspect(`${disable}.click()`)
  await main.until(`!${expert('support')} && !!${expert('reports')}`)
  await Promise.all([main.until(cleared), peer.until(cleared)])
  await peer.remount(cleared)
}

async function checkSixSlots(view: ReturnType<typeof page>) {
  // 当前选择与已接纳任务不同，不能把 reports 的原文交给 support 的结果组件。
  await view.select('support')
  await view.until(`!!${directory}?.querySelector('[role=tab]')`)
  await view.click('技能详情', false)
  await view.until(
    `${directory}?.querySelector('.expert-skills')?.textContent.includes('Read') && ${idle}`,
  )
  const selectors = [
    '[aria-label="更多插件"]',
    '.harness-agent-list',
    '.expert-skills-panel',
    '.expert-report-text',
    '.expert-task-progress',
    '.workspace-read-submit',
    '.browser-turn-submit',
  ]
  assert.deepEqual(
    await view.inspect(
      `${JSON.stringify(selectors)}.map(s=>${root}.querySelectorAll(s).length)`,
    ),
    selectors.map(() => 1),
  )
  assert.equal(await view.inspect(`!!${answer}`), false)
  await view.inspect(`${row}.click()`)
  await view.until(`${row}?.getAttribute('aria-expanded')==='false' && ${idle}`)
}

async function checkReport(
  view: ReturnType<typeof page>,
  send: ExpertTurnProbe,
  origin: 'first' | 'query' | 'cancel',
  body: string,
) {
  await view.until(
    `${result}?.dataset.resultOrigin==='${origin}' && ${report}?.textContent.includes(${JSON.stringify(body)}) && ${idle}`,
  )
  const version = await view.inspect(`Number(${result}.dataset.resultVersion)`)
  assert(
    typeof version === 'number' && Number.isSafeInteger(version) && version > 0,
  )
  assert.equal(
    await view.inspect(
      `${progress}.textContent.includes(${JSON.stringify(body)}) || !!${result}.querySelector('i,b,script,a,img,.expert-answer-text,.expert-result-generic')`,
    ),
    false,
  )
  const shown = await view.inspect(`${result}.textContent`)
  assert(typeof shown === 'string' && send.readKey && send.cancelKey)
  for (const hidden of [
    send.key,
    send.readKey,
    send.cancelKey,
    'remote-task',
    'remote-context',
    'remote-reply',
    'fixture-tenant',
    '不能接受的结果',
  ])
    assert(!shown.includes(hidden))
  return version
}

async function checkRemoteProgress(
  main: ReturnType<typeof page>,
  peer: ReturnType<typeof page>,
  send: ExpertTurnProbe,
) {
  const refresh = '刷新远端任务'
  const status = (value: string) =>
    `${progress}?.textContent.includes('${value}') && !!${result} && ${idle}`
  const both = (condition: string) =>
    Promise.all([main.until(condition), peer.until(condition)])
  const original = '专家已收到 <b>原文</b>'
  const working = '进度 <i>外部文本</i>'
  const canceled = '已收到取消 <i>请等待</i>'
  const first = await checkReport(main, send, 'first', original)
  assert.equal(await checkReport(peer, send, 'first', original), first)
  await checkSixSlots(main)
  const row = `${result}.querySelector('[data-disclosure-row]')`
  const count = await main.inspect(`${calls}.length`)
  await main.click('宽行距', false)
  await main.until(`${report}?.dataset.spacious==='true'`)
  await main.inspect(`${row}.click()`)
  await main.until(
    `!${report} && ${row}.getAttribute('aria-expanded')==='false'`,
  )
  await main.inspect(`${row}.click()`)
  assert.equal(await checkReport(main, send, 'first', original), first)
  assert.equal(await main.inspect(`${calls}.length`), count)
  await both(status(refresh))
  assert.equal(send.reads.length, 0)
  await main.hold(refresh, query)
  await main.disconnect(query)
  await main.remount(status('远端任务 · 处理中'))
  await both(status('远端任务 · 处理中'))
  const verified = await checkReport(main, send, 'query', working)
  assert.equal(await checkReport(peer, send, 'query', working), verified)
  assert.equal(send.reads.length, 1)
  send.answer('wrong-context', '不能接受的结果')
  await peer.click(refresh)
  await both(status('查询失败'))
  assert.equal(await checkReport(main, send, 'query', working), verified)
  assert.equal(send.reads.length, 2)
  await checkRemoteCancellation(main, peer, send)
  await both(status('远端任务 · 处理中'))
  const cancelVersion = await checkReport(main, send, 'cancel', canceled)
  assert(cancelVersion > verified)
  assert.equal(await checkReport(peer, send, 'cancel', canceled), cancelVersion)
  await main.click('远端查询', false)
  assert.equal(await checkReport(main, send, 'query', working), verified)
  // 远端在取消前完成了任务。取消调用的回执和首次执行回执均不能覆盖该观察。
  send.answer('TASK_STATE_COMPLETED', '已处理 <b>结果</b>')
  await peer.click(refresh)
  await both(status('远端任务 · 已完成'))
  await main.remount(status('远端任务 · 已完成'))
  for (const view of [main, peer]) {
    const terminal = await checkReport(
      view,
      send,
      'query',
      '已处理 <b>结果</b>',
    )
    assert(terminal > cancelVersion)
    const count = await view.inspect(`${calls}.length`)
    await view.click('取消回执', false)
    assert.equal(
      await checkReport(view, send, 'cancel', canceled),
      cancelVersion,
    )
    await view.click('首次回执', false)
    assert.equal(await checkReport(view, send, 'first', original), first)
    assert.equal(await view.inspect(`${calls}.length`), count)
    assert.equal(await view.inspect(has('远端终态已由后续查询确认')), true)
    assert.equal(
      await view.inspect(`${progress}.textContent.includes('${refresh}')`),
      false,
    )
    assert.equal(await view.inspect(has('专家已收到 <b>原文</b>')), true)
    const saved = JSON.stringify(await view.inspect(session))
    for (const value of [
      '已处理',
      '外部文本',
      '已收到取消',
      'remote-task',
      'remote-context',
      'fixture-tenant',
      '"attempt"',
    ])
      assert(!saved.includes(value))
  }
  assert.equal(send.reads.length, 3)
  assert(
    send.reads.every(
      ({ method, params }) =>
        method === 'GetTask' &&
        params.id === 'remote-task' &&
        params.tenant === 'fixture-tenant',
    ),
  )
}

/** 使用两个独立的签名文档。仅拦截已到达扩展的答复，无替代 Host、网络或会话存储。 */
export async function verifySignedExpertTurn(
  inspect: Inspect,
  inspectPeer: Inspect,
  path: string,
  send: ExpertTurnProbe,
) {
  const main = page(inspect),
    peer = page(inspectPeer)
  await mountSignedProgress(inspect)
  await mountSignedProgress(inspectPeer)
  const both = (condition: string) =>
    Promise.all([main.until(condition), peer.until(condition)])
  try {
    for (const mode of ['task', 'reject', 'stop', 'lost', 'message'] as const) {
      const before = send.requests.length
      if (mode === 'task' || mode === 'lost') send.mode(mode)
      await main.prepare(mode === 'message' ? 'support' : 'reports')
      if (mode === 'task') {
        await main.hold('提交任务', start)
        await main.disconnect(start)
      } else await main.click('提交任务')
      await both(pending)
      assert.equal(send.requests.length, before)
      assert.equal(
        await inspect(
          `${task}.querySelector('.expert-approval-text').textContent`,
        ),
        `将发送的原文${text}`,
      )
      const saved = await inspect(session)
      assert(saved && !JSON.stringify(saved).includes(text))
      assert.deepEqual(saved, await inspectPeer(session))
      if (mode === 'task') {
        await main.remount(pending)
        await peer.hold('批准一次', approval)
        await peer.disconnect(approval)
        await peer.remount(`${has('远端任务 · 已提交')} && ${idle}`)
        await both(
          `${has('远端任务 · 已提交')} && ${has('本地执行已结束')} && ${idle}`,
        )
        assert.equal(
          await inspect(`!!${task}.querySelector('.expert-result b')`),
          false,
        )
        assert.equal(await inspect(has('专家已收到 <b>原文</b>')), true)
        await inspect(
          `Array.from(${task}.querySelectorAll('[data-disclosure-row]')).find(e=>e.textContent.includes('原任务与回执')).click()`,
        )
        const [binding] = readExpertTaskBindings(path)
        assert(binding)
        await main.until(has(binding.taskId))
        const detail = await inspect(`${task}.textContent`)
        assert(typeof detail === 'string')
        for (const hidden of [
          send.key,
          'remote-message',
          'fixture-tenant',
          'remote-context',
          'remote-task',
          binding.messageId,
        ])
          assert(!detail.includes(hidden))
        await main.hold('核对原任务', read)
        await main.disconnect(read)
        await main.until(`${has('远端任务 · 已提交')} && ${idle}`)
        await checkRemoteProgress(main, peer, send)
        await checkUpgrade(main, peer, send)
      } else if (mode === 'message') {
        await main.click('批准一次')
        await checkAnswer(main, peer, send)
      } else if (mode === 'reject') {
        await main.click('拒绝')
        await both(
          `${has('已拒绝')} && ${button('移除本地记录')}?.disabled===false && ${idle}`,
        )
      } else if (mode === 'stop') {
        await peer.click('停止本地执行')
        await both(`${has('本地执行已取消')} && ${idle}`)
      } else {
        await main.click('批准一次')
        await both(
          `${has('首次执行回执未确认')} && ${button('移除本地记录')}?.disabled===false && ${idle}`,
        )
        await main.click('核对首次执行回执')
        await main.remount(`${has('首次执行回执未确认')} && ${idle}`)
      }
      assert.equal(
        send.requests.length,
        before + Number(mode === 'task' || mode === 'lost'),
      )
      await main.click('移除本地记录', false)
      if (mode === 'lost' || mode === 'message' || mode === 'task') {
        const checkbox = `${task}.querySelector('.admission-dismiss-confirmation input')`
        await main.until(
          `${checkbox}?.checked===false && ${button('确认移除')}?.disabled===true`,
        )
        await inspect(`${checkbox}.click()`)
        await main.until(`${button('确认移除')}?.disabled===false`)
        await main.click('确认移除')
      }
      await both(
        `!${task} && !${root}.querySelector('.expert-result') && ${idle}`,
      )
      assert.equal(await inspect(session), null)
    }
    const frames = [
      ...(await checkRequests(inspect)),
      ...(await checkRequests(inspectPeer)),
    ]
    const params = (method: string) =>
      frames.filter((f) => f.method === method).map((f) => f.params)
    assert.equal(params('expert/turn/thread/create').length, 5)
    assert.equal(params('agent/discovery/refresh').length, 1)
    assert.deepEqual(
      params('agent/expert/enabled/set').map(({ expertId, enabled }) => ({
        expertId,
        enabled,
      })),
      [{ expertId: 'support', enabled: false }],
    )
    assert.equal(params(approval).length, 4)
    assert.equal(params(interrupt).length, 1)
    assert(params(admission).length > 0)
    const starts = params(start).map((request) =>
      ExpertTurnStartParamsSchema.parse(request),
    )
    assert.equal(starts.length, 5)
    assert.deepEqual(starts.map((v) => v.expertId).sort(), [
      'reports',
      'reports',
      'reports',
      'reports',
      'support',
    ])
    assert.equal(new Set(starts.map((v) => v.threadId)).size, 5)
    assert.equal(new Set(starts.map((v) => v.clientRequestId)).size, 5)
    const refreshes = params(query).map((v) =>
      ExpertTaskRefreshParamsSchema.parse(v),
    )
    assert.equal(refreshes.length, 3)
    assert.equal(new Set(refreshes.map((v) => v.taskId)).size, 1)
    assert.equal(new Set(refreshes.map((v) => v.expectedVersion)).size, 3)
    assert(refreshes.some((v) => v.expectedVersion === 0))
    const cancellations = params(cancel).map((v) =>
      ExpertTaskCancelParamsSchema.parse(v),
    )
    const decisions = params(cancelApproval).map((v) =>
      ExpertTaskCancelApprovalParamsSchema.parse(v),
    )
    assert.equal(cancellations.length, 2)
    assert.equal(decisions.length, 2)
    assert.deepEqual(decisions.map((v) => v.approval.decision).sort(), [
      'approve_once',
      'reject',
    ])
    assert.equal(new Set(decisions.map((v) => v.approval.invocationId)).size, 2)
    assert.equal(
      new Set([...refreshes, ...cancellations].map((v) => v.expectedVersion))
        .size,
      5,
    )
    for (const v of [...cancellations, ...decisions])
      assert.equal(v.taskId, refreshes[0]?.taskId)
    assert(params(snapshot).length >= 3)
    for (const value of params(snapshot)) {
      const target = ExpertTaskTargetSchema.parse(value)
      assert.equal(target.taskId, refreshes[0]?.taskId)
    }
    for (const value of [
      ...params(snapshot),
      ...refreshes,
      ...cancellations,
      ...decisions,
      ...params(approval),
      ...params(interrupt),
      ...params(admission),
      ...params(read),
    ]) {
      const source = starts.find((v) => v.threadId === value.threadId)
      assert(source && source.text === text)
      assert.equal(value.clientRequestId, source.clientRequestId)
      assert.equal(value.expertId, source.expertId)
      assert.equal(value.expertRevision, source.expertRevision)
      assert.equal(value.textDigest, expertTextDigest(text))
      assert(!Object.hasOwn(value, 'text'))
    }
    for (const value of params(read)) ExpertTurnTargetSchema.parse(value)
    assert.deepEqual(
      send.requests.map((v) => v.params.message.parts),
      [[{ text }], [{ text }]],
    )
    assert(send.recorded(path))
    const bindings = readExpertTaskBindings(path)
    assert.equal(bindings.length, 3)
    const [message] = send.support.requests
    assert(message && message.method === 'SendMessage')
    assert.deepEqual(message.params.message.parts, [{ text }])
    assert.equal(message.params.message.messageId, bindings[2]?.messageId)
    assert.equal(message.params.tenant, 'fixture-tenant')
    using db = new Database(path, { readonly: true })
    assert.deepEqual(
      db.query('SELECT count(*) AS turns FROM harness_turns').get(),
      { turns: 10 },
    )
    console.log(
      'Signed expert turn PASS: two panels, six slots, two renderers, Message and Task, admission and approval recovery, local stop, reject, unknown delivery, three SendMessage, three GetTask, two cancel admissions, one CancelTask, retained first and cancel receipts, real terminal recovery, catalog replacement and disable clear both panels',
    )
  } catch (error) {
    console.error('Signed expert counts', {
      sends: send.requests.length,
      messages: send.support.requests.length,
      reads: send.reads.length,
      cancels: send.cancels.length,
    })
    for (const view of [main, peer])
      console.error(
        await view.inspect(
          `({status:${task}?.querySelector('.expert-turn-heading')?.textContent,expired:!!${has('原专家版本或任务权限已失效')},calls:${calls}.slice(-18).map(f=>f.method),buttons:Array.from(${root}.querySelectorAll('button'),b=>[b.textContent,b.disabled]),sockets:globalThis.harnessWorkspaceSocketCount()})`,
        ),
      )
    throw error
  } finally {
    await Promise.all(
      [main, peer].map((view) =>
        view.inspect('globalThis.unmountHarnessProgress()'),
      ),
    )
  }
}
