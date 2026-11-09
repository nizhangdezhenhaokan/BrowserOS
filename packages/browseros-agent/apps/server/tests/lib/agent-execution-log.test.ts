import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import {
  AgentExecutionLog,
  type AgentExecutionLogEvent,
  serializeExecutionLog,
} from '../../src/lib/agent-execution-log'
import {
  buildExecutionLogHtmlHeader,
  readExecutionLogHtml,
} from '../../src/lib/agent-execution-log-html'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'agent-execution-log-test-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('production agent execution logs', () => {
  it.each(['\n', '\r\n', '\r'])(
    'uses the browser-normalized script bytes for CSP with %j line endings',
    (newline) => {
      const html = buildExecutionLogHtmlHeader(
        [
          'document.addEventListener("DOMContentLoaded", () => {',
          '  console.log("日志");',
          '});',
          '',
        ].join(newline),
      )
      const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
      expect(script).toBeDefined()
      if (script === undefined) throw new Error('Missing inline viewer script')
      const browserScript = script.replace(/\r\n?/g, '\n')
      const hash = createHash('sha256').update(browserScript).digest('base64')
      expect(html).toContain(`script-src 'sha256-${hash}'`)
      expect(script).not.toContain('\r')
      expect(html).not.toContain("script-src 'unsafe-inline'")
    },
  )

  it('writes ordered, complete UTF-8 events separately for each turn', async () => {
    const first = new AgentExecutionLog(
      'conversation',
      'turn-1',
      true,
      directory,
    )
    const second = new AgentExecutionLog(
      'conversation',
      'turn-2',
      true,
      directory,
    )
    const text = '财务资料：'.repeat(20_000)
    for (let index = 0; index < 100; index++) {
      first.record(
        'model-stream',
        { index, text: index === 0 ? text : '片段' },
        1,
      )
    }
    second.record('run-start', { message: '另一轮提问' })
    await Promise.all([first.finish('completed'), second.finish('failed')])
    const events = await readEvents(first)
    expect(events).toHaveLength(101)
    expect(events.map((event) => event.sequence)).toEqual(
      Array.from({ length: 101 }, (_, index) => index + 1),
    )
    expect(events[0].data).toEqual({ index: 0, text })
    expect(events.every((event) => event.runId === 'turn-1')).toBe(true)
    expect(events.at(-1)?.data).toEqual({ status: 'completed' })
    expect(dirname(first.path)).toBe(dirname(second.path))
    expect(first.path.endsWith('.html')).toBe(true)
    expect((await readdir(dirname(first.path))).sort()).toEqual([
      'turn-1.html',
      'turn-2.html',
    ])
    const html = await readFile(first.path, 'utf8')
    expect(html).toStartWith('<!doctype html>')
    expect(html).toContain('智能体执行日志')
    expect(html).not.toContain('__VIEWER_SCRIPT__')
    expect((await readEvents(second)).map((event) => event.type)).toEqual([
      'run-start',
      'run-end',
    ])
  })

  it('does not create files when recording is disabled', async () => {
    const log = new AgentExecutionLog('conversation', 'turn', false, directory)
    log.record('run-start', { message: 'private' })
    await log.finish('completed')
    expect(await readdir(directory)).toEqual([])
  })

  it('keeps interrupted logs readable and treats embedded HTML as inert data', async () => {
    const log = new AgentExecutionLog(
      'conversation',
      'interrupted',
      true,
      directory,
    )
    const message =
      '</script><img src=x onerror="window.injected=true"><script>window.injected=true</script> & 中文'
    log.record('run-start', { message, password: 'credential-private' })
    log.record('model-stream', { type: 'text-delta', delta: '部分结果' }, 1)
    await log.flush()
    const html = await readFile(log.path, 'utf8')
    expect(readExecutionLogHtml(html)).toHaveLength(2)
    expect(readExecutionLogHtml(html)[0].data).toEqual({
      message,
      password: '[REDACTED]',
    })
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('credential-private')
    expect(
      readExecutionLogHtml(
        `${html}<script type="application/json" data-agent-execution-event>{"unfinished":`,
      ),
    ).toHaveLength(2)
    await Promise.all([log.finish('aborted'), log.finish('aborted')])
    expect(
      (await readEvents(log)).filter((event) => event.type === 'run-end'),
    ).toHaveLength(1)
  })

  it('contains paths and treats write failures as non-fatal', async () => {
    const log = new AgentExecutionLog(
      '../outside',
      '../../turn',
      true,
      directory,
    )
    log.record('run-start', { message: 'test' })
    await log.finish('completed')
    expect(relative(directory, log.path).startsWith('..')).toBe(false)
    expect((await readEvents(log))[0].conversationId).toBe('../outside')
    const blocked = join(directory, 'not-a-directory')
    await writeFile(blocked, 'existing')
    const failed = new AgentExecutionLog('conversation', 'turn', true, blocked)
    failed.record('run-start', { message: 'cannot write' })
    await expect(failed.finish('completed')).resolves.toBeUndefined()
    expect(await readFile(blocked, 'utf8')).toBe('existing')
  })

  it('redacts credential fields and Python arguments while retaining tool definitions', () => {
    const serialized = serializeExecutionLog({
      password: 'credential-one',
      apiKey: 'credential-two',
      input: JSON.stringify({
        password: 'credential-three',
        account: '刘世琨',
      }),
      arguments: [
        '--password',
        'credential-four',
        '--password=credential-five',
        '--json',
        '{"password":"credential-six"}',
      ],
      properties: { password: { type: 'string', description: 'Password' } },
      text: '不含密码的完整消息',
    })
    expect(serialized).not.toContain('credential-')
    const parsed = JSON.parse(serialized)
    expect(parsed.text).toBe('不含密码的完整消息')
    expect(JSON.parse(parsed.input)).toEqual({
      password: '[REDACTED]',
      account: '刘世琨',
    })
    expect(parsed.properties.password).toEqual({
      type: 'string',
      description: 'Password',
    })
  })

  it('retains binary data and error causes and tolerates circular values', () => {
    const cyclic: unknown[] = []
    cyclic.push(cyclic)
    const value = { marker: 'shared' }
    const parsed = JSON.parse(
      serializeExecutionLog({
        binary: new Uint8Array([1, 2, 255]),
        error: new Error('tool failed', { cause: new Error('root cause') }),
        cyclic,
        repeated: [value, value],
      }),
    )
    expect(parsed.binary).toEqual({ encoding: 'base64', data: 'AQL/' })
    expect(parsed.error.message).toBe('tool failed')
    expect(parsed.error.cause.message).toBe('root cause')
    expect(parsed.cyclic).toEqual(['[Circular]'])
    expect(parsed.repeated).toEqual([value, value])
  })
})

async function readEvents(
  log: AgentExecutionLog,
): Promise<AgentExecutionLogEvent[]> {
  return readExecutionLogHtml(await readFile(log.path, 'utf8'))
}
