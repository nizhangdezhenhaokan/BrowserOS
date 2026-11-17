import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'

type FileRecord = {
  path: string
  size: number
  sha256: string
  executable: boolean
}

async function fileRecord(root: string, path: string): Promise<FileRecord> {
  const file = join(root, path)
  const stat = await lstat(file)
  if (!stat.isFile())
    throw new Error(`Expected a regular recorder file: ${file}`)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return {
    path,
    size: stat.size,
    sha256: hash.digest('hex'),
    executable: Boolean(stat.mode & 0o111),
  }
}

async function records(root: string, entries: string[]): Promise<FileRecord[]> {
  const files: FileRecord[] = []
  const visit = async (path: string): Promise<void> => {
    const stat = await lstat(join(root, path))
    if (stat.isDirectory()) {
      for (const name of (await readdir(join(root, path))).sort()) {
        await visit(path ? `${path}/${name}` : name)
      }
    } else {
      files.push(await fileRecord(root, path))
    }
  }
  for (const entry of [...entries].sort()) await visit(entry)
  return files
}

// Hash the actual copied inputs, not Git HEAD: uncommitted edits must invalidate
// the cache, while unrelated changes elsewhere in the monorepo should not.
export async function recorderCacheKey(options: {
  source: string
  entries: string[]
  tools: Record<string, string>
  recipe: string[]
}): Promise<string> {
  const inputs = await records(options.source, options.entries)
  const recipe = await Promise.all(options.recipe.map((file) => readFile(file)))
  return createHash('sha256')
    .update(
      JSON.stringify({
        schema: 1,
        tools: Object.entries(options.tools).sort(),
        inputs,
      }),
    )
    .update(
      JSON.stringify(
        recipe.map((bytes) => createHash('sha256').update(bytes).digest('hex')),
      ),
    )
    .digest('hex')
}

async function validCache(entry: string, key: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(
      await readFile(join(entry, 'manifest.json'), 'utf8'),
    )
    if (
      manifest.schema !== 1 ||
      manifest.key !== key ||
      !manifest.files?.length
    )
      return false
    const actual = await records(join(entry, 'runtime'), [''])
    return JSON.stringify(actual) === JSON.stringify(manifest.files)
  } catch {
    // Missing, malformed, linked or unreadable cache entries must rebuild.
    return false
  }
}

export async function stageCachedRecorder(options: {
  cacheRoot: string
  key: string
  destination: string
  build: (destination: string) => Promise<void>
  verify: (destination: string) => Promise<void>
}): Promise<'hit' | 'built'> {
  const { cacheRoot, key, destination, build, verify } = options
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid recorder cache key')
  const entry = join(cacheRoot, key)
  const runtime = join(entry, 'runtime')
  let reusable = await validCache(entry, key)
  if (reusable) {
    // Verify before copying too: failed runtime verification must rebuild.
    try {
      await verify(runtime)
    } catch {
      reusable = false
    }
    if (reusable) {
      await rm(destination, { recursive: true, force: true })
      await cp(runtime, destination, { recursive: true })
      await verify(destination)
      console.log(`  Skill recorder cache hit: ${key.slice(0, 12)}`)
      return 'hit'
    }
  }

  // Build privately, then publish a complete, verified runtime atomically.
  // A failed build can never become a cache hit on the next attempt.
  await rm(entry, { recursive: true, force: true })
  await mkdir(cacheRoot, { recursive: true })
  const pending = await mkdtemp(join(cacheRoot, '.building-'))
  try {
    console.log(`  Skill recorder cache miss: ${key.slice(0, 12)}; building...`)
    const staged = join(pending, 'runtime')
    await build(staged)
    await verify(staged)
    const files = await records(staged, [''])
    if (!files.length)
      throw new Error('Recorder build produced an empty runtime')
    await writeFile(
      join(pending, 'manifest.json'),
      JSON.stringify({ schema: 1, key, files }),
    )
    try {
      await rename(pending, entry)
    } catch (error) {
      // Another build may have published the same key while we were building.
      if (!(await validCache(entry, key))) throw error
    }
    await rm(destination, { recursive: true, force: true })
    await cp(runtime, destination, { recursive: true })
    await verify(destination)
    return 'built'
  } finally {
    await rm(pending, { recursive: true, force: true })
  }
}
