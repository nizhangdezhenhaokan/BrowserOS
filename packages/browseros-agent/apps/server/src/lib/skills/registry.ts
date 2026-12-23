import { createHash, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { BUNDLED_SKILLS } from './bundled'

const MAX_BYTES = 256 * 1024
export const MAX_SKILL_PACKAGE_BYTES = 20 * 1024 * 1024
export const MAX_SKILL_PACKAGE_FILES = 500
let skillsDirectory = resolve('.skills')
const manifestWrites = new Map<string, Promise<Skill>>()
// Existing installations may still contain this retired bundled skill.
const retiredSkillIds = new Set(['trigger-finance-audit'])

export function configureSkillsDirectory(installationDir: string): string {
  skillsDirectory = resolve(installationDir, '.skills')
  return skillsDirectory
}

export class SkillError extends Error {
  constructor(
    message: string,
    public status: 400 | 404 | 409 = 400,
  ) {
    super(message)
  }
}

export interface Skill {
  id: string
  name: string
  description: string
  enabled: boolean
  path: string
  content: string
}

export function skillRevision(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function validateId(id: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(id)) {
    throw new SkillError(
      '技能文件夹名称只能包含字母、数字、连字符和下划线（最多 100 字符）',
    )
  }
}

export function parseSkill(content: string): {
  name: string
  description: string
} {
  if (Buffer.byteLength(content, 'utf8') > MAX_BYTES)
    throw new SkillError('技能文件不能超过 256 KB')
  const match = content
    .replace(/^\uFEFF/, '')
    .match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match)
    throw new SkillError('SKILL.md 需要 YAML 元数据：name 和 description')
  let metadata: unknown
  try {
    metadata = Bun.YAML.parse(match[1])
  } catch {
    throw new SkillError('技能 YAML 元数据格式错误')
  }
  const fields = metadata as Record<string, unknown> | null
  if (
    !fields ||
    typeof fields.name !== 'string' ||
    !fields.name.trim() ||
    fields.name.length > 200 ||
    typeof fields.description !== 'string' ||
    !fields.description.trim() ||
    fields.description.length > 4000
  ) {
    throw new SkillError(
      '技能需要有效的 name（最多 200 字符）和 description（最多 4000 字符）',
    )
  }
  return { name: fields.name.trim(), description: fields.description.trim() }
}

export async function ensureSkillsDirectory(): Promise<void> {
  await mkdir(skillsDirectory, { recursive: true })
  const info = await lstat(skillsDirectory)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new SkillError('技能根目录不能是符号链接')
}

export async function installBundledSkills(): Promise<void> {
  await ensureSkillsDirectory()
  // Persistent receipts keep deleted packages deleted across server restarts.
  const receipts = join(skillsDirectory, '.bundled')
  await mkdir(receipts, { recursive: true })
  const info = await lstat(receipts)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new SkillError('内置技能安装记录目录无效')

  for (const [id, files] of Object.entries(BUNDLED_SKILLS)) {
    const receipt = join(receipts, id)
    if (await lstat(receipt).catch(() => null)) continue
    const destination = join(skillsDirectory, id)
    // Adopt existing packages without overwriting content or disabled markers.
    if (!(await lstat(destination).catch(() => null))) {
      const staging = await mkdtemp(join(receipts, `${id}-`))
      try {
        for (const [relativePath, content] of Object.entries(files)) {
          const path = join(staging, relativePath)
          await mkdir(dirname(path), { recursive: true })
          await writeFile(path, content, { flag: 'wx' })
        }
        // Only publish complete packages to the scanner and Python runner.
        await rename(staging, destination)
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    }
    await writeFile(receipt, '', { flag: 'wx' }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      },
    )
  }
}

async function skillDirectory(id: string): Promise<string> {
  validateId(id)
  await ensureSkillsDirectory()
  const directory = join(skillsDirectory, id)
  const info = await lstat(directory).catch(() => null)
  if (!info) throw new SkillError('技能不存在', 404)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new SkillError('技能必须保存在真实文件夹中')
  return directory
}

