import assert from 'node:assert/strict'
import type { NativeMcpFixture } from '../fixtures/native-mcp'
import { mcpTool } from '../fixtures/outbound-mcp'
import {
  closeServices,
  type Inspect,
  mountServices,
  serviceCount,
  services,
  serviceToggle,
  verifyServiceCalls,
} from './sidebar-service-catalog'
import { ledger } from './sidebar-thread-history'

const row = `${services}.querySelector('[data-mcp=notes]')`
const run = `${row}.querySelector('button').click()`
const state = (value: string) =>
  `harnessWorkspaceSocketCount()===1&&${row}?.dataset.mcpState===${JSON.stringify(value)}`
const tool = `${row}?.textContent.includes(${JSON.stringify(mcpTool)})`
const watch = serviceCount('service/catalog/watch')
async function waitFor(read: () => boolean) {
  const signal = AbortSignal.timeout(5000)
  while (!read()) {
    signal.throwIfAborted()
    await Bun.sleep(20)
  }
}
export function verifySignedMcp(fixture: NativeMcpFixture) {
  return async (left: Inspect, right: Inspect, path: string) => {
    const { remote } = fixture
    const panels = await mountServices(left, right)
    const [a, b] = panels
    const before = ledger(path)
    try {
      for (const p of panels) {
        await p.until(state('configured'))
        assert.equal(
          await p.inspect(
            `!!${services}.querySelector('[data-mcp=catalog] button')`,
          ),
          false,
        )
        await p.press('核对已发布目录')
        await p.until(state('configured'))
      }
      assert.equal(remote.initialized(), 0)
      remote.hold()
      // 两页按同一批次竞争。冻结回读，确保第二页仍持有原批次。
      await right("harnessWorkspaceCardHoldNextResponse('mcp/list');void 0")
      await Promise.all(panels.map((p) => p.inspect(`${run};void 0`)))
      await b.until("harnessWorkspaceCardHasHeldResponse('mcp/list')")
      await b.release('mcp/list')
      await waitFor(() => remote.pages() === 1)
      for (const p of panels) await p.until(state('discovering'))
      assert.equal(remote.initialized(), 1)
      remote.release()
      for (const p of panels) {
        await p.until(`${state('published')}&&${tool}`)
        const visible = String(await p.inspect(`${services}.textContent`))
        assert.doesNotMatch(
          visible,
          /Note revision|hidden|127\.0\.0\.1|HARNESS_NATIVE|read\.note/,
        )
        assert(!visible.includes(fixture.secret))
      }
      assert.equal(remote.pages(), 2)
      remote.bad('schema')
      await left(run)
      for (const p of panels) await p.until(`${state('failed')}&&${tool}`)
      remote.bad(undefined)
      await waitFor(() => remote.streams() === 1)
      assert(remote.sendChanged())
      for (const p of panels) await p.until(`${state('invalidated')}&&!${tool}`)
      const prior = Number(await right(watch))
      await b.hold('mcp/discover', () => right(run))
      await right('harnessWorkspaceCardDisconnect()')
      await a.until(state('published'))
      await b.until(`${watch}>${prior}&&${state('published')}&&${tool}`)
      await b.release('mcp/discover')
      for (let i = 0; i < 2; i++) {
        await left(serviceToggle)
        await a.until('harnessWorkspaceSocketCount()===0')
        await left(serviceToggle)
        await a.until(`${state('published')}&&${tool}`)
      }
      assert.equal(remote.initialized(), 3)
      assert.equal(remote.pages(), 5)
      await fixture.revoke()
      for (const p of panels) {
        await p.until(
          `!${row}&&${services}.textContent.includes('失效')&&harnessWorkspaceSocketCount()===0`,
        )
        await verifyServiceCalls(p, ['skill/list', 'mcp/list', 'mcp/discover'])
      }
      await waitFor(() => remote.streams() === 0)
      assert.equal(remote.calls(), 0)
      assert.deepEqual(ledger(path), before)
    } finally {
      remote.release()
      await closeServices(panels)
    }
  }
}

/** 同一连接、同一个订阅覆盖两个服务。撤销一个来源后另一个仍能精确读取。 */
export function verifySignedServices(
  fixture: NativeMcpFixture,
  revokeSkills: () => Promise<void>,
) {
  return async (left: Inspect, right: Inspect, path: string) => {
    const before = ledger(path)
    const panels = await mountServices(left, right)
    const { remote } = fixture
    const skill = `${services}.querySelector('[data-skill=alpha]')`
    const read = `${skill}.querySelector('button').click()`
    const body = `${skill}?.querySelector('.native-skill-text')?.textContent`
    const both = `${state('configured')}&&!!${skill}`
    try {
      for (const p of panels) {
        await p.until(both)
        await p.inspect(read)
        await p.until(`${body}?.includes('受控原技能')`)
        assert.equal(await p.inspect(watch), 1)
      }
      assert.equal(remote.initialized(), 0)
      await left(run)
      for (const p of panels)
        await p.until(`${state('published')}&&${tool}&&!!${skill}`)
      assert.equal(remote.initialized(), 1)
      assert.equal(remote.pages(), 2)
      await fixture.revoke()
      await waitFor(() => remote.streams() === 0)
      for (const p of panels) {
        await p.until(`!${row}&&!!${skill}&&harnessWorkspaceSocketCount()===1`)
        await p.inspect(read)
        await p.until(`${body}?.includes('受控原技能')`)
        assert.equal(await p.inspect(watch), 1)
        assert.equal(await p.inspect(serviceCount('skill/read')), 2)
      }
      await revokeSkills()
      for (const p of panels) {
        await p.until(`!${row}&&!${skill}&&harnessWorkspaceSocketCount()===0`)
        await verifyServiceCalls(p, [
          'skill/list',
          'skill/read',
          'mcp/list',
          'mcp/discover',
        ])
      }
      assert.equal(remote.calls(), 0)
      assert.equal(remote.initialized(), 1)
      assert.deepEqual(ledger(path), before)
      console.log(
        'Signed mixed services PASS: two pages, one watch each, independent revocations, no execution',
      )
    } finally {
      await closeServices(panels)
    }
  }
}
