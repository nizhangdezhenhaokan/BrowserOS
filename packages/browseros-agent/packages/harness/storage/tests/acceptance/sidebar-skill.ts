import assert from 'node:assert/strict'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { sampleSkillText, skillDoc } from '../fixtures/native-skills'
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

const row = `${services}.querySelector('[data-skill=alpha]')`
const live = `harnessWorkspaceSocketCount()===1&&${services}.querySelectorAll('[data-skill]').length===5`
const load = `${row}.querySelector('button').click()`
const body = `${row}?.querySelector('.native-skill-text')?.textContent`
export async function verifySignedSkills(
  left: Inspect,
  right: Inspect,
  path: string,
) {
  const before = ledger(path)
  const panels = await mountServices(left, right)
  const [a, b] = panels
  const base = dirname(path)
  try {
    for (const p of panels) {
      await p.until(live)
      assert.equal(await p.inspect(serviceCount('skill/read')), 0)
      assert.equal(
        await p.inspect(
          `!!${services}.querySelector('[data-skill=bravo] button')`,
        ),
        false,
      )
      assert.equal(
        await p.inspect(
          `${services}.textContent.includes('trigger-finance-audit')`,
        ),
        false,
      )
      await p.inspect(load)
      await p.until(`${body}?.includes(${JSON.stringify(sampleSkillText)})`)
      assert.equal(await p.inspect(`!!${row}.querySelector('b')`), false)
    }
    const watch = serviceCount('service/catalog/watch')
    const prior = Number(await left(watch))
    await left('harnessWorkspaceCardDisconnect()')
    await a.until(`${watch}>${prior}&&${live}`)
    assert.equal(await left(serviceCount('skill/read')), 1)
    assert.equal(await left(`!!${body}`), false)
    await a.hold('skill/read', () => left(load))
    const version = await right(`${row}.querySelector('small').title`)
    const candidate = join(base, 'new-authorized-skill.md')
    await writeFile(candidate, skillDoc('alpha', '换版后正文'))
    await rename(
      candidate,
      join(base, 'trusted-local-skills', 'alpha', 'SKILL.md'),
    )
    for (const p of panels)
      await p.until(
        `${live}&&${row}.querySelector('small').title!==${JSON.stringify(version)}&&!${body}`,
      )
    await a.release('skill/read')
    for (const p of panels) {
      assert.equal(await p.inspect(`!!${body}`), false)
      await p.inspect(load)
      await p.until(`${body}?.includes('换版后正文')`)
    }
    for (let i = 0; i < 2; i++) {
      await right(serviceToggle)
      await b.until('harnessWorkspaceSocketCount()===0')
      await right(serviceToggle)
      await b.until(live)
      assert.equal(await right(`!!${body}`), false)
    }
    await b.hold('skill/read', () => right(load))
    await unlink(join(base, 'authorized-skills.json'))
    for (const p of panels)
      await p.until(
        `!${row} && ${services}.textContent.includes('失效') && harnessWorkspaceSocketCount()===0`,
      )
    await b.release('skill/read')
    for (const p of panels) {
      assert.equal(
        await p.inspect(`${services}.textContent.includes('换版后正文')`),
        false,
      )
      await verifyServiceCalls(p, ['skill/list', 'skill/read', 'mcp/list'])
    }
    assert.deepEqual(ledger(path), before)
  } finally {
    await closeServices(panels)
  }
}
