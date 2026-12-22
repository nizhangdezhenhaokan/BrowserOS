import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  type TurnStartResult,
  TurnStartResultSchema,
} from '@browseros/harness-protocol/app/turn'
import { WORKSPACE_READ_PREVIEW_BYTES } from '@browseros/harness-protocol/app/workspace-read'
import { mountSignedProgress } from './sidebar-progress'
import { type HistoryTestPanel, page } from './sidebar-thread-history'

type Fixture = {
  root: string
  filename: string
  contents: string
  mode: string
}
type Inspect = HistoryTestPanel['inspect']
const root = "document.querySelector('#harness-sidebar-progress-probe')"
const row = `${root}.querySelector('.thread-turn')`
const box = `${row}?.querySelector('.workspace-read-preview')`
const online = 'harnessWorkspaceSocketCount()===1'
const controls = `${row}?.querySelector('.workspace-task-interrupt')`
const available = `${online} && ${controls}?.textContent.includes('取消本次读取')`
const calls = 'harnessWorkspaceCardCalls'
const pending =
  "chrome.storage.session.get('harness.workspace.pending-interrupt').then(x=>x['harness.workspace.pending-interrupt']?.entries??[])"
const cancelled = `${online} && ${row}?.dataset.turnState==='cancelled'`
const current = `${online} && ${box}?.getAttribute('aria-busy')==='false' && !${box}.hidden`
const cancel = 'turn/interrupt'
const result = 'workspace/read/result'
const granted = 'workspace/read/grant/watch'
const release = 'workspace/read/grant/unwatch'
const count = (method: string) =>
  `${calls}.filter(f=>f.method==='${method}').length`

async function open(
  panel: HistoryTestPanel,
  receipt: TurnStartResult,
  fixed: boolean,
  active: boolean,
) {
  await panel.open(2)
  await panel.choose(0)
  await panel.selected(receipt.threadId)
  if (!active) await panel.press('定位最近执行')
  else {
    await panel.until(`${row}?.dataset.turnState==='running'`)
    await panel.inspect(`${row}.querySelector('[data-disclosure-row]').click()`)
  }
  await panel.until(active ? available : `${online} && !!${box}`)
  if (fixed) {
    await panel.press('查看历史对话')
    await panel.until(`!!${root}.querySelector('.thread-history')`)
  }
  await panel.until(active ? available : `${online} && !!${box}`)
  assert.equal(await panel.inspect(`${row}.dataset.turnId`), receipt.turnId)
}

async function previews(
  panels: readonly [HistoryTestPanel, HistoryTestPanel],
  workspace: Fixture,
  workspaceId: string,
) {
  const [a, b] = panels
  const bytes = Buffer.from(workspace.contents)
  const text = new TextDecoder().decode(
    bytes.subarray(0, WORKSPACE_READ_PREVIEW_BYTES),
    { stream: true },
  )
  const expected = text || '空文件'
  const show = async (p: HistoryTestPanel) => {
    await p.until(
      `${current} && ${box}.textContent.includes(${JSON.stringify(expected)})`,
    )
    assert.equal(
      await p.inspect(`!!${box}.querySelector('em,script,img')`),
      false,
    )
    if (bytes.length > Buffer.byteLength(text))
      assert.equal(
        await p.inspect(
          `${box}.textContent.includes('已省略 ${bytes.length - Buffer.byteLength(text)} 字节')`,
        ),
        true,
      )
  }
  for (const p of panels) {
    await p.press('查看结果')
    await show(p)
    assert.equal(await p.inspect(count(granted)), 1)
    await p.press('隐藏结果')
    await p.until(`${online} && ${count(release)}===1 && ${box}.hidden`)
    await p.press('查看结果')
    await show(p)
  }
  await a.inspect('harnessWorkspaceCardDisconnect()')
  await a.until(`${count(granted)}>=3`)
  await show(a)
  await b.close()
  await b.press('打开历史')
  await show(b)
  // 一页保持在线，另一页从没有最近执行定位的固定正文直接查原接纳。
  await b.close()
  await b.inspect(
    "sessionStorage.removeItem('browseros.harness.thread-selection.v1')",
  )
  await b.open(2)
  await b.choose(0)
  await b.until(`${root}.textContent.includes('查看历史对话')`)
  const before = await b.inspect(count('thread/turn/locate'))
  await b.press('查看历史对话')
  await b.until(
    `${root}.querySelector('.thread-history')?.textContent.includes('定位快照内执行')`,
  )
  assert.equal(await b.inspect(count('thread/turn/locate')), before)
  await b.press('定位快照内执行')
  await b.until(`${online} && !!${box}`)
  assert.equal(
    await b.inspect(
      `${calls}.findLast(x=>x.method==='thread/turn/locate').params.throughSeq===${calls}.findLast(x=>x.method==='history/read').params.throughSeq`,
    ),
    true,
  )
  await b.press('查看结果')
  await show(b)
  const connections = new Map(
    await Promise.all(
      panels.map(
        async (p) => [p, await p.inspect(count('initialize'))] as const,
      ),
    ),
  )
  if (workspace.mode === 'seeded-thread-replace') {
    await b.press('隐藏结果')
    await b.hold(result, () => b.press('查看结果'))
    await writeFile(
      join(dirname(workspace.root), 'workspace-replace.gate'),
      'replace',
    )
  } else {
    await a.inspect(
      `harnessWorkspaceCardDropNativeRevokeReceipt(${JSON.stringify(workspaceId)})`,
    )
  }
  for (const p of panels) {
    await p.until(`${current} && ${box}.textContent.includes('暂时无法预览')`)
    if (p === b && workspace.mode === 'seeded-thread-replace')
      await b.release(result)
    assert.equal(
      await p.inspect(
        `${box}.textContent.includes(${JSON.stringify(expected)})`,
      ),
      false,
    )
    assert.equal(await p.inspect(count('initialize')), connections.get(p))
    const before = Number(await p.inspect(count(granted)))
    await p.press('重试读取')
    await p.until(
      `${count(granted)}>${before} && ${current} && ${box}.textContent.includes('暂时无法预览')`,
    )
    assert.equal(
      await p.inspect(
        `${box}.textContent.includes(${JSON.stringify(expected)})`,
      ),
      false,
    )
  }
}

