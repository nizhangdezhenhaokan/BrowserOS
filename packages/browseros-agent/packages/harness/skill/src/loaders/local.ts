import { createHash } from 'node:crypto'
import { opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { SKILL_ID_PATTERN } from '@browseros/harness-core-api/configuration-data'
import {
  type OpenWorkspaceFile,
  readLocalWorkspaceText,
} from '@browseros/harness-fs/backends/local-read'
import {
  captureWorkspaceRoot,
  sameIdentity,
} from '@browseros/harness-fs/scope/workspace-root'
import { parseSkillDocument } from './frontmatter'

export interface SkillRoot {
  readonly path: string
  readonly source: 'user' | 'bundled'
}

const MAX_ROOT_ENTRIES = 256

/** 摘要覆盖严格 UTF-8 读取交付的原 BOM、换行与正文。 */
export function skillDigest(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 适配 DeepSeek 的候选枚举。根与文件读复用已有文件身份和路径核对。 */
export async function discoverLocalSkills(
  spec: SkillRoot,
  rootIndex: number,
  maxBytes: number,
  signal: AbortSignal,
  openFile?: OpenWorkspaceFile,
  include?: (id: string) => boolean,
) {
  const assertActive = () => signal.throwIfAborted()
  assertActive()
  const root = await captureWorkspaceRoot(spec.path)
  assertActive()
  const names: string[] = []
  let count = 0
  const directory = await opendir(root.path)
  for await (const entry of directory) {
    assertActive()
    if (++count > MAX_ROOT_ENTRIES) throw new Error('技能目录枚举超出容量')
    if (
      entry.isDirectory() &&
      SKILL_ID_PATTERN.test(entry.name) &&
      (!include || include(entry.name))
    )
      names.push(entry.name)
  }
  const candidates = []
  for (const skillId of names.sort()) {
    const relativePath = join(skillId, 'SKILL.md')
    let document: Awaited<ReturnType<typeof readLocalWorkspaceText>>
    try {
      document = await readLocalWorkspaceText(
        root,
        relativePath,
        maxBytes,
        assertActive,
        openFile,
      )
    } catch (error) {
      assertActive()
      // 普通目录缺少技能文件是确定的空候选，其他读取失败使发布失败。
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      )
        continue
      throw error
    }
    const { name, description, modelInvocable } = parseSkillDocument(
      document.text,
    )
    const digest = skillDigest(document.text)
    const revision = skillDigest(
      JSON.stringify([
        spec.source,
        rootIndex,
        root.path,
        String(root.identity.dev),
        String(root.identity.ino),
        skillId,
        document.version,
        digest,
      ]),
    )
    const reference = Object.freeze({ skillId, revision, digest })
    candidates.push(
      Object.freeze({
        reference,
        name,
        description,
        modelInvocable,
        root,
        relativePath,
        fileVersion: document.version,
      }),
    )
  }
  assertActive()
  const currentRoot = await captureWorkspaceRoot(spec.path)
  assertActive()
  if (
    root.path !== currentRoot.path ||
    !sameIdentity(root.identity, currentRoot.identity)
  )
    throw new Error('技能根目录在刷新期间发生变化')
  return candidates
}
