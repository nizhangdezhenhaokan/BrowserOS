/** Verify the standalone report offline in an isolated browser profile.
 * bun scripts/test-agent-execution-log-browser.ts --browser PATH [--file REPORT]
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import puppeteer from '../apps/server/node_modules/puppeteer'
import { AgentExecutionLog } from '../apps/server/src/lib/agent-execution-log'
import { readExecutionLogHtml } from '../apps/server/src/lib/agent-execution-log-html'

const args = process.argv.slice(2)
const browserIndex = args.indexOf('--browser')
assert(
  browserIndex !== -1 && args[browserIndex + 1],
  '--browser PATH is required',
)
const directory = await mkdtemp(join(tmpdir(), 'agent-log-viewer-browser-'))
const injection =
  '</script><img src=x onerror="window.__logInjected=true"><script>window.__logInjected=true</script>'
const log = new AgentExecutionLog('viewer-test', 'completed', true, directory)
log.record('run-start', { message: '请查询任务状态' })
log.record(
  'model-request',
  {
    provider: 'fixture',
    model: 'fixture-model',
    messages: [{ role: 'system', content: `仅处理资料\n${injection}` }],
  },
  1,
)
log.record(
  'tool-call',
  {
    toolName: 'run_python',
    input: { scenario: 'finance', password: 'fixture-private-password' },
  },
  1,
)
log.record(
  'tool-result',
  {
    toolName: 'run_python',
    durationMs: 1250,
    result: {
      output: {
        isError: false,
        exitCode: 0,
        standardOutput: JSON.stringify({
          success: true,
          processed: 0,
          message: '请求已受理，已进入后台处理队列',
        }),
      },
    },
  },
  1,
)
log.record('model-stream', { type: 'text-delta', delta: '部分回复' }, 1)
log.record(
  'model-response',
  { text: `请求已受理。${injection}`, status: 'completed' },
  1,
)
await log.finish('completed')
const failed = new AgentExecutionLog('viewer-test', 'failed', true, directory)
failed.record('run-start', { message: '失败场景' })
failed.record('run-error', { error: new Error('模拟连接失败') })
await failed.finish('failed')
const partial = new AgentExecutionLog('viewer-test', 'partial', true, directory)
partial.record('run-start', { message: '中断前的记录' })
await partial.flush()
const direct = new AgentExecutionLog('viewer-test', 'direct', true, directory)
direct.record('run-start', { message: '知识库流式正文及程序来源' })
direct.record(
  'assistant-response',
  {
    agentId: 'fixture-expert',
    taskId: 'fixture-task',
    text: '主模型流式正文\n\n**依据来源：**\n\n- 制度.pdf [查看源文件](<http://25.75.5.105:30000/dwp-admin-file/download?fileKey=docs/a%20b.pdf>)',
  },
  1,
)
await direct.finish('completed')

const browser = await puppeteer.launch({
  executablePath: resolve(args[browserIndex + 1]),
  headless: true,
  userDataDir: join(directory, 'profile'),
  args: [
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-extensions',
  ],
})
try {
  const page = await browser.newPage()
  const errors: string[] = []
  const remoteRequests: string[] = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) {
      remoteRequests.push(request.url())
      void request.abort()
    } else void request.continue()
  })
  await page.setViewport({ width: 1280, height: 900 })
  await page.goto(pathToFileURL(log.path).href, { waitUntil: 'load' })
  const countVisible = () =>
    page.$$eval('.record:not([hidden])', (rows) => rows.length)
  assert.equal(
    await page.$eval('#question', (element) => element.textContent),
    '请查询任务状态',
  )
  assert.equal(await countVisible(), 6)
  assert.equal(
    await page.$eval('#stats .stat strong', (element) => element.textContent),
    '对话完成',
  )
  assert(
    (await page.$eval('#flow', (element) => element.textContent))?.includes(
      '已进入后台处理队列',
    ),
  )
  await page.select('#event-type', 'model-stream')
  assert.equal(await countVisible(), 1)
  await page.select('#event-type', '')
  await page.click('#show-stream')
  assert.equal(await countVisible(), 7)
  await page.type('#search', 'run_python')
  assert.equal(await countVisible(), 2)
  await page.click('#expand')
  await page.waitForFunction(
    () => document.querySelectorAll('.record[open] .body').length === 2,
  )
  await page.click('.record[data-type="tool-result"] .raw summary')
  await page.waitForSelector('.record[data-type="tool-result"] .raw .json')
  assert(
    (
      await page.$eval(
        '.record[data-type="tool-result"] .raw .json',
        (element) => element.textContent,
      )
    )?.includes('standardOutput'),
  )
  const input = await page.$eval(
    '.record[data-type="tool-call"] .body .json',
    (element) => element.textContent,
  )
  assert(input?.includes('[REDACTED]'))
  assert(!input?.includes('fixture-private-password'))
  await page.click('#collapse')
  assert.equal(await page.$$eval('.record[open]', (rows) => rows.length), 0)
  await page.$eval('#search', (element) => {
    ;(element as HTMLInputElement).value = ''
    element.dispatchEvent(new Event('input'))
  })
  await page.select('#step', '1')
  assert.equal(await countVisible(), 5)
  await page.select('#step', '')
  await page.click('#expand')
  await page.waitForFunction(
    () => document.querySelectorAll('.record[open] .body').length === 7,
  )
  assert.equal(
    await page.evaluate(
      () => (window as unknown as { __logInjected?: boolean }).__logInjected,
    ),
    undefined,
  )
  assert.equal(await page.$('img'), null)

  await page.goto(pathToFileURL(direct.path).href, { waitUntil: 'load' })
  assert(
    (await page.$eval('#flow', (element) => element.textContent))?.includes(
      '最终回复（程序附来源）',
    ),
  )
  await page.click('.record[data-type="assistant-response"] summary')
  await page.waitForSelector('.record[data-type="assistant-response"] .body')
  const directBody = await page.$eval(
    '.record[data-type="assistant-response"] .body',
    (element) => element.textContent,
  )
  assert(directBody?.includes('主模型流式正文'))
  assert(
    directBody?.includes(
      'http://25.75.5.105:30000/dwp-admin-file/download?fileKey=docs/a%20b.pdf',
    ),
  )

  for (const [file, state] of [
    [failed.path, '执行失败'],
    [partial.path, '执行中 / 未记录结束'],
  ]) {
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load' })
    assert.equal(
      await page.$eval('#stats .stat strong', (element) => element.textContent),
      state,
    )
  }
  const fileIndex = args.indexOf('--file')
  const reportPath = fileIndex === -1 ? log.path : resolve(args[fileIndex + 1])
  await page.goto(pathToFileURL(reportPath).href, { waitUntil: 'load' })
  const events = readExecutionLogHtml(await readFile(reportPath, 'utf8'))
  assert.equal(
    await page.$$eval('.record', (rows) => rows.length),
    events.length,
  )
  const artifacts = resolve(import.meta.dir, '../../../.tmp')
  await mkdir(artifacts, { recursive: true })
  await page.screenshot({
    path: join(artifacts, 'agent-log-desktop.png'),
    fullPage: false,
  })
  await page.setViewport({ width: 390, height: 844 })
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    'Report overflows a narrow viewport',
  )
  await page.screenshot({
    path: join(artifacts, 'agent-log-mobile.png'),
    fullPage: false,
  })
  assert.deepEqual(errors, [])
  assert.deepEqual(remoteRequests, [])
  console.log(
    JSON.stringify({
      passed: true,
      sampleEvents: events.length,
      checks: [
        'summary',
        'search',
        'type filter',
        'step filter',
        'stream visibility',
        'expand/collapse',
        'raw data',
        'redaction',
        'inert HTML',
        'failed/partial runs',
        'streaming answer and programmatic sources',
        'offline',
        'mobile layout',
      ],
    }),
  )
} finally {
  await browser.close()
  assert.equal(dirname(directory), resolve(tmpdir()))
  await rm(directory, { recursive: true, force: true })
}
