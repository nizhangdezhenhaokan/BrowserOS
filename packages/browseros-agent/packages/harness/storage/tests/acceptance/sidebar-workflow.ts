import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import type { WorkflowChoice } from '@browseros/harness-protocol/app/workflow'
import type { seedNativeWorkflow } from '../fixtures/native-workflow'
import {
  taskButton,
  taskConsent,
  taskInput,
  taskLive,
  tasksRoot,
} from './sidebar-jobs'
import { mountSignedProgress } from './sidebar-progress'
import {
  closeServices,
  type Inspect,
  serviceCount,
  verifySignedCapacity,
} from './sidebar-service-catalog'
import { type HistoryTestPanel, ledger, page } from './sidebar-thread-history'

const rows = `${tasksRoot}.querySelectorAll('[data-workflow]')`
const selected = `${tasksRoot}.querySelector('[data-workflow-detail]')`
const job = `${tasksRoot}.querySelector('[data-job-detail]')`
async function workflow(p: HistoryTestPanel) {
  await p.until(`${taskLive}&&!!${taskButton('工作流')}`)
  await p.press('工作流')
  await p.until(
    `${taskLive}&&${tasksRoot}.querySelector('select')?.options.length===8`,
  )
}
async function exact(p: HistoryTestPanel, id: string, status: string) {
  await p.until(
    `${selected}?.dataset.workflowDetail==='${id}'&&${selected}?.dataset.status==='${status}'`,
  )
}
async function submit(p: HistoryTestPanel, choice: WorkflowChoice) {
  await p.until(`${tasksRoot}.querySelector('select')?.disabled===false`)
  await p.inspect(
    `(()=>{const s=${tasksRoot}.querySelector('select');s.value='${choice}';s.dispatchEvent(new Event('change',{bubbles:true}))})()`,
  )
  await p.until(`${tasksRoot}.querySelector('select').value==='${choice}'`)
  await taskInput(p, '可信工作流样例', '启动工作流')
}
async function mixed(a: HistoryTestPanel, b: HistoryTestPanel) {
  await submit(a, 'measure-report')
  await b.until(`${rows}.length===2&&${rows}[0].dataset.status==='completed'`)
  const id = String(await b.inspect(`${rows}[0].dataset.workflow`))
  await exact(a, id, 'completed')
  await b.inspect(`${rows}[0].click()`)
  await exact(b, id, 'completed')
  await b.inspect(
    `${selected}.querySelectorAll('li[data-node] [role="button"]').forEach(e=>e.click())`,
  )
  await b.until(
    `${selected}.textContent.includes('依赖检查点')&&${selected}.textContent.includes('成功结算')`,
  )
  const diagnostics = `${selected}.querySelectorAll('li[data-node] .harness-inspection [data-disclosure-row]')`
  await b.until(`${diagnostics}.length===2`)
  await b.inspect(`${diagnostics}.forEach(e=>e.click())`)
  await b.until(
    `${selected}.querySelectorAll('[data-inspection=execution]').length===2&&${selected}.textContent.includes('实际用量')&&${selected}.textContent.includes('没有可核验的模型组装记录')`,
  )
  assert.equal(
    await b.inspect(`${selected}.textContent.includes('导出会话 JSONL')`),
    false,
  )
  return id
}
async function parent(a: HistoryTestPanel, b: HistoryTestPanel) {
  const generation = await a.inspect(serviceCount('jobs/watch'))
  await submit(a, 'queued-review')
  await a.until(`!!${taskButton('查看新建父任务')}`)
  await a.press('查看新建父任务')
  await a.until(
    `${job}?.dataset.status==='completed'&&!!${taskButton('查看原工作流')}`,
  )
  const parentId = await a.inspect(`${job}.dataset.jobDetail`)
  await b.until(`${rows}.length===3&&${rows}[0].dataset.status==='completed'`)
  const id = String(await b.inspect(`${rows}[0].dataset.workflow`))
  await a.press('查看原工作流')
  await exact(a, id, 'completed')
  await a.press('查看父任务')
  await a.until(`${job}?.dataset.jobDetail==='${parentId}'`)
  await a.press('查看原工作流')
  await exact(a, id, 'completed')
  assert.equal(await a.inspect(serviceCount('jobs/watch')), generation)
}
export function signedWorkflow(
  fixture: Awaited<ReturnType<typeof seedNativeWorkflow>>,
) {
  return async (left: Inspect, right: Inspect, path: string) => {
    const panels = [page(left), page(right)] as const
    const [a, b] = panels
    const gate = Promise.withResolvers<void>()
    fixture.model.hold(gate.promise)
    let stage = '双页启动'
    try {
      const before = ledger(path)
      await Promise.all(
        panels.map(async (p) => {
          await mountSignedProgress(p.inspect, 'task-center')
          await workflow(p)
          assert.equal(await p.inspect(serviceCount('jobs/watch')), 1)
        }),
      )
      assert.deepEqual(ledger(path), before)
      stage = '直接启动与原接纳丢帧'
      await left("harnessWorkspaceCardInterruptStart('receipt');void 0")
      await submit(a, 'summary-measure')
      const deadline = AbortSignal.timeout(15000)
      while (!fixture.model.received.length) {
        deadline.throwIfAborted()
        await Bun.sleep(10)
      }
      await b.until(`${rows}.length===1&&${rows}[0].dataset.status==='running'`)
      const first = String(await right(`${rows}[0].dataset.workflow`))
      await a.until(`${taskLive}&&!!${taskButton('核对原接纳')}`)
      await b.until(`${taskButton('核对原接纳')}?.disabled===false`)
      await b.press('核对原接纳')
      await exact(b, first, 'running')
      await a.until(`${rows}.length===1&&!${taskButton('核对原接纳')}`)
      await left(`${rows}[0].click()`)
      await exact(a, first, 'running')
      await b.until(`${selected}.textContent.includes('等待前序')`)
      stage = '取消回执丢帧与下游阻断'
      await right("harnessWorkspaceCardInterruptStart('receipt');void 0")
      await taskConsent(b, '取消工作流')
      await b.until(`${taskLive}&&!!${taskButton('核对原取消')}`)
      await a.until(`${taskButton('核对原取消')}?.disabled===false`)
      await exact(a, first, 'cancelled')
      await a.press('核对原取消')
      await b.until(`!${taskButton('核对原取消')}`)
      gate.resolve()
      fixture.model.hold(undefined)
      stage = '统计与解读'
      const second = await mixed(a, b)
      stage = '父任务关联'
      await parent(a, b)
      stage = '只读重挂'
      const settled = ledger(path)
      for (let i = 0; i < 2; i++) {
        await right('unmountHarnessProgress()')
        await b.until('harnessWorkspaceSocketCount()===0')
        await right('mountTasks()')
        await workflow(b)
        await exact(b, second, 'completed')
      }
      assert.deepEqual(ledger(path), settled)
      for (const p of panels) await verifySignedCapacity(p)
      assert.equal(await left(serviceCount('workflow/submit')), 3)
      assert.equal(await right(serviceCount('workflow/submit')), 0)
      assert.equal(await right(serviceCount('workflow/cancel')), 1)
      assert.equal(fixture.model.received.length, 4)
      assert.equal(fixture.model.rejected, 0)
      using db = new Database(path, { readonly: true })
      assert.deepEqual(
        db.query('SELECT count(*) n FROM harness_tool_invocations').get(),
        { n: 1 },
      )
      stage = '双页撤权'
      await fixture.update('workflow-v2')
      for (const p of panels)
        await p.until(
          `harnessWorkspaceSocketCount()===0&&${rows}.length===0&&!${selected}`,
        )
      console.log(
        'Signed Workflow dual panels PASS, 3 admissions, 1 cancellation, 1 ToolTask, 4 model attempts, no replay',
      )
    } catch (error) {
      using state = new Database(path, { readonly: true })
      console.error(
        'Signed Workflow stage',
        stage,
        state.query('SELECT status,seq FROM harness_jobs').all(),
      )
      for (const p of panels)
        console.error(
          'Workflows',
          await p
            .inspect(
              `[${rows}.length,${rows}[0]?.dataset.status,${selected}?.dataset.status,${serviceCount('workflow/read')},${serviceCount('workflow/cancel')},${serviceCount('jobs/watch')}]`,
            )
            .catch(() => null),
        )
      throw error
    } finally {
      gate.resolve()
      await closeServices([...panels])
    }
  }
}
