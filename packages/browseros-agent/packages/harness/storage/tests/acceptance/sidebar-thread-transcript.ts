import assert from 'node:assert/strict'
import type { HistoryTestPanel } from './sidebar-thread-history'

const root = "document.querySelector('#harness-sidebar-progress-probe')"
const body = `${root}.querySelector('.thread-history')`
const rows = `${body}?.querySelectorAll('article')`
const idle = 'globalThis.harnessWorkspaceSocketCount()===0'
const saved = "sessionStorage.getItem('browseros.harness.thread-selection.v1')"
const history = 'history/read'
const watch = 'history/watch'
const watching =
  'globalThis.harnessWorkspaceSocketCount()===1 && ' +
  body +
  "?.textContent.includes('自动更新')"
const choose = '查看历史对话'

function transcript(panel: HistoryTestPanel) {
  const { until, inspect } = panel
  async function ready(count: number, id: string) {
    await until(
      `${rows}?.length===${count} && ${body}.textContent.includes('提问 ${id}') && ${watching}`,
    )
    assert.equal(
      await inspect(
        `${body}.querySelectorAll('img,script,a,iframe,form,input').length`,
      ),
      0,
    )
    assert.equal(
      await inspect(`${body}.textContent.includes('最后一条回复 ${id}')`),
      count === 9,
    )
    assert.equal(
      await inspect(`${body}.textContent.includes('只读快照 13')`),
      true,
    )
  }
  async function requests(methods: string[], id: string) {
    const calls = (await inspect(
      'harnessWorkspaceCardCalls.splice(0).map(({method,params})=>({method,params}))',
    )) as { method: string; params?: Record<string, unknown> }[]
    const expected = methods.flatMap((method) => {
      if (method === history) return ['thread/read', history]
      if (method === watch)
        return ['initialize', 'initialized', watch, 'thread/read', history]
      if (method === 'thread/list')
        return ['initialize', 'initialized', 'thread/list/watch', method]
      return [method]
    })
    assert.deepEqual(
      calls.map((call) => call.method),
      expected,
    )
    const pages = []
    for (const { method, params } of calls) {
      if (method === 'thread/read') assert.deepEqual(params, { threadId: id })
      if (method === 'thread/list/watch') assert.deepEqual(params, {})
      if (method === 'thread/list')
        assert.deepEqual(params, { archived: false, limit: 16 })
      if (method === watch)
        assert.deepEqual(params, { threadId: id, throughSeq: 13 })
      if (method === history) {
        assert(params)
        assert.deepEqual(params, {
          threadId: id,
          throughSeq: 13,
          limit: 8,
          ...('cursor' in params && { cursor: params.cursor }),
        })
        pages.push(params)
      }
    }
    return pages
  }
  async function remount(id: string) {
    await panel.close()
    assert.equal(await inspect(`${body}===null`), true)
    await panel.press('打开历史')
    await ready(8, id)
    const restored = await requests(['thread/list', 'thread/read', watch], id)
    assert.equal(restored[0]?.cursor, undefined)
  }
  return { ready, requests, remount }
}

/** 没有活动槽或本页选择时，从已安装的历史快照显式定位，不能访问其他执行或推进游标。 */
async function locateInstalledTurn(panel: HistoryTestPanel) {
  const { inspect, press, until } = panel
  const row = `${body}.querySelector('.thread-turn')`
  await press('定位快照内执行')
  await until(
    `${row}?.querySelector('.thread-turn-info')?.textContent.includes('执行时长')`,
  )
  assert.equal(await inspect(`${row}.dataset.turnId`), 'turn-root-01')
  assert.equal(await inspect(`${row}.dataset.turnState`), 'completed')
  await press('查找更早执行')
  await until(`${body}.textContent.includes('此范围暂无可见执行')`)
  assert.deepEqual(await inspect('harnessWorkspaceCardCalls.splice(0)'), [
    {
      method: 'thread/turn/locate',
      params: { threadId: 'root-01', throughSeq: 13 },
    },
    {
      method: 'thread/turn/read',
      params: { threadId: 'root-01', turnId: 'turn-root-01', throughSeq: 2 },
    },
    {
      method: 'thread/turn/locate',
      params: { threadId: 'root-01', throughSeq: 1 },
    },
  ])
  assert.equal(await inspect(`${rows}.length`), 8)
  assert.equal(await inspect(`JSON.parse(${saved}).historyThroughSeq`), 13)
  await inspect(`${row}.querySelector('[data-disclosure-row]').click()`)
  await until(`!${body}.querySelector('.thread-turn-info')`)
}

