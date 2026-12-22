import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { mountSignedProgress, progressControls } from './sidebar-progress'
import { verifyThreadTranscript } from './sidebar-thread-transcript'

type Inspect = (expression: string) => Promise<unknown>
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const rows = `${root}.querySelectorAll('.thread-directory li button')`
const details = `${root}.querySelector('.thread-details')`
const calls = 'globalThis.harnessWorkspaceCardCalls'
const saved = "sessionStorage.getItem('browseros.harness.thread-selection.v1')"
const idle = 'globalThis.harnessWorkspaceSocketCount()===0'
const watch = 'thread/list/watch'
const watching = `globalThis.harnessWorkspaceSocketCount()===1 && ${root}.querySelector('.thread-directory[aria-busy=false] .thread-directory-status')?.textContent.includes('自动更新')`
const list = 'thread/list'
const read = 'thread/read'

export function ledger(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<
      Record<'threads' | 'events' | 'turns' | 'tools' | 'models', number>,
      []
    >(`SELECT
    (SELECT count(*) FROM harness_threads) AS threads,
    (SELECT count(*) FROM harness_events) AS events,
    (SELECT count(*) FROM harness_turns) AS turns,
    (SELECT count(*) FROM harness_tool_invocations) AS tools,
    (SELECT count(*) FROM harness_model_attempts) AS models`)
    .get()
}

