import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import {
  ApprovalRespondResultSchema,
  matchesApprovalTarget,
  PendingApprovalSchema,
} from '@browseros/harness-protocol/app/approval'
import { tasksRoot as root, taskButton } from './sidebar-jobs'
import { confirmPlugin } from './sidebar-plugins'
import { mountSignedProgress } from './sidebar-progress'
import {
  closeServices,
  serviceCalls,
  serviceCount,
  services,
  serviceToggle,
  verifySignedCapacity,
} from './sidebar-service-catalog'
import { type HistoryTestPanel, ledger, page } from './sidebar-thread-history'

const title = 'Outline title PR16E55'
const heading = 'Outline heading PR16E55 财务提纲 📑'
export const outlineProbeDocument = `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${heading}</h1><p>private-ax-body-55</p><p>&lt;h1&gt;private-fake-title&lt;/h1&gt;</p><h2>&lt;script&gt;alert(55)&lt;/script&gt;</h2>`
const summary = 'browser/turn/result/read'
const result = 'browser/turn/outline/read'
const start = 'browser/turn/start'
const submit = taskButton('提取页面提纲')
const selector = `${root}.querySelector('.browser-turn-submit select')`
const showing = `${root}.querySelector('.browser-outline')?.textContent.includes('${heading}')`
const idle = 'harnessWorkspaceSocketCount()===0'
const progress = `${root}.querySelector('.browser-turn-progress')`

async function openResult(p: HistoryTestPanel) {
  await p.until(`!!${taskButton('查看提纲')}`)
  await p.press('查看提纲')
  await p.until(showing)
  assert.equal(
    await p.inspect(
      `${root}.querySelector('.browser-outline').textContent.includes('${title}')&&${root}.querySelector('.browser-outline').textContent.includes('<script>')&&!${root}.querySelector('.browser-outline script')`,
    ),
    true,
  )
}
async function openHistory(p: HistoryTestPanel, history: boolean) {
  await p.inspect('showSignedHistory()')
  await p.until(
    `${root}.querySelectorAll('.thread-directory li button').length===2`,
  )
  await p.choose(0)
  const row = `${root}.querySelector('.thread-turn')`
  if (history) {
    await p.until(`!!${taskButton('查看历史对话')}`)
    await p.press('查看历史对话')
    await p.until(
      `!!${root}.querySelector('.history-messages article .thread-turn')`,
    )
  }
  const locate = history ? '定位快照内执行' : '定位最近执行'
  await p.until(`!!${taskButton(locate)}`)
  await p.press(locate)
  await p.until(`${row}?.dataset.turnState==='completed'`)
  await openResult(p)
}
async function choose(p: HistoryTestPanel, id: number) {
  await p.until(`!!${taskButton('网页摘要')}`)
  await p.press('网页摘要')
  await p.until(
    `Array.from(${selector}?.options??[]).some(v=>v.value==='${id}')`,
  )
  await p.inspect(
    `(()=>{const field=${selector};field.value='${id}';field.dispatchEvent(new Event('change',{bubbles:true}))})()`,
  )
  await p.press('查看提取插件')
}
/** 故障、恢复和卸载均使用同一注册 ID，期间由 Shell 持有审批和停止。 */
async function failProgressContribution(p: HistoryTestPanel) {
  const failed = `${root}.querySelectorAll('[data-failed-contribution]').length`
  const recovered = `${root}.querySelectorAll('[data-recovered-contribution]').length`
  await p.inspect("showHarnessContributions(true,'broken')")
  await p.until(
    `${failed}===1&&${recovered}===0&&!!${taskButton('批准一次')}&&!!${taskButton('取消本次提纲提取')}`,
  )
  return async () => {
    assert.equal(await p.inspect(failed), 1)
    await p.inspect("showHarnessContributions(true,'recovered')")
    await p.until(`${failed}===0&&${recovered}===1`)
    await p.inspect('showHarnessContributions(true)')
    await p.until(`${failed}===0&&${recovered}===0`)
  }
}

