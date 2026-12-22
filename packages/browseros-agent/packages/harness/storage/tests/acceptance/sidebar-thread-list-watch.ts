import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { mountSignedProgress } from './sidebar-progress'
import { type HistoryTestPanel, page } from './sidebar-thread-history'

type Inspect = HistoryTestPanel['inspect']
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const idle = 'harnessWorkspaceSocketCount()===0'
const ids = `Array.from(${root}.querySelectorAll('.thread-directory li'),row=>row.dataset.chatAnchorKey)`
const list = 'thread/list'
const read = 'thread/read'
const watch = 'thread/list/watch'

function visible(path: string) {
  using db = new Database(path, { readonly: true })
  const rows = db
    .query<{ thread_id: string }, []>(
      `SELECT thread_id FROM harness_threads
     WHERE archived=0 AND origin_kind='root'
     AND profile_id=(SELECT profile_id FROM harness_threads WHERE thread_id='root-01')
     AND thread_id NOT IN ('internal-query','internal-control')
     ORDER BY updated_at DESC,thread_id COLLATE BINARY ASC`,
    )
    .all()
  return rows.map((row) => row.thread_id)
}

/** 两个签名文档各持一条连接，写入端只显式创建根目录夹具，不运行任务。 */
export async function verifyThreadListWatch(
  left: Inspect,
  right: Inspect,
  path: string,
  originalId: string,
) {
  const a = page(left),
    b = page(right)
  await Promise.all(
    [a, b].map((panel) => mountSignedProgress(panel.inspect, 'thread-history')),
  )
  const create = async (count: 1 | 2) => {
    const result = (await right(
      `harnessCreateDirectoryFixtures(${count})`,
    )) as { created: string[]; visible: string[] }
    const { created } = result
    assert.equal(new Set(created).size, count)
    assert.deepEqual(result.visible, visible(path).slice(0, 16))
    for (const id of created) assert(result.visible.includes(id))
    await b.until(idle)
    assert.deepEqual(
      await right('harnessWorkspaceCardCalls.splice(0).map(c=>c.method)'),
      [
        'initialize',
        'initialized',
        watch,
        ...Array.from({ length: count }, () => 'workspace/read/thread/create'),
        list,
      ],
    )
    return created
  }
  try {
    assert.equal(visible(path).length, 18)
    await a.open()
    await a.frames([watch, list])
    await a.press('加载更多')
    await a.ready(18)
    await a.choose(17)
    await a.selected(originalId)
    await a.frames([list, read])
    // 在新目录的首页交付之前再次提交。只有最后一轮的首页和后页可一起安装。
    let first: string[] = []
    await a.hold(list, async () => {
      first = await create(1)
    })
    const more = await create(2)
    await a.until('harnessThreadListHints.length>=2')
    assert.equal(await left(`${ids}.length`), 18)
    await a.release(list)
    await a.ready(21)
    await a.selected(originalId)
    assert.deepEqual(await left(ids), visible(path))
    for (const id of [...first, ...more]) assert(visible(path).includes(id))
    const hints = (await left('harnessThreadListHints')) as string[]
    assert(hints.every((h) => h === 'changed'))
    const calls = (await left('harnessWorkspaceCardCalls.splice(0)')) as {
      method: string
      params: Record<string, unknown>
    }[]
    assert(calls.every(({ method }) => [list, read].includes(method)))
    assert(
      calls.filter((c) => c.method === list && !c.params.cursor).length >= 2,
    )
    assert(calls.some((c) => c.method === list && c.params.cursor))
    const confirmations = calls.filter((c) => c.method === read)
    assert(
      confirmations.length &&
        confirmations.every((c) => c.params.threadId === originalId),
    )
    // 提交已经落盘，客户端还未安装替换页时断线。恢复须重建已读深度和原选择。
    await a.hold(list, () => create(1))
    await left('harnessWorkspaceCardDisconnect()')
    await a.ready(22)
    await a.release(list)
    await a.selected(originalId)
    assert.deepEqual(await left(ids), visible(path))
    const pages = await a.frames([list, watch, list, list, read])
    assert.equal(pages[1]?.cursor, undefined)
    assert.equal(typeof pages[2]?.cursor, 'string')
    const peerHints = (await right('harnessThreadListHints')) as string[]
    assert(
      peerHints.length >= 3 && peerHints.every((value) => value === 'changed'),
    )
    // 用满两条连接，确保选择、刷新和翻页不尝试取第三张票。
    await b.open()
    await b.frames([watch, list])
    await b.choose(1)
    const other = visible(path)[1]
    assert(other)
    await b.selected(other)
    await b.frames([read])
    await a.selected(originalId)
    for (const panel of [a, b]) {
      await panel.press('刷新')
      const count = panel === a ? 22 : 16
      await panel.ready(count)
      const pages = await panel.frames(
        panel === a ? [list, list, read] : [list, read],
      )
      assert.equal(pages[0]?.cursor, undefined)
      if (panel === a) assert.equal(typeof pages[1]?.cursor, 'string')
      assert.equal(await panel.inspect('harnessWorkspaceSocketCount()'), 1)
      assert.deepEqual(await panel.inspect(ids), visible(path).slice(0, count))
    }
    await a.selected(originalId)
    await b.selected(other)
    await Promise.all([a.close(), b.close()])
    using db = new Database(path, { readonly: true })
    assert.deepEqual(
      db
        .query(`SELECT (SELECT count(*) FROM harness_threads) AS threads,
     (SELECT count(*) FROM harness_events) AS events,
     (SELECT count(*) FROM harness_turns) AS turns,
     (SELECT count(*) FROM harness_tool_invocations) AS tools,
     (SELECT count(*) FROM harness_model_attempts) AS models`)
        .get(),
      { threads: 27, events: 27, turns: 0, tools: 0, models: 0 },
    )
    console.log(
      'Signed thread list watch PASS: new roots, overlapping commits, two pages, original selection, reconnect, two sockets and no Turns',
    )
  } finally {
    for (const panel of [a, b]) {
      await panel.inspect('unmountHarnessProgress()')
      await panel.until(idle)
    }
  }
}
