import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
function option(name: string) {
  const index = args.indexOf(name)
  if (index < 0) return undefined
  const value = args[index + 1]
  if (!value || value.startsWith('--'))
    throw new Error(`${name} requires a value`)
  return value
}

async function latestLog(root: string): Promise<string> {
  const candidates: { path: string; modified: number }[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    const directory = join(root, entry.name)
    for (const file of await readdir(directory, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue
      const path = join(directory, file.name)
      candidates.push({ path, modified: (await stat(path)).mtimeMs })
    }
  }
  candidates.sort((a, b) => b.modified - a.modified)
  if (!candidates[0])
    throw new Error(`No agent execution logs found in ${root}`)
  return candidates[0].path
}

try {
  if (
    args.includes('--help') ||
    (!args.includes('--latest') && !args.includes('--file'))
  ) {
    console.log(
      'Usage: bun scripts/inspect-agent-execution-log.ts (--latest | --file PATH) [--type EVENT_TYPE]',
    )
  } else {
    const file = option('--file')
    const type = option('--type')
    const path = file
      ? resolve(file)
      : await latestLog(
          join(
            process.env.BROWSEROS_DIR?.trim() || join(homedir(), '.browseros'),
            'agent-execution-logs',
          ),
        )
    const lines = (await readFile(path, 'utf8')).split('\n')
    const events: Record<string, unknown>[] = []
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue
      try {
        const event = JSON.parse(line) as Record<string, unknown>
        if (!type || event.type === type) events.push(event)
      } catch (error) {
        // A live writer may not have completed the last line yet.
        if (index !== lines.length - 1) throw error
      }
    }
    console.log(JSON.stringify({ file: path, events }, null, 2))
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