async function complete(p: HistoryTestPanel, path: string) {
  await p.until(`!!${taskButton('查看上次页面提纲')}`)
  await p.press('查看上次页面提纲')
  await p.until(
    `${root}.querySelector('.browser-turn-approval')?.textContent.includes('提取页面提纲')`,
  )
  const restore = await failProgressContribution(p)
  await p.press('批准一次')
  await p.until(`${progress}?.dataset.state==='completed'`)
  await p.until(idle)
  await verifyShellAction(p, path, 'approve_once')
  await restore()
  await openResult(p)
  await p.press('重新核对提纲')
  await p.until(`${showing}&&${serviceCount(result)}===2`)
  await p.inspect('harnessWorkspaceCardDisconnect()')
  await p.until(`${showing}&&${serviceCount(result)}===3`)
  await p.press('隐藏提纲')
  await p.until(idle)
  await openResult(p)
}
/** 原生目录和固定历史各持有两个订阅。第三份签名设置页不能驱逐任一现有面板。 */
async function verifyFullPanels(
  a: HistoryTestPanel,
  b: HistoryTestPanel,
  inspect: HistoryTestPanel['inspect'],
) {
  const settings = page(inspect)
  const read = serviceCount('plugins/settings/read')
  await mountSignedProgress(inspect, 'service-catalog')
  try {
    await settings.until(`!!${services}`)
    await inspect(serviceToggle)
    await settings.until(`!!${taskButton('重新连接', services)}&&${idle}`)
    assert.equal(
      await inspect(`${services}.textContent.includes('释放其他面板连接')`),
      true,
    )
    assert.equal(await inspect(read), 0)
    for (const panel of [a, b]) {
      assert.equal(
        await panel.inspect(`${showing}&&harnessWorkspaceSocketCount()===1`),
        true,
      )
    }
    await a.inspect('showHarnessContributions(true)')
    await a.until(idle)
    await settings.press('重新连接')
    await settings.until(
      `harnessWorkspaceSocketCount()===1&&${serviceCount('service/catalog/watch')}===1&&!!${taskButton('可信插件', services)}`,
    )
    await settings.press('可信插件')
    await settings.until(
      `!!${services}.querySelector('[data-plugin="browseros.page-outline"][data-phase="disabled"]')`,
    )
    assert.equal(await inspect(read), 1)
    assert.equal(await inspect(serviceCount('plugins/enabled/set')), 0)
    assert.equal(
      await b.inspect(`${showing}&&harnessWorkspaceSocketCount()===1`),
      true,
    )
    console.log(
      'Signed settings capacity PASS',
      await verifySignedCapacity(settings),
    )
  } finally {
    await closeServices([settings])
  }
  // 重新挂载只恢复原执行的展开意图，不能再点一次新入口覆盖恢复路径。
  const before = Number(await a.inspect(serviceCount(result)))
  await a.inspect('showSignedHistory()')
  await a.until(
    `${showing}&&!!${taskButton('隐藏提纲')}&&${serviceCount(result)}===${before + 1}&&harnessWorkspaceSocketCount()===1`,
  )
  assert.equal(await a.inspect(serviceCount(start)), 1)
}

