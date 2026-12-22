import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import {
  ChatTurnAdmissionParamsSchema,
  ChatTurnStartParamsSchema,
} from '@browseros/harness-protocol/app/chat-turn'
import { turnTextDigest } from '../../../core/src/runtime/text-digest'
import { chatAnswer } from '../fixtures/native-chat-provider'
import { mountSignedProgress } from './sidebar-progress'
import { verifySignedCapacity } from './sidebar-service-catalog'
import { type HistoryTestPanel, ledger, page } from './sidebar-thread-history'

type Inspect = HistoryTestPanel['inspect']
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const composer = `${root}.querySelector('.native-chat-composer')`
const field = `${composer}?.querySelector('textarea')`
const send = `${composer}?.querySelector('[aria-label="发送原生消息"]')`
const calls = 'globalThis.harnessWorkspaceCardCalls'
const live = `harnessWorkspaceSocketCount()===1 && ${root}.querySelector('.thread-history')?.textContent.includes('自动更新')`
const ready = `${live} && ${field} && !${field}.readOnly && !!${send}`
const start = 'chat/turn/start'
const check = 'chat/turn/admission'
const create = 'chat/turn/thread/create'
const pending = `${live} && ${composer}?.textContent.includes('核对原请求')`
const firstText = '  !echo @active\n原生第一条 🔔  '

