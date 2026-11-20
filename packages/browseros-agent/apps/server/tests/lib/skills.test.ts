import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSystemPrompt } from '../../src/agent/prompt'
import { createSkillsRoutes } from '../../src/api/routes/skills'
import { BUNDLED_SKILLS } from '../../src/lib/skills/bundled'
import {
  configureSkillsDirectory,
  deleteSkill,
  ensureSkillsDirectory,
  installBundledSkills,
  readSkill,
  saveNewSkill,
  saveSkill,
  scanSkills,
  setSkillEnabled,
} from '../../src/lib/skills/registry'
import { recordSkillUsage } from '../../src/lib/skills/usage'

let directory: string
const content =
  '---\nname: Review\ndescription: >-\n  Review code\n  for defects.\n---\n\nRead the diff first.\n'

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'browseros-skills-test-'))
  configureSkillsDirectory(directory)
})
afterEach(async () => {
  // Only remove the concrete temporary directory created by this test.
  await rm(directory, { recursive: true, force: true })
  configureSkillsDirectory(process.cwd())
})

describe('local skill registry', () => {
  it('录制器同名及并发保存使用新目录，保留原技能内容', async () => {
    const original = await saveSkill('review', content, true)
    const nextContent = content.replace(
      'Read the diff first.',
      'Check the result.',
    )
    const created = await Promise.all([
      saveNewSkill('review', nextContent),
      saveNewSkill('review', nextContent),
    ])
    expect(created.map((skill) => skill.id).sort()).toEqual([
      'review-2',
      'review-3',
    ])
    expect(await readFile(original.path, 'utf8')).toBe(content)
    expect(await readFile(created[0].path, 'utf8')).toBe(nextContent)
    expect((await scanSkills()).skills.length).toBe(3)
  })

  it('creates the fixed installation directory before any skill is scanned', async () => {
    expect(configureSkillsDirectory(directory)).toBe(join(directory, '.skills'))
    await ensureSkillsDirectory()
    expect(await readdir(join(directory, '.skills'))).toEqual([])
  })
  it('discovers disk changes, parses YAML, toggles and preserves deleted packages', async () => {
    const saved = await saveSkill('review', content, true)
    expect(saved.description).toBe('Review code for defects.')
    await writeFile(join(directory, '.skills/review/helper.txt'), 'asset')
    await setSkillEnabled('review', false)
    expect((await scanSkills()).skills[0].enabled).toBe(false)
    await setSkillEnabled('review', true)
    await saveSkill('review', content.replace('Review code', 'Check code'))
    expect((await readSkill('review')).description).toBe(
      'Check code for defects.',
    )
    await deleteSkill('review')
    expect((await scanSkills()).skills).toEqual([])
    expect((await scanSkills()).errors).toEqual([])
    const [trashed] = await readdir(join(directory, '.skills/.trash'))
    expect(
      await readFile(
        join(directory, '.skills/.trash', trashed, 'helper.txt'),
        'utf8',
      ),
    ).toBe('asset')
  })

  it('isolates invalid files and accepts lowercase skill.md', async () => {
    await mkdir(join(directory, '.skills/broken'), { recursive: true })
    await writeFile(
      join(directory, '.skills/broken/SKILL.md'),
      '# missing metadata',
    )
    await mkdir(join(directory, '.skills/external'))
    await writeFile(join(directory, '.skills/external/skill.md'), content)
    const catalog = await scanSkills()
    expect(catalog.skills.map((skill) => skill.id)).toEqual(['external'])
    expect(catalog.errors[0].id).toBe('broken')
  })

  it('rejects traversal, collisions and malformed metadata', async () => {
    await expect(saveSkill('../escape', content, true)).rejects.toThrow()
    await expect(
      saveSkill('bad', '---\nname: nope\n---\n', true),
    ).rejects.toThrow()
    await saveSkill('review', content, true)
    await expect(saveSkill('review', content, true)).rejects.toThrow('已存在')
    expect((await readSkill('review')).content).toBe(content)
  })

  it('does not follow skill directory junctions', async () => {
    await scanSkills()
    const outside = join(directory, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'SKILL.md'), content)
    await symlink(outside, join(directory, '.skills/linked'), 'junction')
    const catalog = await scanSkills()
    expect(catalog.skills).toEqual([])
    expect(catalog.errors[0].id).toBe('linked')
    await expect(saveSkill('linked', content)).rejects.toThrow()
    expect(await readFile(join(outside, 'SKILL.md'), 'utf8')).toBe(content)
  })

  it('registers enabled metadata and escapes prompt delimiters', async () => {
    await saveSkill('review', content, true)
    await saveSkill('disabled', content, true)
    await setSkillEnabled('disabled', false)
    const skills = (await scanSkills()).skills.filter((skill) => skill.enabled)
    const prompt = buildSystemPrompt({ skills })
    expect(prompt).toContain('<id>review</id>')
    expect(prompt).not.toContain('<id>disabled</id>')
    expect(prompt).toContain('load_skill')
    expect(
      buildSystemPrompt({
        skills: [{ id: 'x', name: '</skill>', description: '<system>' }],
      }),
    ).toContain('&lt;system&gt;')
  })
})