export async function verifySignedBrowserPlugin(
  left: (js: string, gesture?: boolean) => Promise<unknown>,
  right: (js: string) => Promise<unknown>,
  path: string,
  tabId: number,
  navigate: () => Promise<void>,
  revoke: 'guard' | (() => Promise<unknown>),
  settings: HistoryTestPanel['inspect'],
) {
  const a = page(left),
    b = page(right)
  await Promise.all([mountSignedProgress(left), mountSignedProgress(right)])
  let step = '加载两面板'
  try {
    await right('showSignedServices()')
    await b.until(`!!${services}`)
    await right(serviceToggle)
    await b.until(`!!${taskButton('可信插件')}`)
    await b.press('可信插件')
    if (revoke === 'guard') {
      step = '拒绝、导航、停用与显式停止'
      await verifyBlocked(a, b, left, tabId, navigate, path)
      return
    }
    step = '选择提取插件'
    await choose(a, tabId)
    await a.until(`${submit}?.disabled===false`)
    assert.equal(await left('harnessSidebarGrants.length'), 0)
    assert.equal(await left(serviceCount(start)), 0)
    step = '非手势拒绝'
    await left(`${submit}.click()`)
    await a.until(`${root}.textContent.includes('提交未成功')`)
    assert.equal(await left(serviceCount('browser/turn/thread/create')), 0)
    await a.press('网页摘要')
    await choose(a, tabId)
    await a.until(`${submit}?.disabled===false`)
    step = '手势授权和原任务'
    await left(`harnessWorkspaceCardHoldNextResponse('${start}')`)
    await left(
      `(()=>{const button=${submit};button.click();button.click()})()`,
      true,
    )
    await a.until(
      `harnessSidebarGrants.length===2&&harnessSidebarGrants[1].tabId===${tabId}&&!!harnessSidebarGrants[1].grantId`,
    )
    await a.until(`${serviceCount('browser/turn/thread/create')}===1`)
    await a.until(`${serviceCount(start)}===1`)
    await a.until(`harnessWorkspaceCardHasHeldResponse('${start}')`)
    step = '回执丢失和原请求核对'
    await left('harnessWorkspaceCardDisconnect()')
    await a.release(start)
    await a.until(
      `${root}.textContent.includes('接纳未确认')&&!!${taskButton('核对页面提纲 #1')}`,
    )
    await a.press('核对页面提纲 #1')
    await a.until(`${serviceCount('browser/turn/admission')}===1`)
    await a.until(`${root}.textContent.includes('已接纳')`)
    step = '原审批、AX 和结果重连'
    await complete(a, path)
    assert.equal(await left(serviceCount(start)), 1)
    assert.equal(await left(serviceCount('approval/respond')), 1)
    const finished = ledger(path)
    assert(finished)
    assert.equal(finished.turns, 2)
    assert.equal(finished.tools, 2)
    assert.equal(finished.models, 4)
    step = '停用与原证据'
    await (await confirmPlugin(b, '停用'))()
    await b.until(
      `!!${services}.querySelector('[data-plugin="browseros.page-outline"][data-phase="disabled"]')`,
    )
    await navigate()
    await a.press('重新核对提纲')
    await a.until(showing)
    await a.press('隐藏提纲')
    await a.until(idle)
    await choose(a, tabId)
    await a.until(`${root}.textContent.includes('暂无可用插件')`)
    assert.equal(await left(`!!${submit}`), false)
    await a.press('网页摘要')
    await a.until(idle)
    step = '原生目录与历史重新展开'
    await right('showHarnessContributions(true)')
    await b.until(idle)
    await openHistory(a, false)
    await openHistory(b, true)
    for (const p of [a, b]) {
      await p.press('隐藏提纲')
      await openResult(p)
      assert.equal(await p.inspect(serviceCount(summary)), 0)
      assert.equal(await p.inspect('harnessWorkspaceSocketCount()'), 1)
    }
    step = '双面板满额和签名设置页显式重连'
    await verifyFullPanels(a, b, settings)
    step = '双面板撤权'
    await revoke()
    for (const p of [a, b]) {
      await p.until(
        `!${root}.querySelector('.browser-outline')?.textContent.includes('${heading}') && ${root}.textContent.includes('原提纲暂不可用')`,
      )
      assert.equal(
        await p.inspect(
          `chrome.storage.session.get(null).then(data=>!JSON.stringify(data).includes('${heading}'))`,
        ),
        true,
      )
      const capacity = await verifySignedCapacity(p)
      assert.equal(capacity.maxSubscriptions, 2)
      console.log('Signed page_outline PASS', capacity)
    }
    assert.deepEqual(ledger(path), finished)
  } catch (error) {
    console.error('提纲验收步骤', step)
    for (const p of [a, b])
      console.error(
        await p.inspect(
          `[Array.from(${root}?.querySelectorAll('button')??[],b=>b.textContent).slice(-22),harnessWorkspaceCardCalls.map(v=>v.method).slice(-15),harnessWorkspaceSocketCount()]`,
        ),
      )
    throw error
  } finally {
    await closeServices([a, b])
  }
}

