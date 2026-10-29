import { createHash } from 'node:crypto'
import { appendFile, lstat, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  EXECUTION_LOG_HTML_HEADER,
  executionLogEventHtml,
} from './agent-execution-log-html'
import { getBrowserosDir } from './browseros-dir'
import { logger } from './logger'

export interface AgentExecutionLogEvent {
  version: 1
  timestamp: string
  sequence: number
  conversationId: string
  runId: string
  step?: number
  type: string
  data: unknown
}

const SECRET_KEY =
  /^(?:api[-_]?key|authorization|proxy-authorization|password|passwd|secret|secret[-_]?access[-_]?key|session[-_]?token|access[-_]?token|refresh[-_]?token)$/i
const SECRET_ARGUMENT =
  /^--(?:password|passwd|api[-_]?key|token|secret)(?:=|$)/i

/** Retains message text and binary payloads; omits recognizable credential fields. */
export function serializeExecutionLog(value: unknown): string {
  return JSON.stringify(logValue(value, new Set())) ?? 'null'
}

function logValue(value: unknown, ancestors: Set<object>, key = ''): unknown {
  if (SECRET_KEY.test(key) && (typeof value !== 'object' || value === null))
    return '[REDACTED]'
  if (typeof value === 'bigint') return value.toString()
  if (
    typeof value === 'string' &&
    /"(?:password|passwd|api[_-]?key|secret|access_token|refresh_token)"\s*:/i.test(
      value,
    )
  ) {
    try {
      return serializeExecutionLog(JSON.parse(value))
    } catch {
      // Interrupted tool JSON may end halfway through a credential value.
      return value.replace(
        /("(?:password|passwd|api[_-]?key|secret|access_token|refresh_token)"\s*:\s*)("(?:\\.|[^"\\])*(?:"|$)|[^\s,}\]]+)/gi,
        '$1"[REDACTED]"',
      )
    }
  }
  if (!value || typeof value !== 'object') return value
  if (value instanceof Uint8Array)
    return { encoding: 'base64', data: Buffer.from(value).toString('base64') }
  if (value instanceof URL) return value.href
  if (value instanceof Date) return value.toISOString()
  if (ancestors.has(value)) return '[Circular]'
  ancestors.add(value)
  try {
    if (value instanceof Error) {
      return {
        ...Object.fromEntries(
          Object.entries(value).map(([field, item]) => [
            field,
            logValue(item, ancestors, field),
          ]),
        ),
        name: value.name,
        message: value.message,
        stack: value.stack,
        cause: logValue(value.cause, ancestors),
      }
    }
    if (Array.isArray(value)) {
      return value.map((entry: unknown, index: number) => {
        const previous = value[index - 1]
        if (
          typeof previous === 'string' &&
          SECRET_ARGUMENT.test(previous) &&
          !previous.includes('=')
        )
          return '[REDACTED]'
        if (
          typeof entry === 'string' &&
          SECRET_ARGUMENT.test(entry) &&
          entry.includes('=')
        )
          return `${entry.slice(0, entry.indexOf('='))}=[REDACTED]`
        return logValue(entry, ancestors)
      })
    }
    return Object.fromEntries(
      Object.entries(value).map(([field, item]) => [
        field,
        logValue(item, ancestors, field),
      ]),
    )
  } finally {
    ancestors.delete(value)
  }
}

function safePathPart(value: string): string {
  return /^[a-zA-Z0-9_-]{1,100}$/.test(value)
    ? value
    : createHash('sha256').update(value).digest('hex')
}

/** One append-only, offline HTML report per question/turn, independent of frontend state. */
export class AgentExecutionLog {
  readonly path: string
  step = 0
  private sequence = 0
  private pending: string[] = []
  private writing?: Promise<void>
  private initialized = false
  private failed = false
  private ended = false

  constructor(
    readonly conversationId: string,
    readonly runId: string,
    readonly enabled: boolean,
    private directory = join(getBrowserosDir(), 'agent-execution-logs'),
  ) {
    this.directory = join(
      directory,
      `conversation-${safePathPart(conversationId)}`,
    )
    this.path = join(this.directory, `${safePathPart(runId)}.html`)
  }

  record(type: string, data: unknown, step?: number): void {
    if (!this.enabled || this.failed) return
    try {
      this.pending.push(
        executionLogEventHtml(
          serializeExecutionLog({
            version: 1,
            timestamp: new Date().toISOString(),
            sequence: ++this.sequence,
            conversationId: this.conversationId,
            runId: this.runId,
            step,
            type,
            data,
          } satisfies AgentExecutionLogEvent),
        ),
      )
      this.writing ??= this.drain()
    } catch (error) {
      this.warn(error)
    }
  }

  async finish(status: string): Promise<void> {
    if (!this.ended) {
      this.ended = true
      this.record('run-end', { status })
    }
    await this.flush()
  }

  async flush(): Promise<void> {
    await this.writing
  }

  private async drain(): Promise<void> {
    try {
      if (!this.initialized) {
        await mkdir(this.directory, { recursive: true, mode: 0o700 })
        const info = await lstat(this.directory)
        if (!info.isDirectory() || info.isSymbolicLink())
          throw new Error('Execution log directory must be a real directory')
        await writeFile(this.path, EXECUTION_LOG_HTML_HEADER, {
          encoding: 'utf8',
          flag: 'wx',
          mode: 0o600,
        })
        this.initialized = true
        logger.info('Agent execution log started', {
          conversationId: this.conversationId,
          runId: this.runId,
          path: this.path,
        })
      }
      while (this.pending.length) {
        await appendFile(this.path, this.pending.splice(0).join(''), {
          encoding: 'utf8',
          mode: 0o600,
        })
      }
    } catch (error) {
      this.failed = true
      this.pending = []
      this.warn(error)
    } finally {
      this.writing = undefined
    }
  }

  private warn(error: unknown): void {
    logger.warn('Unable to write agent execution log', {
      path: this.path,
      error: String(error),
    })
  }
}