async function interrupt(
  a: HistoryTestPanel,
  b: HistoryTestPanel,
  workspace: Fixture,
  gate: string,
) {
  const dropped = workspace.mode.endsWith('-request')
  if (dropped) {
    await a.inspect('harnessWorkspaceCardDropNextInterrupt()')
    await a.press('取消本次读取')
    await a.until(`${count(cancel)}===1`)
  } else if (workspace.mode.endsWith('-lost')) {
    await a.hold(cancel, () => a.press('取消本次读取'))
  } else {
    const key = "'session:harness.workspace.pending-interrupt'"
    await a.inspect(
      `new Promise((done,reject)=>navigator.locks.request(${key},()=>new Promise(release=>{globalThis.releaseTest=release;done()})).catch(reject))`,
    )
    try {
      await a.press('取消本次读取')
      await a.until(
        `navigator.locks.query().then(x=>x.pending.some(l=>l.name===${key}))`,
      )
      await b.press('取消本次读取')
      await b.until(
        `!${controls}?.getAttribute('aria-busy')||${controls}.getAttribute('aria-busy')==='false'`,
      )
    } finally {
      await a.inspect('releaseTest()')
    }
    await a.until(`${count(cancel)}===1`)
  }
  if (dropped || workspace.mode.endsWith('-lost')) {
    await a.inspect('harnessWorkspaceCardDisconnect()')
    if (!dropped) await a.release(cancel)
    await b.until(`${controls}?.textContent.includes('核对原任务状态')`)
    await b.close()
    await b.press('打开历史')
    await b.until(
      `${online} && ${controls}?.textContent.includes('核对原任务状态')`,
    )
    assert.equal(await b.inspect(count(cancel)), 0)
    await b.press('核对原任务状态')
    if (dropped) {
      await b.until(`${controls}?.textContent.includes('再次取消本次读取')`)
      assert.equal(await b.inspect(count(cancel)), 0)
      await b.press('再次取消本次读取')
    }
  }
  await a.until(`${pending}.then(list=>list.length===0)`)
  await rm(gate)
  await a.until(cancelled)
  await b.until(cancelled)
  assert.equal(await a.inspect(count(cancel)), 1)
  assert.equal(await b.inspect(count(cancel)), dropped ? 1 : 0)
}

const allowed = new Set([
  'initialize',
  'initialized',
  'thread/list/watch',
  'thread/list',
  'thread/read',
  'thread/turn/locate',
  'thread/turn/read',
  'history/watch',
  'history/read',
  'turn/read',
  'workspace/read/grant/current',
  granted,
  release,
  result,
  cancel,
])
export async function verifyThreadWorkspace(
  left: Inspect,
  right: Inspect,
  submit: () => Promise<unknown>,
  workspace: Fixture,
  path: string,
) {
  const panels = [page(left), page(right)] as const
  const [a, b] = panels
  const gate = join(dirname(workspace.root), 'workspace-dispatch.gate')
  const active = workspace.mode.startsWith('seeded-thread-cancel')
  await Promise.all(
    panels.map((p) => mountSignedProgress(p.inspect, 'thread-history')),
  )
  const raw = (await submit()) as { workspaceId: string; receipt: unknown }
  const receipt = TurnStartResultSchema.parse(raw.receipt)
  const { threadId, turnId } = receipt
  try {
    await Promise.all([
      open(a, receipt, false, active),
      open(b, receipt, true, active),
    ])
    if (active) await interrupt(a, b, workspace, gate)
    else {
      await writeFile(join(workspace.root, workspace.filename), '不得重新读取')
      await previews([a, b], workspace, raw.workspaceId)
    }
    for (const panel of panels) {
      await panel.close()
      const records = (await panel.inspect(calls)) as {
        method: string
        params: unknown
      }[]
      for (const frame of records) {
        assert(allowed.has(frame.method), frame.method)
        if ([result, cancel, 'turn/read'].includes(frame.method))
          assert.deepEqual(frame.params, { threadId, turnId })
        if (frame.method === granted)
          assert.deepEqual(frame.params, { releasable: true })
      }
      assert.equal(
        await panel.inspect(
          "chrome.storage.session.get('harness.workspace.recent-receipt').then(x=>Object.keys(x).length)",
        ),
        0,
      )
      await panel.inspect('unmountHarnessProgress()')
    }
    using db = new Database(path, { readonly: true })
    assert.deepEqual(
      db.query('SELECT turn_id,status FROM harness_turns').all(),
      [{ turn_id: turnId, status: active ? 'cancelled' : 'completed' }],
    )
    assert.deepEqual(db.query('SELECT * FROM harness_model_attempts').all(), [])
    console.log(
      `Signed workspace history PASS: ${workspace.mode}, two panels, original admission, no replay, clean release`,
    )
    return turnId
  } catch (error) {
    for (const p of panels)
      console.error(
        await p
          .inspect(
            `JSON.stringify({states:[${row}?.dataset.turnState,${box}?.hidden,${controls}?.textContent],calls:${calls}.map(c=>c.method),sockets:harnessWorkspaceSocketCount()})`,
          )
          .catch(() => null),
      )
    throw error
  } finally {
    if (active) await rm(gate, { force: true })
  }
}