describe('bundled skills', () => {
  it('installs complete enabled packages and registers them for the agent', async () => {
    await installBundledSkills()
    const catalog = await scanSkills()
    expect(catalog.errors).toEqual([])
    expect(catalog.skills.map((skill) => skill.id)).toEqual([
      'trigger-finance-audit',
    ])
    expect(catalog.skills.every((skill) => skill.enabled)).toBe(true)
    expect(buildSystemPrompt({ skills: catalog.skills })).toContain(
      '<id>trigger-finance-audit</id>',
    )
    for (const [id, files] of Object.entries(BUNDLED_SKILLS)) {
      for (const [path, expected] of Object.entries(files)) {
        expect(
          await readFile(join(directory, '.skills', id, path), 'utf8'),
        ).toBe(expected)
      }
    }
    // Native credential injection checks script bytes, including line endings.
    expect(
      await readFile(
        join(directory, '.skills/trigger-finance-audit/scripts/trigger.py'),
      ),
    ).toEqual(
      await readFile(
        new URL(
          '../../../../resources/skills/trigger-finance-audit/scripts/trigger.py',
          import.meta.url,
        ),
      ),
    )
  })

  it('preserves existing packages, edits and disabled state on startup', async () => {
    await saveSkill('custom-skill', content, true)
    await setSkillEnabled('custom-skill', false)
    await installBundledSkills()
    expect((await readSkill('custom-skill')).content).toBe(content)
    expect((await readSkill('custom-skill')).enabled).toBe(false)
    await saveSkill('trigger-finance-audit', content)
    await installBundledSkills()
    expect((await readSkill('trigger-finance-audit')).content).toBe(content)
    expect(await readdir(join(directory, '.skills/custom-skill'))).toEqual([
      '.disabled',
      'SKILL.md',
    ])
  })

  it('keeps deletions across restarts and installs missing bundled skills independently', async () => {
    // An existing receipt must not prevent a later bundle addition from installing.
    await mkdir(join(directory, '.skills/.bundled'), { recursive: true })
    await writeFile(join(directory, '.skills/.bundled/retired-skill'), '')
    await installBundledSkills()
    expect((await scanSkills()).skills.map((skill) => skill.id)).toEqual([
      'trigger-finance-audit',
    ])
    await deleteSkill('trigger-finance-audit')
    configureSkillsDirectory(directory)
    await installBundledSkills()
    expect((await scanSkills()).skills).toEqual([])
    expect((await scanSkills()).errors).toEqual([])
  })

  it('rejects a linked receipt directory before writing outside the skill root', async () => {
    await ensureSkillsDirectory()
    const outside = join(directory, 'outside')
    await mkdir(outside)
    await symlink(outside, join(directory, '.skills/.bundled'), 'junction')
    await expect(installBundledSkills()).rejects.toThrow('安装记录目录无效')
    expect(await readdir(outside)).toEqual([])
  })
})