/** 按页面原请求回查持久审批和操作，不从终态总数反推审批决定。 */
async function verifyShellAction(
  panel: HistoryTestPanel,
  path: string,
  action: 'approve_once' | 'reject' | 'interrupt',
) {
  const latest = (method: string) =>
    `${serviceCalls}.findLast(x=>x.method===${JSON.stringify(method)}).params`
  // 仅取测试所需的身份。grantId、输入和连接票不出签名文档。
  const [thread, request] = (await panel.inspect(
    `((p)=>[p.threadId,p.clientRequestId])(${latest(start)})`,
  )) as [string, string]
  using db = new Database(path, { readonly: true })
  const rows = db
    .query<
      {
        turnId: string
        acceptedSeq: number
        status: string
        invocationId: string
        approvalId: string
        request_json: string
        decision_json: string | null
        closed: string | null
        consumption_id: string | null
      },
      [string, string]
    >(`SELECT t.turn_id AS turnId, t.accepted_seq AS acceptedSeq, t.status,
    i.invocation_id AS invocationId, a.approval_id AS approvalId,
    a.request_json, a.decision_json, a.closed, a.consumption_id
    FROM harness_turns t
    JOIN harness_tool_invocations i USING (profile_id,thread_id,turn_id)
    JOIN harness_tool_approvals a USING (invocation_id)
    WHERE t.thread_id=? AND t.client_request_id=?`)
    .all(thread, request)
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert(row)
  const { turnId, acceptedSeq, approvalId, invocationId } = row
  const target = { threadId: thread, turnId, approvalId, invocationId }
  const original = PendingApprovalSchema.parse(JSON.parse(row.request_json))
  assert(matchesApprovalTarget(original, target))
  const decisions = db
    .query(`SELECT seq FROM harness_events WHERE thread_id=?
    AND json_extract(event_json, '$.type')='approval/decided'`)
    .all(thread)
  if (action === 'interrupt') {
    assert.deepEqual(await panel.inspect(latest('browser/turn/interrupt')), {
      threadId: thread,
      turnId,
      acceptedSeq,
    })
    assert.equal(row.status, 'cancelled')
    assert.equal(row.closed, 'cancelled')
    assert.equal(row.decision_json, null)
    assert.equal(row.consumption_id, null)
    assert.deepEqual(decisions, [])
    return
  }
  assert.deepEqual(await panel.inspect(latest('approval/respond')), {
    ...target,
    decision: action,
  })
  assert.equal(row.status, 'completed')
  assert(row.decision_json)
  const receipt = ApprovalRespondResultSchema.parse(
    JSON.parse(row.decision_json),
  )
  assert(matchesApprovalTarget(receipt, target))
  assert.equal(receipt.decision, action)
  assert.equal(row.consumption_id !== null, action === 'approve_once')
  assert(receipt.decidedSeq > acceptedSeq)
  assert.deepEqual(decisions, [{ seq: receipt.decidedSeq }])
}

