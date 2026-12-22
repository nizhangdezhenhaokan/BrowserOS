import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { sampleSkillText } from '../fixtures/native-skills'
import { taskButton } from './sidebar-jobs'
import {
  closeServices,
  type Inspect,
  mountServices,
  serviceCount,
  services,
  serviceToggle,
  verifySignedCapacity,
} from './sidebar-service-catalog'
import type { HistoryTestPanel } from './sidebar-thread-history'
import { ledger } from './sidebar-thread-history'

const row = `${services}.querySelector('[data-plugin="browseros.page-outline"]')`
const showing = (phase: string) =>
  `${row}?.dataset.phase===${JSON.stringify(phase)}&&harnessWorkspaceSocketCount()===1`
const reads = serviceCount('plugins/settings/read')
const writes = serviceCount('plugins/enabled/set')
/** 指定的清单缺失时保留独立服务，不能把拒绝误报为旧 Host。 */
export async function signedPluginDenied(
  left: Inspect,
  right: Inspect,
  path: string,
) {
  const before = ledger(path)
  const panels = await mountServices(left, right)
  const skills = `${services}.querySelectorAll('[data-skill]')`
  const plugin = `${services}.querySelector('[data-plugin-list]')`
  const denied = `${plugin}?.dataset.pluginList==='unavailable'`
  const skill = `${services}.querySelector('[data-skill=alpha]')`
  try {
    for (const panel of panels) {
      await panel.until(
        `${skills}.length===5&&harnessWorkspaceSocketCount()===1`,
      )
      assert.equal(await panel.inspect(reads), 0)
      await panel.press('可信插件')
      await panel.until(`${denied}&&${reads}===1`)
      await panel.press('核对插件目录')
      await panel.until(`${denied}&&${reads}===2`)
      assert.equal(
        await panel.inspect(`${plugin}.querySelectorAll('button').length`),
        1,
      )
      assert.equal(await panel.inspect(`!!${row}`), false)
      await panel.inspect(`${skill}.querySelector('button').click()`)
      await panel.until(
        `${skill}.querySelector('.native-skill-text')?.textContent.includes(${JSON.stringify(sampleSkillText)})`,
      )
      assert.equal(await panel.inspect(serviceCount('skill/read')), 1)
      assert.equal(await panel.inspect(denied), true)
      assert.equal(await panel.inspect(writes), 0)
      assert.equal(await panel.inspect(serviceCount('ui/presentation/set')), 0)
      console.log(
        'Signed plugin policy denial PASS',
        await verifySignedCapacity(panel),
      )
    }
    using db = new Database(path, { readonly: true })
    assert.deepEqual(
      db.query('SELECT * FROM harness_plugin_settings').all(),
      [],
    )
    assert.deepEqual(ledger(path), before)
  } finally {
    await closeServices(panels)
  }
}

export function signedPlugins(revoke: () => Promise<unknown>) {
  return async (left: Inspect, right: Inspect, path: string) => {
    const before = ledger(path)
    const panels = await mountServices(left, right)
    try {
      for (const panel of panels) {
        await panel.until(
          `${serviceCount('skill/list')}===1 && ${serviceCount('mcp/list')}===1`,
        )
        assert.equal(await panel.inspect(reads), 0)
        await panel.press('可信插件')
        await panel.until(showing('blocked'))
        assert.equal(
          await panel.inspect(`!!${row}.querySelector('button')`),
          false,
        )
        await panel.press('核对插件目录')
        await panel.until(`${showing('blocked')}&&${reads}===2`)
      }
      const [a] = panels
      await a.inspect('harnessWorkspaceCardDisconnect()')
      await a.until(
        `${showing('blocked')}&&${serviceCount('service/catalog/watch')}===2&&${reads}===3`,
      )
      await revoke()
      for (const panel of panels) {
        await panel.until(
          `!${row} && harnessWorkspaceSocketCount()===0 && harnessServiceHints.at(-1)==='unavailable'`,
        )
        assert.equal(await panel.inspect(writes), 0)
        console.log(
          'Signed plugin inventory PASS',
          await verifySignedCapacity(panel),
        )
      }
      assert.deepEqual(ledger(path), before)
    } finally {
      await closeServices(panels)
    }
  }
}

