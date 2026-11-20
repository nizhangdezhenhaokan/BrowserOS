import { randomUUID } from 'node:crypto'
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

interface SkillUsage {
  chat: number
  scheduled: number
}

const writes = new Map<string, Promise<void>>()

export async function readSkillUsage(manifest: string): Promise<SkillUsage> {
  const empty = { chat: 0, scheduled: 0 }
  const path = join(dirname(manifest), '.usage.json')
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > 1024) return empty
    const usage: SkillUsage = JSON.parse(await readFile(path, 'utf8'))
    if (
      Number.isSafeInteger(usage.chat) &&
      usage.chat >= 0 &&
      Number.isSafeInteger(usage.scheduled) &&
      usage.scheduled >= 0
    ) {
      return { chat: usage.chat, scheduled: usage.scheduled }
    }
  } catch {
    // Older skill packages have no usage file.
  }
  return empty
}

export async function recordSkillUsage(
  manifest: string,
  scheduled: boolean,
): Promise<void> {
  const previous = writes.get(manifest) ?? Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(async () => {
      const usage = await readSkillUsage(manifest)
      usage[scheduled ? 'scheduled' : 'chat'] += 1
      const directory = dirname(manifest)
      const temporary = join(directory, `.usage-${randomUUID()}.tmp`)
      try {
        await writeFile(temporary, JSON.stringify(usage), { flag: 'wx' })
        await rename(temporary, join(directory, '.usage.json'))
      } finally {
        await unlink(temporary).catch(() => {})
      }
    })
  writes.set(manifest, next)
  try {
    await next
  } finally {
    if (writes.get(manifest) === next) writes.delete(manifest)
  }
}