export type HistoryTestPanel = ReturnType<typeof page>
export function page(inspect: Inspect) {
  const { until, click, release } = progressControls(inspect)
  const ready = (length: number) =>
    until(`${rows}.length===${length} && ${watching}`)
  const selected = (id: string) =>
    until(
      `${details}?.textContent.includes(${JSON.stringify(id)}) && ${watching}`,
    )
  const choose = (index: number) => inspect(`${rows}[${index}].click()`)
  const press = (text: string) => click(text, false)
  async function open(count = 16) {
    await until(`${root}?.textContent.includes('打开历史')`)
    await press('打开历史')
    await ready(count)
  }
  async function close() {
    await inspect(`${root}.querySelector('[title="关闭历史对话记录"]').click()`)
    await until(`!${root}.querySelector('[role=dialog]') && ${idle}`)
  }
  async function hold(method: string, operation: () => Promise<unknown>) {
    await inspect(`harnessWorkspaceCardHoldNextResponse('${method}');void 0`)
    await operation()
    await until(`harnessWorkspaceCardHasHeldResponse('${method}')`)
  }
  async function filter(value: string) {
    await inspect(`(()=>{
      const input=${root}.querySelector('input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)})
      input.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
  }
  async function frames(methods: string[]) {
    const records = (await inspect(
      `${calls}.splice(0).map(({method,params})=>({method,...(method.startsWith('thread/') && {params})}))`,
    )) as { method: string; params?: Record<string, unknown> }[]
    assert.deepEqual(
      records.map((r) => r.method),
      methods.flatMap((method) =>
        method === watch ? ['initialize', 'initialized', watch] : [method],
      ),
    )
    const callsOnly = methods.filter((m) => m !== watch)
    for (const entry of records)
      if (entry.method === watch) assert.deepEqual(entry.params, {})
    const payloads = records.flatMap((r) =>
      r.params && r.method !== watch ? [r.params] : [],
    )
    for (const [index, params] of payloads.entries()) {
      if (callsOnly[index] === list) {
        assert.deepEqual(params, {
          limit: 16,
          archived: params.archived,
          ...('cursor' in params && { cursor: params.cursor }),
        })
        assert.equal(typeof params.archived, 'boolean')
      } else if (callsOnly[index] === 'thread/turn/read') {
        assert.deepEqual(Object.keys(params).sort(), [
          'threadId',
          'throughSeq',
          'turnId',
        ])
        assert.equal(typeof params.turnId, 'string')
        assert(Number.isSafeInteger(params.throughSeq))
      } else assert.deepEqual(params, { threadId: params.threadId })
    }
    return payloads
  }
  return {
    inspect,
    until,
    ready,
    selected,
    choose,
    press,
    open,
    close,
    hold,
    release,
    filter,
    frames,
  }
}

/** 一份真实 SQLite，两个同 Profile 的签名文档。探针只延迟交付，签名、分页和授权均走正式路径。 */
export async function verifySignedThreadHistory(
  sidebar: Inspect,
  peer: Inspect,
  path: string,
  originalId: string,
  transcript = false,
) {
  const before = ledger(path)
  assert.deepEqual(before, {
    threads: 23,
    events: transcript ? 47 : 23,
    turns: transcript ? 2 : 0,
    tools: 0,
    models: 0,
  })
  const a = page(sidebar),
    b = page(peer)
  const windowId = 'chrome.windows.getCurrent().then(w=>w.id)'
  const leftWindow = await sidebar(windowId)
  const rightWindow = await peer(windowId)
  assert.equal(typeof leftWindow, 'number')
  assert.equal(typeof rightWindow, 'number')
  assert.notEqual(leftWindow, rightWindow)
  await mountSignedProgress(sidebar, 'thread-history')
  await mountSignedProgress(peer, 'thread-history')
  try {
    await Promise.all([a.open(), b.open()])
    for (const panel of [a, b]) {
      assert.deepEqual(await panel.frames([watch, list]), [
        { limit: 16, archived: false },
      ])
      assert.deepEqual(
        await panel.inspect(
          `Array.from(${rows},e=>e.firstElementChild.textContent)`,
        ),
        Array.from(
          { length: 16 },
          (_, i) => `原生会话 ${String(i + 1).padStart(2, '0')}`,
        ),
      )
    }
    if (transcript) {
      await verifyThreadTranscript(a, b)
      assert.deepEqual(ledger(path), before)
      console.log(
        'Signed thread transcript PASS: seven projected items, two sidebars, fixed read window, disconnect and remount, no new executions',
      )
      return
    }
    await a.filter('会话 12')
    await a.ready(1)
    await a.filter('')
    await a.ready(16)
    await a.frames([])
    // 两个面板同时读取。断线换票后放弃原目录游标，重新从首页构建到用户请求的深度。
    await Promise.all([
      a.hold(list, () => a.press('加载更多')),
      b.hold(read, () => b.choose(1)),
    ])
    await b.release(read)
    await b.selected('root-02')
    await sidebar('harnessWorkspaceCardDisconnect()')
    await a.ready(18)
    await a.release(list)
    const pages = await a.frames([list, watch, list, list])
    assert.equal(typeof pages[0]?.cursor, 'string')
    assert.deepEqual(pages[1], { limit: 16, archived: false })
    assert.equal(typeof pages[2]?.cursor, 'string')
    assert.deepEqual(await b.frames([read]), [{ threadId: 'root-02' }])
    assert.equal(await sidebar(saved), null)
    await a.hold(read, () => a.choose(17))
    await sidebar('harnessWorkspaceCardDisconnect()')
    await a.selected(originalId)
    await a.release(read)
    const reselected = await a.frames([read, watch, list, list, read])
    assert.deepEqual(reselected[0], { threadId: originalId })
    assert.deepEqual(reselected[1], { limit: 16, archived: false })
    assert.equal(typeof reselected[2]?.cursor, 'string')
    assert.deepEqual(reselected[3], { threadId: originalId })
    assert.equal(
      await sidebar(`${saved}.includes('Native Host SQLite')`),
      false,
    )
    await b.selected('root-02')
    for (let i = 0; i < 3; i++) {
      await a.close()
      await a.open()
      await a.selected(originalId)
      assert.deepEqual(await a.frames([watch, list, read]), [
        { limit: 16, archived: false },
        { threadId: originalId },
      ])
    }
    await a.hold(read, () => a.choose(0))
    await a.choose(2)
    await a.selected('root-03')
    await a.release(read)
    await a.selected('root-03')
    await a.frames([read, read])
    await a.press('已归档')
    await a.ready(1)
    assert.equal(await sidebar(`${details}===null`), true)
    assert.equal(await sidebar(saved), null)
    await a.choose(0)
    await a.selected('归档样本')
    assert.deepEqual(await a.frames([list, read]), [
      { limit: 16, archived: true },
      { threadId: 'archive' },
    ])
    await a.press('旧版对话')
    await a.until(`${root}.textContent.includes('旧版独立入口') && !${details}`)
    await a.frames([])
    await a.press('原生会话')
    await a.selected('归档样本')
    await a.frames([watch, list, read])
    await b.selected('root-02')
    await b.frames([])
    // 缓存侧栏的离开与返回只重新核对定位，不让后台页面保留原生数据。
    await peer(
      "window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))",
    )
    await b.until(`!${details} && ${rows}.length===0 && ${idle}`)
    await peer(
      "window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))",
    )
    await b.selected('root-02')
    await b.frames([watch, list, read])
    // 模拟上一次页面会话保存了另一身份。允许新握手，禁止发送旧游标、Thread 或自动选择。
    await b.close()
    await peer(`(()=>{
      const locator=JSON.parse(${saved})
      locator.scope.profileId='foreign-profile'
      sessionStorage.setItem('browseros.harness.thread-selection.v1',JSON.stringify(locator))
    })()`)
    await b.press('打开历史')
    await b.until(`${root}.textContent.includes('身份已变化') && ${idle}`)
    assert.equal(await peer(saved), null)
    assert.equal(await peer(`${rows}.length`), 0)
    assert.deepEqual(await peer(`${calls}.splice(0).map(r=>r.method)`), [
      'initialize',
      'initialized',
    ])
    await b.press('刷新')
    await b.ready(16)
    await b.frames([watch, list])
    assert.equal(await peer(`${details}===null`), true)
    await a.selected('归档样本')
    await a.hold(list, () => a.press('最近'))
    await a.close()
    await a.release(list)
    await a.open()
    await a.frames([list, watch, list])
    await Promise.all([a.close(), b.close()])
    assert.deepEqual(ledger(path), before)
    console.log(
      'Signed thread history PASS: two native sidebars in separate windows, root-only pagination, selection, reconnect, remount, no Turn or new facts',
    )
  } finally {
    for (const panel of [a, b]) {
      await panel.inspect('unmountHarnessProgress()')
      await panel.until(idle)
    }
  }
}

/** 真实 Browser 根任务已接纳，受控模型在两个签名面板就绪后才返回委派提议。 */
export async function verifyLiveThreadHistory(
  left: Inspect,
  right: Inspect,
  threadId: string,
  releaseProposal: () => void,
) {
  const panels = [page(left), page(right)]
  const view = `${root}.querySelector('.thread-history')`
  const live = `${view}?.textContent.includes('自动更新') && harnessWorkspaceSocketCount()===1`
  const approval = `${view}?.querySelector('[data-item-kind="approval"]')!=null`
  const water = `JSON.parse(${saved}).historyThroughSeq`
  await Promise.all(
    panels.map((p) => mountSignedProgress(p.inspect, 'thread-history')),
  )
  try {
    const before = await Promise.all(
      panels.map(async (panel) => {
        await panel.open(2)
        await panel.choose(0)
        await panel.selected(threadId)
        assert.equal(
          await panel.inspect(`${details}.textContent.includes('有活动任务')`),
          true,
        )
        await panel.until(
          `${root}.querySelector('.thread-turn[data-turn-state]')!=null`,
        )
        const calls = await panel.frames([
          watch,
          list,
          read,
          'thread/turn/read',
        ])
        assert.equal(calls.at(-1)?.threadId, threadId)
        await panel.press('查看历史对话')
        await panel.until(
          `${live} && ${view}.querySelector('[data-item-kind="user_message"]')!=null`,
        )
        assert.equal(await panel.inspect(approval), false)
        return Number(await panel.inspect(water))
      }),
    )
    await right("harnessWorkspaceCardHoldNextResponse('thread/read')")
    releaseProposal()
    const [a, b] = panels
    assert(a && b)
    await b.until("harnessWorkspaceCardHasHeldResponse('thread/read')")
    await a.until(`${live} && ${approval}`)
    assert.equal(await right(approval), false)
    assert.equal(await right(water), before[1])
    await right('harnessWorkspaceCardDisconnect()')
    await b.until(`${live} && ${approval}`)
    await b.release(read)
    const after = await Promise.all(
      panels.map(async (panel, index) => {
        const { inspect } = panel
        const hints = (await inspect('harnessHistoryHints')) as string[]
        assert(hints.length && hints.every((value) => value === 'changed'))
        const calls = (await inspect('harnessWorkspaceCardCalls')) as {
          method: string
          params?: Record<string, unknown>
        }[]
        const generations = index + 1
        for (const kind of ['initialize', 'initialized', 'history/watch'])
          assert.equal(
            calls.filter((call) => call.method === kind).length,
            generations,
          )
        for (const { method, params } of calls) {
          if (method === 'initialize' || method === 'initialized') continue
          assert(
            [
              'history/watch',
              'thread/read',
              'history/read',
              'thread/turn/read',
            ].includes(method),
            method,
          )
          assert.equal(params?.threadId, threadId)
        }
        const seq = Number(await inspect(water))
        assert(seq > Number(before[index]))
        const windows = calls
          .filter((call) => call.method === 'history/read')
          .map((call) => call.params?.throughSeq)
        assert.equal(windows[0], before[index])
        assert.equal(windows.at(-1), seq)
        assert.equal(
          await inspect(
            `${view}.querySelectorAll('[data-item-kind="approval"]').length`,
          ),
          1,
        )
        await panel.close()
        return seq
      }),
    )
    assert.equal(after[0], after[1])
    console.log(
      'Signed live thread history PASS: two panels, independent hints, approval projected, interrupted confirmation recovered, read-only sockets released',
    )
  } finally {
    releaseProposal()
    for (const panel of panels) {
      await panel.inspect('unmountHarnessProgress()')
      await panel.until(idle)
    }
  }
}