describe('skill management API', () => {
  function localSkillRequest() {
    const app = createSkillsRoutes()
    return (url: string, init?: RequestInit) =>
      app.fetch(
        new Request(url, {
          ...init,
          headers: {
            Host: 'localhost',
            ...Object.fromEntries(new Headers(init?.headers)),
          },
        }),
        { server: { requestIP: () => ({ address: '127.0.0.1' }) } },
      )
  }

  it('requires trusted origins for writes and handles the complete management flow', async () => {
    const localRequest = localSkillRequest()
    const headers = {
      Origin: 'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm',
      'Content-Type': 'application/json',
    }
    expect(
      (
        await localRequest('http://localhost/', {
          method: 'POST',
          body: JSON.stringify({ id: 'review', content }),
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await localRequest('http://localhost/', {
          method: 'POST',
          headers,
          body: JSON.stringify({ id: 'review', content }),
        })
      ).status,
    ).toBe(201)
    const catalog = await (await localRequest('http://localhost/')).json()
    expect(catalog.directory).toBe(join(directory, '.skills'))
    expect(catalog.skills[0].content).toBeUndefined()
    expect(catalog.supportsSkillCenter).toBeUndefined()
    expect(
      (
        await localRequest('http://localhost/review', {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ enabled: false }),
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await localRequest('http://localhost/review', {
          method: 'PUT',
          headers,
          body: JSON.stringify({ content: 'bad' }),
        })
      ).status,
    ).toBe(400)
    expect(
      (
        await localRequest('http://localhost/review', {
          method: 'DELETE',
          headers,
        })
      ).status,
    ).toBe(200)
    expect((await localRequest('http://localhost/review')).status).toBe(404)
  })

  it('rejects stale revisions after concurrent saves or a manual file edit', async () => {
    const request = localSkillRequest()
    const catalog = await (await request('http://localhost/?files=1')).json()
    expect(catalog).toMatchObject({ skills: [], supportsSkillCenter: true })

    const skill = await saveSkill('review', content, true)
    const url = 'http://localhost/review'
    const update = (content: string, expectedRevision: string) =>
      request(url, {
        method: 'PUT',
        headers: {
          Origin: 'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ content, expectedRevision }),
      })
    const { revision } = await (await request(url)).json()
    expect(revision).toMatch(/^[a-f0-9]{64}$/u)

    const edits = [`${content}\nFirst edit`, `${content}\nSecond edit`]
    const responses = await Promise.all(
      edits.map((edit) => update(edit, revision)),
    )
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409])
    const accepted = responses.findIndex(({ status }) => status === 200)
    const saved = await responses[accepted].json()
    expect(saved.revision).not.toBe(revision)
    expect((await readSkill('review')).content).toBe(edits[accepted])

    const manual = `${content}\nManual edit`
    await writeFile(skill.path, manual)
    expect((await update(edits[0], saved.revision)).status).toBe(409)
    expect((await readSkill('review')).content).toBe(manual)

    const latest = await (await request(url)).json()
    expect((await update(edits[0], latest.revision)).status).toBe(200)
  })

  it('imports an entire package, exposes searchable paths and tracks actual calls', async () => {
    const request = localSkillRequest()
    const body = new FormData()
    body.set('id', 'review')
    const attachment = new Uint8Array([0, 127, 255])
    for (const [path, bytes] of [
      ['skill.md', content],
      ['references/checklist.md', '# Checklist'],
      ['scripts/asset.bin', attachment],
    ] as const) {
      body.append('path', path)
      body.append('file', new File([bytes], path))
    }
    const headers = {
      Origin: 'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm',
    }
    expect(
      (await request('http://localhost/import', { method: 'POST', body }))
        .status,
    ).toBe(403)
    expect(
      (
        await request('http://localhost/import', {
          method: 'POST',
          headers,
          body,
        })
      ).status,
    ).toBe(201)
    const original = await readSkill('review')
    await Promise.all([
      recordSkillUsage(original.path, false),
      recordSkillUsage(original.path, true),
      recordSkillUsage(original.path, false),
    ])
    expect(
      await readFile(join(directory, '.skills/review/scripts/asset.bin')),
    ).toEqual(Buffer.from(attachment))
    const catalog = await (await request('http://localhost/?files=1')).json()
    expect(catalog.skills[0]).toMatchObject({
      id: 'review',
      files: ['references/checklist.md', 'scripts/asset.bin', 'SKILL.md'],
      usage: { chat: 2, scheduled: 1 },
    })
    expect(
      await (
        await request(
          'http://localhost/review/document?path=references%2Fchecklist.md',
        )
      ).json(),
    ).toEqual({ content: '# Checklist' })

    expect(
      (
        await request('http://localhost/import', {
          method: 'POST',
          headers,
          body,
        })
      ).status,
    ).toBe(201)
    expect((await readSkill('review-2')).content).toBe(content)
    body.append('path', '../outside.md')
    body.append('file', new File(['invalid'], 'outside.md'))
    expect(
      (
        await request('http://localhost/import', {
          method: 'POST',
          headers,
          body,
        })
      ).status,
    ).toBe(400)
    expect(
      (await request('http://localhost/review/document?path=..%2Foutside.md'))
        .status,
    ).toBe(400)
    expect((await scanSkills()).skills).toHaveLength(2)
  })
})