const dialog = `document.querySelector('[data-harness-risk]')`
export async function confirmPlugin(
  p: HistoryTestPanel,
  action: '启用' | '停用',
  target = row,
) {
  const button = taskButton(`${action}插件`, target)
  await p.until(`!!${target}&&!!${button}&&!${button}.disabled`)
  await p.inspect(`${button}.click()`)
  const consent = taskButton(`确认${action}`, dialog)
  await p.until(
    `!!${dialog}&&${consent}?.disabled&&${dialog}.textContent.includes('版本')`,
  )
  await p.inspect(`${dialog}.querySelector('input[type=checkbox]').click()`)
  await p.until(`!${consent}.disabled`)
  return () => p.inspect(`if(${dialog})${consent}?.click()`)
}
export function signedPluginLifecycle(revoke: () => Promise<unknown>) {
  return async (left: Inspect, right: Inspect, path: string) => {
    const before = ledger(path)
    const panels = await mountServices(left, right)
    const pending = `!!${taskButton('核对插件回执', services)}`
    const on = `${showing('active')}&&${row}.textContent.includes('page_outline')`
    const method = 'plugins/enabled/set'
    try {
      for (const p of panels) {
        await p.press('可信插件')
        await p.until(showing('disabled'))
      }
      const confirm = await Promise.all(
        panels.map((p) => confirmPlugin(p, '启用')),
      )
      await Promise.all(
        panels.map((p) =>
          p.inspect(`harnessWorkspaceCardHoldNextResponse('${method}')`),
        ),
      )
      await Promise.all(confirm.map((click) => click()))
      for (const p of panels) await p.until(`${on}&&${pending}`)
      assert.equal(Number(await left(writes)) + Number(await right(writes)), 1)
      const [a, b] = (await left(writes))
        ? panels
        : ([panels[1], panels[0]] as const)
      await a.until(`harnessWorkspaceCardHasHeldResponse('${method}')`)
      assert.equal(
        await b.inspect(`harnessWorkspaceCardStopHolding('${method}')`),
        true,
      )
      await a.inspect('harnessWorkspaceCardDisconnect()')
      await a.until(
        `${on}&&${pending}&&${serviceCount('service/catalog/watch')}===2`,
      )
      await b.press('核对插件回执')
      for (const p of panels) await p.until(`${on}&&! (${pending})`)
      assert.equal(await b.inspect(serviceCount('plugins/mutation/read')), 1)
      assert.equal(await a.inspect(writes), 1)
      assert.equal(await b.inspect(writes), 0)
      await a.release(method)
      await (await confirmPlugin(b, '停用'))()
      for (const p of panels)
        await p.until(
          `${showing('disabled')}&&!(${pending})&&!${row}.textContent.includes('page_outline')`,
        )
      for (let i = 0; i < 2; i++) {
        await a.inspect(serviceToggle)
        await a.until('harnessWorkspaceSocketCount()===0')
        await a.inspect(serviceToggle)
        await a.press('可信插件')
        await a.until(showing('disabled'))
      }
      await (await confirmPlugin(a, '启用'))()
      for (const p of panels)
        await p.until(
          `${on}&&!(${pending})&&${services}.textContent.includes('设置修订 3')`,
        )
      assert.equal(await a.inspect(writes), 2)
      assert.equal(await b.inspect(writes), 1)
      await revoke()
      for (const p of panels) {
        await p.until(`!${row}&&harnessWorkspaceSocketCount()===0`)
        console.log(
          'Signed plugin lifecycle PASS',
          await verifySignedCapacity(p),
        )
      }
      assert.deepEqual(ledger(path), before)
    } finally {
      await closeServices(panels)
    }
  }
}