export async function write(panel: HistoryTestPanel, text: string) {
  await panel.until(ready)
  await panel.inspect(`(()=>{
    const input=${field}
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(text)})
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  await panel.until(`${send}?.disabled===false`)
}
export async function reply(panel: HistoryTestPanel, index: number) {
  // 模型计量器冷启动和真实签名重握手独立限时。
  const limit = AbortSignal.timeout(18_000)
  for (;;) {
    if (
      await panel.inspect(
        `${live} && ${root}.querySelector('.history-messages')?.textContent.includes(${JSON.stringify(chatAnswer(index))})`,
      )
    )
      return
    limit.throwIfAborted()
    await Bun.sleep(40)
  }
}
async function submitWithIme(panel: HistoryTestPanel) {
  await write(panel, firstText)
  await panel.inspect(`(()=>{
    const input=${field}
    const key=options=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...options}))
    key({shiftKey:true})
    key({repeat:true})
    key({isComposing:true})
    input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
    key({})
    input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))
    key({})
  })()`)
  await Bun.sleep(24)
  assert.equal(
    await panel.inspect(`${calls}.filter(c=>c.method==='${start}').length`),
    0,
  )
  await panel.hold(start, () =>
    panel.inspect(`(()=>{
    ${field}.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
    ${send}?.click()
  })()`),
  )
}
async function recover(panel: HistoryTestPanel) {
  await panel.until(pending)
  await panel.close()
  await panel.press('打开历史')
  await panel.until(pending)
}
async function verifyFrames(a: HistoryTestPanel, b: HistoryTestPanel) {
  const records = (
    await Promise.all([a.inspect(calls), b.inspect(calls)])
  ).flat() as { method: string; params: unknown }[]
  const allowed = new Set([
    'initialize',
    'initialized',
    'thread/list',
    'thread/list/watch',
    'thread/read',
    'thread/turn/read',
    'thread/turn/locate',
    'history/read',
    'history/watch',
    create,
    start,
    check,
  ])
  for (const frame of records) assert(allowed.has(frame.method), frame.method)
  assert.equal(records.filter((item) => item.method === create).length, 1)
  const requests = records
    .filter((item) => item.method === start)
    .map((item) => ChatTurnStartParamsSchema.parse(item.params))
  const checks = records
    .filter((item) => item.method === check)
    .map((item) => ChatTurnAdmissionParamsSchema.parse(item.params))
  assert.equal(requests.length, 4)
  assert.equal(new Set(requests.map((r) => r.threadId)).size, 1)
  assert.equal(new Set(requests.map((r) => r.clientRequestId)).size, 4)
  assert.equal(checks.length, 3)
  // 两个未确认请求都只核对原定位。未写出的一次需在重新挂载后再次核对才能移除。
  assert.equal(new Set(checks.map((r) => r.clientRequestId)).size, 2)
  for (const [text, count] of [
    ['第二页继续', 1],
    ['不会到达模型', 2],
  ] as const) {
    const original = requests.find((row) => row.text === text)
    assert(original)
    assert.equal(
      checks.filter((row) => row.clientRequestId === original.clientRequestId)
        .length,
      count,
    )
  }
  for (const query of checks) {
    const request = requests.find(
      (r) => r.clientRequestId === query.clientRequestId,
    )
    assert(request)
    const { text, ...ref } = request
    assert.deepEqual(query, { ...ref, textDigest: turnTextDigest(text) })
  }
  const stored = await a.inspect(
    `chrome.storage.session.get(null).then(s=>JSON.stringify(Object.entries(s).filter(([k])=>k.startsWith('harness.chat.'))))`,
  )
  assert.equal(typeof stored, 'string')
  assert(!String(stored).includes('原生第一条'))
  assert(!String(stored).includes('重新输入'))
  assert(!String(stored).includes('第二页继续'))
}

export async function openChat(a: HistoryTestPanel, b: HistoryTestPanel) {
  const panels = [a, b]
  await Promise.all(panels.map((p) => p.open(1)))
  await a.press('新建原生对话')
  await a.until(ready)
  await b.ready(2)
  await b.choose(0)
  await b.until(`${root}.textContent.includes('打开普通对话')`)
  await b.press('打开普通对话')
  await b.until(ready)
}

export async function verifySignedChatSubmit(
  left: Inspect,
  right: Inspect,
  path: string,
) {
  const a = page(left),
    b = page(right)
  const panels = [a, b]
  await Promise.all(
    panels.map((p) => mountSignedProgress(p.inspect, 'thread-history')),
  )
  try {
    await openChat(a, b)
    assert.deepEqual(ledger(path), {
      threads: 3,
      events: 3,
      turns: 0,
      tools: 0,
      models: 0,
    })
    await write(b, '第二页继续')
    await submitWithIme(a)
    await b.until(pending)
    await b.press('核对原请求')
    await b.until(`${composer}.textContent.includes('另一个面板')`)
    await a.release(start)
    await Promise.all(panels.map((p) => reply(p, 1)))
    await a.until(`${ready} && ${field}.value===''`)
    await b.until(`${send}?.disabled===false && ${field}.value==='第二页继续'`)

    // 已写入接纳事务，发起页收到成功帧前断线。重挂和另一页核对都不得重发。
    await right("harnessWorkspaceCardInterruptStart('receipt');void 0")
    await b.press('发送')
    await b.until('!!harnessWorkspaceCardEvidence.receipt')
    await recover(b)
    await a.until(pending)
    await a.press('核对原请求')
    await Promise.all(panels.map((p) => reply(p, 2)))
    await b.until(ready)
    assert.equal(
      await right(`${root}.querySelectorAll('.history-messages b').length`),
      0,
    )
    const settled = ledger(path)
    // 这次在发送帧到达 Host 前丢失。查无原接纳不自动执行，仅用户确认后可释放。
    await write(a, '不会到达模型')
    await left("harnessWorkspaceCardInterruptStart('request');void 0")
    await a.press('发送')
    await recover(a)
    await a.press('核对原请求')
    await a.until(`${composer}.textContent.includes('尚未查到')`)
    await recover(a)
    assert.equal(
      await left(`${composer}.textContent.includes('移除登记')`),
      false,
    )
    assert.deepEqual(ledger(path), settled)
    await a.press('核对原请求')
    await a.until(`${composer}.textContent.includes('尚未查到')`)
    await a.press('移除登记')
    const checkbox = `${composer}.querySelector('input[type=checkbox]')`
    await a.until(`document.activeElement===${checkbox}`)
    await left(
      `${checkbox}.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})); void 0`,
    )
    await a.until(
      `document.activeElement===${composer}.querySelector('[data-dismiss-order]')`,
    )
    assert.deepEqual(ledger(path), settled)
    await a.press('移除登记')
    await a.until(
      `document.activeElement===${checkbox} && !${checkbox}.checked`,
    )
    await left(`${checkbox}.click()`)
    await a.press('确认移除')
    await Promise.all(panels.map((p) => p.until(ready)))
    assert.deepEqual(ledger(path), settled)
    await write(b, '明确重新输入后发送')
    await b.press('发送')
    await Promise.all(panels.map((p) => reply(p, 3)))
    for (const p of panels) {
      await p.close()
      await p.press('打开历史')
      await reply(p, 3)
      await p.until(ready)
    }
    await verifyFrames(a, b)
    const final = ledger(path)
    assert(final)
    assert.deepEqual(final, {
      ...final,
      threads: 3,
      turns: 3,
      tools: 0,
      models: 3,
    })
    using db = new Database(path, { readonly: true })
    assert.deepEqual(
      db.query('SELECT status FROM harness_turns').all(),
      Array(3).fill({ status: 'completed' }),
    )
    assert.deepEqual(
      db.query('SELECT count(*) AS n FROM harness_admissions').get(),
      { n: 3 },
    )
    console.log(
      'Signed native chat PASS: 2 live panels, IME, 3 admissions and replies, interrupted request and receipt, explicit verification, remount, zero tools',
    )
  } catch (error) {
    for (const p of panels)
      console.error(
        await p.inspect(
          `JSON.stringify({state:${root}?.innerText.slice(-480),methods:${calls}.map(c=>c.method).slice(-20),sockets:harnessWorkspaceSocketCount()})`,
        ),
      )
    throw error
  } finally {
    for (const p of panels) {
      await p.inspect('unmountHarnessProgress()')
      await p.until('harnessWorkspaceSocketCount()===0')
    }
  }
}

export async function verifySignedChatPresets(
  left: Inspect,
  right: Inspect,
  path: string,
) {
  const a = page(left),
    b = page(right)
  const panels = [a, b]
  await Promise.all(
    panels.map((p) => mountSignedProgress(p.inspect, 'thread-history')),
  )
  const box = `${composer}.querySelector('.native-preset-panel')`
  const alternate = 'native-chat-alternate'
  const main = 'native-chat'
  const button = (id: string) => `${box}.querySelector('[data-preset="${id}"]')`
  const actual = (id: string) =>
    `Array.from(${box}.querySelectorAll('p')).some(p=>p.textContent.includes('最近接纳') && p.textContent.includes('${id} · v1'))`
  async function reveal(p: HistoryTestPanel) {
    await p.until(`${ready} && !!${box}`)
    await p.inspect(
      `if(!${box}.hasAttribute('data-open'))${box}.firstElementChild.click()`,
    )
    await p.until(`${box}.querySelectorAll('[data-preset]').length===2`)
    const body = await p.inspect(`${box}.innerText`)
    assert(
      typeof body === 'string' &&
        !/127\.0\.0\.1|fixture-key|api_key|orchestrator/i.test(body),
    )
  }
  try {
    await openChat(a, b)
    await Promise.all(panels.map(reveal))
    await left(`${button(main)}.click()`)
    await right(`${button(alternate)}.click()`)
    await a.until(`${button(main)}.getAttribute('aria-pressed')==='true'`)
    await b.until(`${button(alternate)}.getAttribute('aria-pressed')==='true'`)
    assert.deepEqual(ledger(path), {
      threads: 3,
      events: 3,
      turns: 0,
      tools: 0,
      models: 0,
    })
    await write(a, '使用主路由')
    await a.press('发送')
    await Promise.all(
      panels.map(async (p) => {
        await reply(p, 1)
        await p.until(actual(main))
      }),
    )
    await b.until(`${button(alternate)}.getAttribute('aria-pressed')==='true'`)
    await write(b, '只在本轮切换路由')
    await right("harnessWorkspaceCardInterruptStart('receipt');void 0")
    await b.press('发送')
    await b.until('!!harnessWorkspaceCardEvidence.receipt')
    await recover(b)
    await a.until(pending)
    await a.press('核对原请求')
    await a.until(actual(alternate))
    await reveal(b)
    await b.until(actual(alternate))
    const frames = (
      await Promise.all(panels.map((p) => p.inspect(calls)))
    ).flat() as { method: string; params: unknown }[]
    for (const p of panels) await verifySignedCapacity(p)
    const requests = frames
      .filter((c) => c.method === start)
      .map((c) => ChatTurnStartParamsSchema.parse(c.params))
    assert.deepEqual(
      requests.map((p) => p.selection?.presetId),
      [main, alternate],
    )
    const verifies = frames
      .filter((c) => c.method === check)
      .map((c) => ChatTurnAdmissionParamsSchema.parse(c.params))
    assert(
      verifies.some(
        (r) => !r.includeConfiguration && r.selection?.presetId === alternate,
      ),
    )
    using db = new Database(path, { readonly: true })
    for (const request of requests) {
      const row = db
        .query<{ value: string }, [string]>(
          'SELECT admission_json value FROM harness_admissions WHERE client_request_id=?',
        )
        .get(request.clientRequestId)
      assert(row)
      const { configuration } = JSON.parse(row.value)
      assert.deepEqual(configuration.driver.model, request.selection?.model)
      assert.equal(configuration.preset.presetId, request.selection?.presetId)
    }
    await a.until(
      `${ready} && ${root}.querySelectorAll('.history-messages').length>0 && ${root}.querySelector('.history-messages').textContent.split('普通对话第1次回复').length===3`,
    )
    const final = ledger(path)
    assert(final)
    assert.deepEqual(final, {
      ...final,
      threads: 3,
      turns: 2,
      models: 2,
      tools: 0,
    })
    console.log(
      'Signed native presets PASS: two panels, distinct pinned routes, dropped receipt, original configuration, zero tools',
    )
  } catch (error) {
    for (const p of panels)
      console.error(
        await p.inspect(
          `JSON.stringify({body:${composer}?.innerText.slice(-384),methods:${calls}.slice(-12).map(c=>c.method),sockets:harnessWorkspaceSocketCount()})`,
        ),
      )
    throw error
  } finally {
    for (const p of panels) {
      await p.inspect('unmountHarnessProgress()')
      await p.until('harnessWorkspaceSocketCount()===0')
    }
  }
}
