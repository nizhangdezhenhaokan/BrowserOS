/** Offline browser test. A local proxy serves fixtures for the fixed OBS URL;
 * no request is forwarded to the real intranet or download service.
 * bun scripts/test-finance-rag-sources-browser.ts --browser D:/.../chrome.exe
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import puppeteer from '../apps/server/node_modules/puppeteer'

const flag = process.argv.indexOf('--browser')
assert(flag >= 0 && process.argv[flag + 1], '--browser is required')
const root = resolve(import.meta.dir, '..')
const directory = await mkdtemp(join(tmpdir(), 'finance-rag-sources-browser-'))
const output = join(directory, 'bundle')
await mkdir(output)
const built = await Bun.build({
  entrypoints: [
    join(root, 'apps/app/components/chat/__fixtures__/finance-rag-sources.tsx'),
  ],
  outdir: output,
  target: 'browser',
  minify: true,
  tsconfig: join(root, 'apps/app/tsconfig.json'),
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
})
assert(built.success, built.logs.join('\n'))
const gets: string[] = []
const proxy = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const url = new URL(request.url)
    if (url.pathname !== '/dwp-admin-file/download')
      return new Response(null, { status: 502 })
    assert.equal(request.method, 'GET')
    assert.equal(request.headers.get('authorization'), null)
    assert.equal(request.headers.get('referer'), null)
    const key = url.searchParams.get('fileKey') ?? ''
    gets.push(key)
    return new Response(`SOURCE VIEW FIXTURE: ${key}`, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  },
})
const assets = join(root, 'apps/app/dist/chrome-mv3/assets')
const css = (await readdir(assets)).find(
  (name) => name.startsWith('app-') && name.endsWith('.css'),
)
const ui = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const pathname = new URL(request.url).pathname
    if (pathname === '/fixture.js')
      return new Response(Bun.file(join(output, 'finance-rag-sources.js')))
    if (pathname === '/style.css' && css)
      return new Response(Bun.file(join(assets, css)))
    if (pathname !== '/') return new Response(null, { status: 404 })
    return new Response(
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/fixture.js"></script>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    )
  },
})
// Suppress the BrowserOS collection service without contacting any existing one.
const guard = createServer()
await new Promise<void>((resolve, reject) => {
  guard.once('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve()
    else reject(error)
  })
  guard.listen({ host: '127.0.0.1', port: 27084, exclusive: true }, resolve)
})
let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined
try {
  browser = await puppeteer.launch({
    executablePath: resolve(process.argv[flag + 1]),
    headless: true,
    userDataDir: join(directory, 'profile'),
    args: [
      '--no-first-run',
      '--disable-background-networking',
      '--disable-browseros-server',
      '--disable-browseros-server-updater',
      '--disable-browseros-extensions',
      `--proxy-server=${proxy.url.origin}`,
    ],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 480, height: 800 })
  await page.goto(ui.url.origin)
  await page.waitForSelector('section[aria-label="检索来源"]')
  assert.equal(await page.$$eval('section li', (items) => items.length), 3)
  assert.equal(await page.$$eval('section a', (links) => links.length), 2)
  assert.deepEqual(gets, [])
  await page.hover('section li:first-child button')
  await page.waitForFunction(() =>
    document.body.innerText.includes('点击查看源文件'),
  )
  assert.deepEqual(gets, [], 'render/hover must not download source files')
  await page.mouse.move(0, 0)
  for (const [index, expected] of [
    'docs/差旅费 办法.pdf',
    'docs/a & b.xlsx',
  ].entries()) {
    const targetPromise = browser.waitForTarget(
      (target) =>
        target
          .url()
          .startsWith('http://25.75.5.105:30000/dwp-admin-file/download') &&
        new URL(target.url()).searchParams.get('fileKey') === expected,
    )
    await page.click(`section li:nth-child(${index + 1}) a`)
    const target = await targetPromise
    const opened = await target.page()
    assert(opened)
    await opened.waitForFunction(() =>
      document.body.innerText.includes('SOURCE VIEW FIXTURE:'),
    )
    assert.equal(gets[index], expected)
    await opened.close()
  }
  assert.equal(gets.length, 2)
  console.log(
    'PASS: multiple source links, legacy fallback, no GET on render/hover, click-only GET, Chinese/encoded names, new tabs and no Authorization',
  )
} finally {
  await browser?.close()
  ui.stop(true)
  proxy.stop(true)
  if (guard.listening)
    await new Promise<void>((resolve) => guard.close(() => resolve()))
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  })
}