async function verifyRecords(panel: HistoryTestPanel) {
  const { inspect } = panel
  const kinds = await inspect(`Array.from(${rows},item=>item.dataset.itemKind)`)
  assert.deepEqual(kinds, [
    'user_message',
    'assistant_message',
    'tool_call',
    'approval',
    'context_compaction',
    'expert_task_reference',
    'artifact_reference',
    'user_message',
  ])
  assert.equal(
    await inspect(`${body}.textContent.includes('公开压缩说明')`),
    false,
  )
  await inspect(
    `${body}.querySelectorAll('.history-record [data-disclosure-row]').forEach(e=>e.click())`,
  )
  await panel.until(`${body}.textContent.includes('公开压缩说明')`)
  const text = String(await inspect(`${body}.textContent`))
  for (const part of [
    '第一条助手公开回复',
    '公开调用说明',
    '历史审批原因',
    '已取消',
    '公开压缩说明',
    '历史专家任务',
    'revision-1',
    '<img src=x',
    '<script>alert(1)</script>',
  ])
    assert(text.includes(part), part)
  assert.equal(
    await inspect(`${body}.querySelectorAll('img,script,a,iframe').length`),
    0,
  )
  assert.deepEqual(
    await inspect(
      `Array.from(${body}.querySelectorAll('button'),e=>e.textContent)`,
    ),
    ['返回目录', '刷新', '定位快照内执行', '加载更多记录'],
  )
  assert.equal(await inspect('harnessWorkspaceCardCalls.length'), 0)
  const locator = String(await inspect(saved))
  for (const fragment of [
    '提问',
    '助手',
    '公开',
    'cursor',
    '标题',
    '原生会话',
    'token',
    'ticket',
  ])
    assert(!locator.includes(fragment))
  assert.equal(JSON.parse(locator).historyThroughSeq, 13)
  // 8 个同轮 Item 只有一个执行入口。展开只读取一次，收起不触发续页或其他查询。
  const row = `${body}.querySelector('.thread-turn [data-disclosure-row]')`
  assert.equal(
    await inspect(`${body}.querySelectorAll('.thread-turn').length`),
    1,
  )
  await inspect(`${row}.click()`)
  await panel.until(
    `${body}.querySelector('.thread-turn-info')?.textContent.includes('执行时长')`,
  )
  assert.equal(
    await inspect(`${body}.querySelector('.thread-turn').dataset.turnState`),
    'completed',
  )
  await inspect(`${row}.click()`)
  await panel.until(`!${body}.querySelector('.thread-turn-info')`)
  assert.deepEqual(await inspect('harnessWorkspaceCardCalls.splice(0)'), [
    {
      method: 'thread/turn/read',
      params: { threadId: 'root-01', turnId: 'turn-root-01', throughSeq: 13 },
    },
  ])
  assert.equal(await inspect(`JSON.parse(${saved}).historyThroughSeq`), 13)
}