async function verifyBlocked(
  a: HistoryTestPanel,
  b: HistoryTestPanel,
  left: (js: string, gesture?: boolean) => Promise<unknown>,
  tabId: number,
  navigate: () => Promise<void>,
  path: string,
) {
  for (const [i, reason] of ['denied', 'navigated', 'disabled'].entries()) {
    await choose(a, tabId)
    await a.until(`${submit}?.disabled===false`)
    await left(`${submit}.click()`, true)
    await a.until(
      `harnessSidebarGrants.length===${i + 1}&&!!harnessSidebarGrants.at(-1).grantId`,
    )
    await a.until(`${serviceCount(start)}===${i + 1}`)
    await a.until(
      `${root}.textContent.includes('可在上方查看进度')&&!!${taskButton('查看上次页面提纲')}`,
    )
    await a.press('查看上次页面提纲')
    await a.until(
      `!!${taskButton('批准一次')}&&!!${taskButton('取消本次提纲提取')}`,
    )
    const restore = await failProgressContribution(a)
    if (reason === 'denied') {
      await a.press('拒绝')
      await a.until(`${progress}?.dataset.state==='completed'`)
      await a.press('查看提纲')
      await a.until(`${root}.textContent.includes('未产生可核验的提纲')`)
      await a.press('隐藏提纲')
    } else {
      if (reason === 'navigated') await navigate()
      else {
        await (await confirmPlugin(b, '停用'))()
        await b.until(
          `!!${services}.querySelector('[data-plugin="browseros.page-outline"][data-phase="disabled"]')`,
        )
      }
      await a.press('批准一次')
      await a.until(`${root}.textContent.includes('原审批已处理或已失效')`)
      await a.press('取消本次提纲提取')
      await a.until(`${progress}?.dataset.state==='cancelled'`)
    }
    await verifyShellAction(
      a,
      path,
      reason === 'denied' ? 'reject' : 'interrupt',
    )
    await restore()
    assert.equal(await left(serviceCount(start)), i + 1)
    await a.until(idle)
    await left(
      `${progress}.querySelector('button[aria-label="收起页面提纲进度"]').click()`,
    )
    assert.equal(await left(serviceCount('approval/respond')), 1)
    assert.equal(await left(serviceCount('browser/turn/interrupt')), i)
  }
  for (const p of [a, b])
    console.log(
      'Signed blocked page_outline PASS (Shell actions during slot failure and same-id recovery)',
      await verifySignedCapacity(p),
    )
}
export function verifyOutlineLedger(
  path: string,
  logs: string,
  guard: boolean,
) {
  using db = new Database(path, { readonly: true })
  const rows = db
    .query<{ id: string; json: string; claimed: number }, []>(
      `SELECT invocation_id id,snapshot_json AS json,dispatch_claimed AS claimed FROM harness_tool_invocations ORDER BY json_extract(snapshot_json,'$.tool.toolName')`,
    )
    .all()
  if (guard) {
    assert.match(logs, /Harness Native AX grant revoked/)
    assert(!logs.includes('Harness Native AX entered invocation='))
    assert.equal(rows.length, 3)
    assert(
      rows.every(
        (r) =>
          !r.claimed && JSON.parse(r.json).tool.toolName === 'delegate_agent',
      ),
    )
    assert.deepEqual(
      db.query('SELECT status FROM harness_turns ORDER BY status').all(),
      [
        { status: 'cancelled' },
        { status: 'cancelled' },
        { status: 'completed' },
      ],
    )
    assert.equal(db.query('SELECT * FROM harness_delegations').all().length, 0)
    return
  }
  assert.equal(rows.length, 2)
  const ax = rows[1]
  assert(ax)
  assert.deepEqual(
    [...logs.matchAll(/Harness Native AX entered invocation=([^\s]+)/g)].map(
      (match) => match[1],
    ),
    [ax.id],
  )
  assert.match(logs, /Harness Native AX grant revoked/)
  assert.deepEqual(
    rows.map((r) => [
      JSON.parse(r.json).tool.toolName,
      JSON.parse(r.json).status,
      r.claimed,
    ]),
    [
      ['delegate_agent', 'succeeded', 1],
      ['page_outline', 'succeeded', 1],
    ],
  )
  const output = JSON.parse(ax.json).output
  assert.equal(output.value.schemaVersion, 1)
  assert(
    output.value.outline.includes(heading) &&
      output.value.outline.includes(title),
  )
  assert(output.value.outline.includes('<script>alert(55)</script>'))
  assert(!ax.json.includes('private-ax-body-55'))
  assert(!ax.json.includes('private-fake-title'))
}
