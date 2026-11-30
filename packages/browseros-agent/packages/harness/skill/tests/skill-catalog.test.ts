import { expect, test } from 'bun:test'
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSkillDocument } from '../src/loaders/frontmatter'
import { createSkillCatalog } from '../src/registry'

const signal = () => new AbortController().signal
const owner = {
  principal: { profileId: 'own', subjectId: 'alice' },
  authorization: { scopeId: 'scope', policyRevision: '1', readOnly: true },
}
const doc = (body: string) =>
  `---\nname: Display Name\ndescription: Description\n---\n${body}\n`
async function withRoot(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'harness-skill-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
async function writeSkill(root: string, id: string, text: string) {
  const directory = join(root, id)
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'SKILL.md')
  await writeFile(path, text)
  return path
}

test('DeepSeek frontmatter 保留 BOM 输入的 CRLF 正文和 YAML 块标量', () => {
  const source =
    '\ufeff---\r\nname: 示例\r\ndescription: |-\r\n  line\r\n  ---\r\n  end\r\ndisable-model-invocation: yes\r\n---\r\n正文\r\n'
  expect(parseSkillDocument(source)).toEqual({
    name: '示例',
    description: 'line\n---\nend',
    modelInvocable: false,
    body: '正文\r\n',
  })
  for (const flags of [
    'modelInvocable: true',
    'disable-model-invocation: maybe',
    'user-invocable: [yes]',
    'name: duplicate',
  ]) {
    expect(() =>
      parseSkillDocument(
        doc('正文').replace('description:', `${flags}\ndescription:`),
      ),
    ).toThrow()
  }
})

test('按 Profile、主体和目录优先级隔离，仅返回当次允许的技能', async () => {
  await withRoot(async (dir) => {
    const bundled = join(dir, 'bundled'),
      user = join(dir, 'user'),
      other = join(dir, 'other')
    await writeSkill(bundled, 'same', doc('随包'))
    await writeSkill(user, 'same', doc('用户'))
    await writeSkill(
      user,
      'disabled',
      doc('隐藏').replace(
        'description:',
        'disable-model-invocation: true\ndescription:',
      ),
    )
    await writeSkill(other, 'other', doc('另一 Profile'))
    let allowed = true
    const catalog = createSkillCatalog({
      hostEpoch: 'host',
      profiles: [
        {
          profileId: 'own',
          roots: [
            { path: bundled, source: 'bundled' },
            { path: user, source: 'user' },
          ],
        },
        { profileId: 'other', roots: [{ path: other, source: 'user' }] },
      ],
      isAllowed: ({ principal }) => allowed && principal.subjectId === 'alice',
    })
    expect(await catalog.refresh('own', signal())).toBe(1)
    expect(await catalog.refresh('own', signal())).toBe(1)
    await catalog.refresh('other', signal())
    const binding = catalog.capture(owner)
    const entry = binding?.entries[0]
    if (!binding || !entry) throw new Error('缺少技能')
    expect(binding.entries.map((ref) => ref.skillId)).toEqual(['same'])
    expect(Object.isFrozen(binding.entries)).toBe(true)
    const loaded = await catalog.load(owner, entry, () => {})
    expect(loaded.body).toBe('用户\n')
    const foreign = {
      ...owner,
      principal: { ...owner.principal, profileId: 'other' },
    }
    expect(catalog.capture(foreign)?.entries.map((ref) => ref.skillId)).toEqual(
      ['other'],
    )
    await expect(catalog.load(foreign, entry, () => {})).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(
      catalog.capture({
        ...owner,
        principal: { ...owner.principal, subjectId: 'guest' },
      })?.entries,
    ).toEqual([])
    allowed = false
    expect(loaded.assertCurrent).toThrow()
  })
})

test('同内容换文件也使原版本失效，非法刷新保留原目录', async () => {
  await withRoot(async (root) => {
    const path = await writeSkill(root, 'demo', doc('原正文'))
    const catalog = createSkillCatalog({
      hostEpoch: 'host',
      profiles: [{ profileId: 'own', roots: [{ path: root, source: 'user' }] }],
      isAllowed: () => true,
    })
    await catalog.refresh('own', signal())
    const first = catalog.capture(owner)
    const entry = first?.entries[0]
    if (!entry) throw new Error('缺少原技能')
    await rename(path, join(root, 'original'))
    await writeSkill(root, 'demo', doc('原正文'))
    await expect(catalog.load(owner, entry, () => {})).rejects.toMatchObject({
      code: 'changed',
    })
    await writeSkill(root, 'invalid', '坏 frontmatter')
    await expect(catalog.refresh('own', signal())).rejects.toThrow()
    expect(catalog.capture(owner)).toEqual(first)
    await writeSkill(root, 'invalid', doc('已修复'))
    expect(await catalog.refresh('own', signal())).toBe(2)
    await expect(catalog.load(owner, entry, () => {})).rejects.toMatchObject({
      code: 'unavailable',
    })
  })
})

test('根外链接与超限文档不能发布', async () => {
  await withRoot(async (dir) => {
    const root = join(dir, 'root'),
      outside = join(dir, 'outside')
    await mkdir(root)
    await writeSkill(outside, 'foreign', doc('根外正文'))
    await symlink(
      join(outside, 'foreign'),
      join(root, 'foreign'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const catalog = createSkillCatalog({
      hostEpoch: 'host',
      profiles: [{ profileId: 'own', roots: [{ path: root, source: 'user' }] }],
      isAllowed: () => true,
      maxFileBytes: 128,
    })
    await catalog.refresh('own', signal())
    expect(catalog.capture(owner)?.entries).toEqual([])
    await writeSkill(root, 'large', doc('a'.repeat(256)))
    await expect(catalog.refresh('own', signal())).rejects.toThrow()
    expect(catalog.capture(owner)).toEqual({ catalogRevision: 1, entries: [] })
  })
})

test('取消原刷新归还占用并保留旧发布', async () => {
  await withRoot(async (root) => {
    await writeSkill(root, 'demo', doc('已发布'))
    const catalog = createSkillCatalog({
      hostEpoch: 'host',
      profiles: [{ profileId: 'own', roots: [{ path: root, source: 'user' }] }],
      isAllowed: () => true,
    })
    await catalog.refresh('own', signal())
    const before = catalog.capture(owner)
    await writeSkill(root, 'demo', doc('新正文'))
    const controller = new AbortController()
    const pending = catalog.refresh('own', controller.signal)
    await expect(catalog.refresh('own', signal())).rejects.toThrow()
    controller.abort()
    await expect(pending).rejects.toThrow()
    expect(catalog.capture(owner)).toEqual(before)
    expect(await catalog.refresh('own', signal())).toBe(2)
  })
})
