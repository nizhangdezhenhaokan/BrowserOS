import { expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readNativeProductSkills } from '../../src/harness/native-product-skill-config'

test('原生技能只读取可信绝对授权文件，隔离主体和 Profile，改动必须重启后重新授权', async () => {
  const root = await mkdtemp(join(tmpdir(), 'signed-skills-'))
  const path = join(root, 'policy.json')
  const principal = { profileId: 'p', subjectId: 's' }
  const env = { HARNESS_NATIVE_SKILL_CONFIG: path }
  const item = { skillId: 'example', read: false }
  const config = {
    ...principal,
    roots: [{ path: root, source: 'user' }],
    grants: [item],
  }
  try {
    expect(await readNativeProductSkills({}, principal)).toBeUndefined()
    await expect(
      readNativeProductSkills(
        { HARNESS_NATIVE_SKILL_CONFIG: 'relative' },
        principal,
      ),
    ).rejects.toThrow()
    for (const patch of [
      { grants: [item, item] },
      { token: 'invalid' },
      { roots: [{ path: '.', source: 'user' }] },
    ]) {
      await writeFile(path, JSON.stringify({ ...config, ...patch }))
      await expect(readNativeProductSkills(env, principal)).rejects.toThrow()
    }
    await writeFile(path, JSON.stringify(config))
    for (const patch of [{ subjectId: 'other' }, { profileId: 'other' }])
      expect(
        await readNativeProductSkills(env, { ...principal, ...patch }),
      ).toBeUndefined()
    const owner = await readNativeProductSkills(env, principal)
    expect(owner?.valid()).toBe(true)
    await writeFile(path, JSON.stringify({ ...config, grants: [] }))
    expect(owner?.valid()).toBe(false)
    await writeFile(path, JSON.stringify(config))
    expect(owner?.valid()).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
