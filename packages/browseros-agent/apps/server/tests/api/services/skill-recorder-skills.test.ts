/** 验证保存到当前浏览器目录、通信重试幂等和失败重试，不触碰用户技能。 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { randomUUID } from 'node:crypto'
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { RecorderSkillStore } from '../../../src/api/services/skill-recorder-skills'
import {
  configureSkillsDirectory,
  scanSkills,
} from '../../../src/lib/skills/registry'

let directory: string
const markdown =
  '---\nname: recorded-task\ndescription: A reviewed recorded task.\n---\n\nFollow the reviewed steps.\n'

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'recorder-skills-'))
  configureSkillsDirectory(directory)
})
afterEach(async () => {
  if (!resolve(directory).startsWith(`${resolve(tmpdir())}${sep}`))
    throw new Error('测试目录超出临时目录范围')
  await rm(directory, { recursive: true, force: true })
  configureSkillsDirectory(process.cwd())
})

describe('浏览器保存录制器技能', () => {
  it('保存与浏览器注册表共用目录，同一预览重试只生成一份文件', async () => {
    const store = new RecorderSkillStore()
    const request = { saveId: randomUUID(), name: 'recorded-task', markdown }
    const [first, retry] = await Promise.all([
      store.save(request),
      store.save(request),
    ])
    expect(first).toEqual(retry)
    expect(first.path).toBe(
      join(directory, '.skills', 'recorded-task', 'SKILL.md'),
    )
    expect(await readFile(first.path, 'utf8')).toBe(markdown)
    expect(await readdir(dirname(first.path))).toEqual(['SKILL.md'])
    const second = await store.save({ ...request, saveId: randomUUID() })
    expect(second.id).toBe('recorded-task-2')
    expect((await scanSkills()).skills.map((skill) => skill.id)).toEqual([
      'recorded-task',
      'recorded-task-2',
    ])
    await expect(
      store.save({ ...request, markdown: `${markdown}changed` }),
    ).rejects.toThrow('重新审阅')
  })

  it('有位置标记时同时保存技能说明、Python 入口和录制计划', async () => {
    const store = new RecorderSkillStore()
    const replay = {
      version: 1,
      events: [
        {
          action: 'mark',
          kind: 'detail',
          tab: 1,
          url: 'https://example.com/detail',
        },
      ],
    }
    const request = {
      saveId: randomUUID(),
      name: 'recorded-task',
      markdown,
      replay,
    }
    const saved = await store.save(request)
    const root = dirname(saved.path)
    expect(
      await readFile(join(root, 'scripts', 'replay.py'), 'utf8'),
    ).toContain('async def capture_detail')
    expect(
      JSON.parse(await readFile(join(root, 'scripts', 'replay.json'), 'utf8')),
    ).toEqual(replay)
    expect(await store.save(request)).toEqual(saved)
    await expect(
      store.save({ ...request, replay: { ...replay, events: [] } }),
    ).rejects.toThrow()
  })

  it('非法目录名和文档不会写入，目录写入失败后可用同一预览重试', async () => {
    const store = new RecorderSkillStore()
    const request = { saveId: randomUUID(), name: 'recorded-task', markdown }
    await expect(
      store.save({ ...request, name: '../escape' }),
    ).rejects.toThrow()
    await expect(
      store.save({ ...request, markdown: '# missing metadata' }),
    ).rejects.toThrow()
    expect(await readdir(directory)).toEqual([])
    await writeFile(join(directory, '.skills'), 'blocked directory')
    await expect(store.save(request)).rejects.toThrow()
    await unlink(join(directory, '.skills'))
    const saved = await store.save(request)
    expect(await readFile(saved.path, 'utf8')).toBe(markdown)
  })
})