export async function verifyThreadTranscript(
  a: HistoryTestPanel,
  b: HistoryTestPanel,
) {
  const left = transcript(a)
  const right = transcript(b)
  await Promise.all([a.choose(0), b.choose(1)])
  await Promise.all([a.selected('root-01'), b.selected('root-02')])
  await a.frames(['thread/read'])
  await b.frames(['thread/read'])
  // 两个文档分别占一条连接，同时冻结首屏。断开一侧，另一侧不替它请求。
  await Promise.all([
    a.hold(history, () => a.press(choose)),
    b.hold(history, () => b.press(choose)),
  ])
  await b.release(history)
  await right.ready(8, 'root-02')
  await a.inspect('harnessWorkspaceCardDisconnect()')
  await left.ready(8, 'root-01')
  await a.release(history)
  const attempts = await left.requests([watch, watch], 'root-01')
  assert.deepEqual(attempts[0], attempts[1])
  await right.requests([watch], 'root-02')
  await verifyRecords(a)
  await locateInstalledTurn(a)
  await a.hold(history, () => a.press('加载更多记录'))
  await a.inspect('harnessWorkspaceCardDisconnect()')
  await left.ready(9, 'root-01')
  await a.release(history)
  const pages = await left.requests([history, watch], 'root-01')
  assert.equal(typeof pages[0]?.cursor, 'string')
  assert.deepEqual(pages[0], pages[1])
  await right.ready(8, 'root-02')
  await right.requests([], 'root-02')
  await a.press('刷新')
  await left.ready(8, 'root-01')
  await left.requests([history], 'root-01')
  for (let i = 0; i < 3; i++) await left.remount('root-01')

  // 撤下仍在等续页的视图，切换原会话，迟到响应不能替换新视图。
  await a.hold(history, () => a.press('加载更多记录'))
  await a.press('返回目录')
  await a.selected('root-01')
  await left.requests([history, 'thread/list', 'thread/read'], 'root-01')
  await a.choose(1)
  await a.selected('root-02')
  await a.press(choose)
  await left.ready(8, 'root-02')
  await a.release(history)
  await left.requests(['thread/read', watch], 'root-02')
  assert.equal(
    await a.inspect(`${body}.textContent.includes('root-01')`),
    false,
  )

  await b.press('旧版对话')
  await b.until(
    `${body}===null && ${root}.textContent.includes('旧版独立入口') && ${idle}`,
  )
  await right.requests([], 'root-02')
  await b.press('原生会话')
  await right.ready(8, 'root-02')
  await right.requests(['thread/list', 'thread/read', watch], 'root-02')
  await b.press('返回目录')
  await b.selected('root-02')
  await b.choose(2)
  await b.selected('root-03')
  await b.press(choose)
  await b
    .until(`${body}?.textContent.includes('此快照暂无对话记录') && ${watching}`)
    .catch(async (cause) => {
      const evidence = await b.inspect(
        `({methods:harnessWorkspaceCardCalls.map(r=>r.method),sockets:harnessWorkspaceSocketCount(),history:!!${body},issue:${root}.querySelector('[role=alert]')?.textContent})`,
      )
      throw new Error(`空历史页未就绪 ${JSON.stringify(evidence)}`, { cause })
    })
  assert.deepEqual(
    await b.inspect('harnessWorkspaceCardCalls.splice(0).map(c=>c.method)'),
    [
      'initialize',
      'initialized',
      'thread/list/watch',
      'thread/list',
      'thread/read',
      'thread/read',
      'initialize',
      'initialized',
      watch,
      'thread/read',
      history,
    ],
  )
  await a.close()
  await a.inspect(
    `(()=>{const loc=JSON.parse(${saved});loc.scope.subjectId='other';sessionStorage.setItem('browseros.harness.thread-selection.v1',JSON.stringify(loc))})()`,
  )
  await a.press('打开历史')
  await a.until(`${root}.textContent.includes('身份已变化') && ${idle}`)
  assert.equal(await a.inspect(saved), null)
  assert.deepEqual(
    await a.inspect('harnessWorkspaceCardCalls.splice(0).map(c=>c.method)'),
    ['initialize', 'initialized'],
  )
  await Promise.all([a.close(), b.close()])
}
