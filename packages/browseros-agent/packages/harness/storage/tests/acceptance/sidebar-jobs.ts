import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import type { seedNativeJobs } from '../fixtures/native-jobs'
import { mountSignedProgress, verifyRiskEscape } from './sidebar-progress'
import {
  closeServices,
  type Inspect,
  serviceCount,
  verifySignedCapacity,
} from './sidebar-service-catalog'
import { type HistoryTestPanel, ledger, page } from './sidebar-thread-history'

export const tasksRoot =
  "document.querySelector('#harness-sidebar-progress-probe')"
const rows = `${tasksRoot}.querySelectorAll('[data-job]')`
const details = `${tasksRoot}.querySelector('[data-job-detail]')`
export const taskLive = `harnessWorkspaceSocketCount()===1 && ${tasksRoot}.textContent.includes('自动更新')`
export const taskButton = (name: string, root = tasksRoot) =>
  `Array.from(${root}.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(name)})`

export async function taskInput(
  p: HistoryTestPanel,
  text: string,
  button = '提交后台任务',
) {
  await p.until(
    `${taskLive} && ${tasksRoot}.querySelector('form input')?.disabled===false`,
  )
  await p.inspect(`(()=>{
 const input=${tasksRoot}.querySelector('form input')
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(text)})
 input.dispatchEvent(new Event('input',{bubbles:true}))
 })()`)
  await p.until(`${taskButton(button)}?.disabled===false`)
  await p.press(button)
}
export async function taskConsent(
  p: HistoryTestPanel,
  button = '取消后台任务',
) {
  await p.until(`${taskButton(button)}?.disabled===false`)
  await p.press(button)
  const dialog = `document.querySelector('[role=dialog][aria-label="${button}"]')`
  await p.until(`!!${dialog}`)
  await verifyRiskEscape(
    p.inspect,
    dialog,
    taskButton(button),
    button === '取消后台任务' ? 'jobs/cancel' : 'workflow/cancel',
  )
  await p.press(button)
  await p.until(`!!${dialog}`)
  const confirm = taskButton('确认取消', dialog)
  assert.equal(await p.inspect(`${confirm}.disabled`), true)
  await p.inspect(`${dialog}.querySelector('input[type=checkbox]').click()`)
  await p.until(`!${confirm}.disabled`)
  await p.inspect(`${confirm}.click()`)
}
export function signedJobs(
  fixture: Awaited<ReturnType<typeof seedNativeJobs>>,
) {
  return async (left: Inspect, right: Inspect, path: string) => {
    const panels = [page(left), page(right)] as const
    const [a, b] = panels
    const gate = Promise.withResolvers<void>()
    fixture.model.hold(gate.promise)
    let stage = '双页挂载'
    async function selected(p: HistoryTestPanel, id: string, state: string) {
      await p.until(
        `${details}?.dataset.jobDetail==='${id}'&&${details}?.dataset.status==='${state}'`,
      )
    }
    async function choose(p: HistoryTestPanel, index: number) {
      await p.inspect(`${rows}[${index}].click()`)
    }
    try {
      const before = ledger(path)
      await Promise.all(
        panels.map(async (p) => {
          await mountSignedProgress(p.inspect, 'task-center')
          await p.until(
            `${taskLive}&&${tasksRoot}.textContent.includes('还没有')`,
          )
        }),
      )
      assert.deepEqual(ledger(path), before)
      stage = '原提交丢帧'
      await left("harnessWorkspaceCardInterruptStart('receipt');void 0")
      await taskInput(a, '后台文本一')
      // 首次模型请求会在夹具进程同步初始化计量器。分别等待真实派发和两页投影。
      const deadline = AbortSignal.timeout(15000)
      while (!fixture.model.received.length) {
        deadline.throwIfAborted()
        await Bun.sleep(10)
      }

      await b.until(`${rows}.length===1&&${rows}[0].dataset.status==='running'`)
      const first = String(await right(`${rows}[0].dataset.job`))
      await a.until(`${taskLive}&&!!${taskButton('核对原接纳')}`)
      await b.until(`${taskButton('核对原接纳')}?.disabled===false`)
      await b.press('核对原接纳')
      await selected(b, first, 'running')
      await a.until(`${rows}.length===1&& !${taskButton('核对原接纳')}`)
      await choose(a, 0)
      await selected(a, first, 'running')
      stage = '第二条排队与取消丢回执'
      await taskInput(b, '后台文本二')
      await a.until(`${rows}.length===2&&${rows}[0].dataset.status==='queued'`)
      const second = String(await left(`${rows}[0].dataset.job`))
      await selected(b, second, 'queued')
      await right("harnessWorkspaceCardInterruptStart('receipt');void 0")
      await taskConsent(b)
      await b.until(
        `${taskLive}&&!!${taskButton('核对原取消')}&&${serviceCount('jobs/watch')}===2`,
      )
      await a.until(`${taskButton('核对原取消')}?.disabled===false`)
      await a.press('核对原取消')
      await selected(a, second, 'cancelled')
      assert.equal(await right(serviceCount('jobs/cancel')), 1)
      stage = '切回较早任务并停止原执行'
      await choose(a, 1)
      await selected(a, first, 'running')
      await taskConsent(a)
      await selected(a, first, 'cancelled')
      gate.resolve()
      fixture.model.hold(undefined)
      stage = '正常结算与重复挂载'
      await taskInput(a, '后台文本三')
      await b.until(
        `${rows}.length===3&&${rows}[0].dataset.status==='completed'`,
      )
      const third = String(await right(`${rows}[0].dataset.job`))
      await selected(a, third, 'completed')
      const after = ledger(path)
      const inspectJob = `${details}?.querySelector('.harness-inspection [data-disclosure-row]')`
      await a.until(`!!${inspectJob}`)
      await left(`${inspectJob}.click()`)
      await a.until(
        `${details}.querySelector('[data-inspection=execution]')?.textContent.includes('实际用量')`,
      )
      assert.equal(
        await left(`${details}.textContent.includes('导出会话 JSONL')`),
        false,
      )
      for (let i = 0; i < 2; i++) {
        await left('unmountHarnessProgress()')
        await a.until('harnessWorkspaceSocketCount()===0')
        await left('mountTasks()')
        await selected(a, third, 'completed')
      }
      assert.deepEqual(ledger(path), after)
      using db = new Database(path, { readonly: true })
      const states = db
        .query<{ status: string }, []>(
          'SELECT status FROM harness_jobs ORDER BY ordinal',
        )
        .all()
      assert.deepEqual(
        states.map((x) => x.status),
        ['cancelled', 'cancelled', 'completed'],
      )
      for (const panel of panels) await verifySignedCapacity(panel)
      assert.equal(await left(serviceCount('jobs/submit')), 2)
      assert.equal(await right(serviceCount('jobs/submit')), 1)
      assert.equal(await left(serviceCount('jobs/cancel')), 1)
      assert.equal(fixture.model.received.length, 2)
      assert.equal(fixture.model.rejected, 0)
      stage = '撤权'
      await fixture.update('revoked')
      for (const p of panels) {
        await p.until(
          `harnessWorkspaceSocketCount()===0&&${rows}.length===0&&!${details}`,
        )
      }
      console.log(
        'Signed Jobs dual panels PASS, 3 admissions, 2 cancellations, 2 model attempts, no replay',
      )
    } catch (error) {
      console.error('Signed Jobs stage', stage)
      // 失败只报告场景标签，避免把页面内容或消息参数写入日志。
      throw error
    } finally {
      gate.resolve()
      await closeServices([...panels])
    }
  }
}