async function skillFile(directory: string): Promise<string> {
  const files = (await readdir(directory)).filter(
    (name) => name.toLowerCase() === 'skill.md',
  )
  if (files.length !== 1)
    throw new SkillError('技能文件夹必须包含一个 SKILL.md 文件')
  const path = join(directory, files[0])
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_BYTES)
    throw new SkillError('技能文件无效、过大或为符号链接')
  return path
}

export async function readSkill(id: string): Promise<Skill> {
  const directory = await skillDirectory(id)
  const path = await skillFile(directory)
  const content = await readFile(path, 'utf8')
  const enabled =
    !retiredSkillIds.has(id.toLowerCase()) &&
    !(await lstat(join(directory, '.disabled')).catch(() => null))
  return { id, ...parseSkill(content), enabled, path, content }
}

export async function scanSkills() {
  await ensureSkillsDirectory()
  const skills: Skill[] = []
  const errors: { id: string; message: string }[] = []
  for (const entry of await readdir(skillsDirectory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    try {
      skills.push(await readSkill(entry.name))
    } catch (error) {
      errors.push({
        id: entry.name,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  skills.sort((a, b) => a.id.localeCompare(b.id))
  return { directory: skillsDirectory, skills, errors }
}

function skillPathParts(path: string): string[] {
  const parts = path.split('/')
  if (
    path.length > 512 ||
    parts.length > 32 ||
    parts.some(
      (part) =>
        !part ||
        part.startsWith('.') ||
        /[. ]$/u.test(part) ||
        /[<>:"\\|?*]/u.test(part) ||
        Array.from(part).some((char) => char.charCodeAt(0) < 32) ||
        /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(part),
    )
  ) {
    throw new SkillError('技能内的文件路径无效')
  }
  return parts
}

export async function listSkillFiles(id: string): Promise<string[]> {
  const root = await skillDirectory(id)
  const manifest = await skillFile(root)
  const files = [relative(root, manifest)]
  async function visit(directory: string, prefix: string, depth: number) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (files.length >= MAX_SKILL_PACKAGE_FILES) return
      if (item.name.startsWith('.') || item.isSymbolicLink()) continue
      const path = prefix + item.name
      if (item.isDirectory() && depth < 31) {
        await visit(join(directory, item.name), `${path}/`, depth + 1)
      } else if (item.isFile() && path !== files[0]) {
        files.push(path)
      }
    }
  }
  await visit(root, '', 0)
  return files.sort((a, b) => a.localeCompare(b))
}

export async function readSkillDocument(id: string, path: string) {
  const parts = skillPathParts(path)
  if (!/\.md$/iu.test(path)) throw new SkillError('仅支持预览 Markdown 文件')
  let location = await skillDirectory(id)
  for (const [index, part] of parts.entries()) {
    location = join(location, part)
    const info = await lstat(location).catch(() => null)
    if (!info) throw new SkillError('技能文件不存在', 404)
    if (
      info.isSymbolicLink() ||
      (index === parts.length - 1
        ? !info.isFile() || info.size > MAX_BYTES
        : !info.isDirectory())
    ) {
      throw new SkillError('技能文件无效、过大或为符号链接')
    }
  }
  return { content: await readFile(location, 'utf8') }
}

export async function importSkillPackage(
  name: string,
  files: { path: string; file: File }[],
): Promise<Skill> {
  validateId(name)
  if (
    files.length > MAX_SKILL_PACKAGE_FILES ||
    files.reduce((bytes, entry) => bytes + entry.file.size, 0) >
      MAX_SKILL_PACKAGE_BYTES
  ) {
    throw new SkillError('技能包不能超过 20 MB 或 500 个文件')
  }

  const paths = new Map<string, { parts: string[]; file: File }>()
  for (const { path, file } of files) {
    const parts = skillPathParts(path)
    const key = path.toLowerCase()
    if (paths.has(key)) throw new SkillError('技能包中存在重名文件')
    paths.set(key, { parts, file })
  }
  const manifest = paths.get('skill.md')
  if (!manifest) throw new SkillError('请在技能包根目录放置 SKILL.md')
  if (manifest.file.size > MAX_BYTES)
    throw new SkillError('技能文件不能超过 256 KB')
  const content = await manifest.file.text()
  parseSkill(content)
  paths.delete('skill.md')

  await ensureSkillsDirectory()
  for (let index = 1; index <= 1000; index++) {
    const suffix = index === 1 ? '' : `-${index}`
    const id = `${name.slice(0, 100 - suffix.length)}${suffix}`
    const directory = join(skillsDirectory, id)
    try {
      await mkdir(directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    try {
      for (const { parts, file } of paths.values()) {
        const location = join(directory, ...parts)
        await mkdir(dirname(location), { recursive: true })
        await writeFile(location, new Uint8Array(await file.arrayBuffer()), {
          flag: 'wx',
        })
      }
      // Publish the manifest after its referenced files are in place.
      await writeFile(join(directory, 'SKILL.md'), content, { flag: 'wx' })
      return await readSkill(id)
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    }
  }
  throw new SkillError('同名技能数量过多，请修改技能名称后重试', 409)
}

export async function saveSkill(
  id: string,
  content: string,
  create = false,
  expectedRevision?: string,
): Promise<Skill> {
  validateId(id)
  parseSkill(content)
  await ensureSkillsDirectory()
  const directory = join(skillsDirectory, id)
  if (create) {
    try {
      await mkdir(directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new SkillError('技能文件夹已存在', 409)
      throw error
    }
    await writeFile(join(directory, 'SKILL.md'), content, { flag: 'wx' })
    return readSkill(id)
  }

  // Serialize edits to the same skill on case-insensitive filesystems.
  const key = directory.toLowerCase()
  const previous = manifestWrites.get(key)
  const write = (async () => {
    await previous?.catch(() => {})
    const path = await skillFile(await skillDirectory(id))
    const temporary = join(directory, `.skill-${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, content, { flag: 'wx' })
      if (
        expectedRevision !== undefined &&
        skillRevision(await readFile(path, 'utf8')) !== expectedRevision
      ) {
        throw new SkillError(
          '技能文件已在别处修改。当前草稿已保留，请复制草稿，再取消并打开最新版本。',
          409,
        )
      }
      await rename(temporary, path)
      return await readSkill(id)
    } finally {
      await unlink(temporary).catch(() => {})
    }
  })()
  manifestWrites.set(key, write)
  try {
    return await write
  } finally {
    if (manifestWrites.get(key) === write) manifestWrites.delete(key)
  }
}

/** 录制器保存新技能时只创建新目录；用独占创建处理同名和并发，保留已有技能。 */
export async function saveNewSkill(
  name: string,
  content: string,
): Promise<Skill> {
  validateId(name)
  parseSkill(content)
  for (let index = 1; index <= 1000; index++) {
    const suffix = index === 1 ? '' : `-${index}`
    const id = `${name.slice(0, 100 - suffix.length)}${suffix}`
    try {
      return await saveSkill(id, content, true)
    } catch (error) {
      if (!(error instanceof SkillError) || error.status !== 409) throw error
    }
  }
  throw new SkillError('同名技能数量过多，请修改技能名称后重试', 409)
}

export async function setSkillEnabled(
  id: string,
  enabled: boolean,
): Promise<Skill> {
  await readSkill(id)
  if (enabled && retiredSkillIds.has(id.toLowerCase()))
    throw new SkillError('此内置技能已停用，无法重新启用', 409)
  const marker = join(await skillDirectory(id), '.disabled')
  if (enabled)
    await unlink(marker).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  else
    await writeFile(marker, '', { flag: 'wx' }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      },
    )
  return readSkill(id)
}

export async function deleteSkill(id: string): Promise<void> {
  const directory = await skillDirectory(id)
  // Move the entire package out of the scanned root, preserving scripts/assets
  // for recovery and avoiding recursive deletion of user-provided paths.
  const trash = join(skillsDirectory, '.trash')
  await mkdir(trash, { recursive: true })
  const info = await lstat(trash)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new SkillError('技能回收目录无效')
  await rename(directory, join(trash, `${id}-${randomUUID()}`))
}
