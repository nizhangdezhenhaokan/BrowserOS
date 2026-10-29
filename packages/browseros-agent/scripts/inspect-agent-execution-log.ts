import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { serializeExecutionLog } from '../apps/server/src/lib/agent-execution-log'
import {
  EXECUTION_LOG_HTML_HEADER,
  executionLogEventHtml,
  readExecutionLogHtml,
} from '../apps/server/src/lib/agent-execution-log-html'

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
      if (!file.isFile() || !/\.(?:html|jsonl)$/.test(file.name)) continue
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
      'Usage: bun scripts/inspect-agent-execution-log.ts (--latest | --file PATH) [--type EVENT_TYPE] [--html --output PATH]',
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
    const source = await readFile(path, 'utf8')
    const lines = path.endsWith('.html') ? [] : source.split('\n')
    const events: unknown[] = path.endsWith('.html')
      ? readExecutionLogHtml(source)
      : []
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue
      try {
        const event = JSON.parse(line) as Record<string, unknown>
        events.push(event)
      } catch (error) {
        // A live writer may not have completed the last line yet.
        if (index !== lines.length - 1) throw error
      }
    }
    const filtered = type
      ? events.filter((event) => (event as { type?: string }).type === type)
      : events
    if (args.includes('--html')) {
      const output = resolve(
        option('--output') ??
          path.replace(/\.(?:jsonl|html)$/i, '.report.html'),
      )
      await writeFile(
        output,
        EXECUTION_LOG_HTML_HEADER +
          filtered
            .map((event) => executionLogEventHtml(serializeExecutionLog(event)))
            .join(''),
        { encoding: 'utf8', flag: 'wx', mode: 0o600 },
      )
      console.log(output)
    } else {
      console.log(JSON.stringify({ file: path, events: filtered }, null, 2))
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
