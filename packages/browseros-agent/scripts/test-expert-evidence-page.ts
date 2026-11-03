/** Real extension messaging smoke test with synthetic data and a disposable profile. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import puppeteer from '../apps/server/node_modules/puppeteer'

const root = resolve(import.meta.dir, '..')
const app = join(root, 'apps/app')
const directory = await mkdtemp(join(tmpdir(), 'evidence-page-extension-'))
const screenshots = resolve(root, '../..', '.tmp')
await mkdir(screenshots, { recursive: true })
await writeFile(
  join(directory, 'styles.css'),
  'body{font:14px/1.8 sans-serif;margin:16px}.citation-tag{display:block;margin:8px 0;max-width:100%}svg{width:14px;height:14px}',
)
await writeFile(
  join(directory, 'fixture.html'),
  '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="styles.css"><div id="root"></div><script src="expert-evidence.js"></script>',
)
await writeFile(
  join(directory, 'content-entry.ts'),
  `import { registerExpertEvidenceOverlay } from ${JSON.stringify(join(app, 'lib/browseros/registerExpertEvidenceOverlay.ts'))}; registerExpertEvidenceOverlay();`,
)
await writeFile(
  join(directory, 'worker.js'),
  'chrome.runtime.onInstalled.addListener(() => {});',
)
await writeFile(
  join(directory, 'manifest.json'),
  JSON.stringify({
    manifest_version: 3,
    name: 'Evidence page test',
    version: '1.0',
    permissions: ['tabs'],
    background: { service_worker: 'worker.js' },
    content_scripts: [
      {
        matches: ['http://127.0.0.1/*'],
        js: ['content-entry.js'],
        run_at: 'document_idle',
      },
    ],
  }),
)
const build = await Bun.build({
  entrypoints: [
    join(app, 'components/chat/__fixtures__/expert-evidence.tsx'),
    join(directory, 'content-entry.ts'),
  ],
  outdir: directory,
  naming: '[name].[ext]',
  target: 'browser',
  minify: true,
  tsconfig: join(app, 'tsconfig.json'),
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
})
assert(build.success, build.logs.join('\n'))
assert(await Bun.file(join(directory, 'expert-evidence.js')).exists())
assert(await Bun.file(join(directory, 'content-entry.js')).exists())
const requests: string[] = []
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    requests.push(new URL(request.url).pathname)
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>模拟业务网页</title><style>body{background:#f6fafb;font:16px sans-serif}dialog{display:none!important}button{color:red!important}</style><h1>财务业务系统</h1><p>网页原有内容保持不变</p><button id="business-button">业务按钮</button>',
      { headers: { 'Content-Type': 'text/html;charset=utf-8' } },
    )
  },
})
const base = `http://127.0.0.1:${server.port}`
let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined
try {
  const browserArg = process.argv.indexOf('--browser')
  browser = await puppeteer.launch({
    executablePath:
      browserArg >= 0
        ? resolve(process.argv[browserArg + 1])
        : 'D:/src/chromium/src/out/Default_browseros_x64/chrome.exe',
    headless: true,
    userDataDir: join(directory, 'profile'),
    args: [
      `--disable-extensions-except=${directory}`,
      `--load-extension=${directory}`,
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--window-size=1280,1000',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  })
  const worker = await browser.waitForTarget(
    (target) =>
      target.type() === 'service_worker' && target.url().endsWith('/worker.js'),
  )
  const origin = worker.url().slice(0, worker.url().lastIndexOf('/'))
  const business = await browser.newPage()
  const other = await browser.newPage()
  await business.setViewport({ width: 900, height: 900 })
  await business.goto(`${base}/business`, { waitUntil: 'networkidle0' })
  await other.goto(`${base}/other`, { waitUntil: 'networkidle0' })
  const ui = await browser.newPage()
  await ui.setViewport({ width: 380, height: 900 })
  await ui.goto(`${origin}/fixture.html`)
  const tabId = await ui.evaluate(
    async (url) =>
      (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    `${base}/business`,
  )
  assert.equal(typeof tabId, 'number')
  await ui.goto(`${origin}/fixture.html?tabId=${tabId}`)
  await ui.waitForSelector('#finish-reply')
  console.log('Fixture loaded; testing extension-to-page routing')
  await ui.click('#finish-reply')
  await ui.waitForSelector('[data-expert-evidence-tags] button')
  const cdp = await business.createCDPSession()
  // DevTools can inspect a closed shadow root without exposing it to the business page.
  const inspect = async () => {
    const { root: documentNode } = await cdp.send('DOM.getDocument', {
      depth: -1,
      pierce: true,
    })
    const findDialog = (
      node: typeof documentNode,
    ): typeof documentNode | undefined => {
      if (node.localName === 'dialog' && node.attributes?.includes('open'))
        return node
      for (const child of [
        ...(node.children ?? []),
        ...(node.shadowRoots ?? []),
      ]) {
        const found = findDialog(child)
        if (found) return found
      }
    }
    const node = findDialog(documentNode)
    if (!node) return null
    const { object } = await cdp.send('DOM.resolveNode', {
      nodeId: node.nodeId,
    })
    const { result } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: `function() { const b=this.getBoundingClientRect(); return {text:this.textContent,x:b.x,y:b.y,right:b.right,bottom:b.bottom,overflow:this.scrollWidth-this.clientWidth,links:this.querySelectorAll('a,[download]').length,scripts:this.querySelectorAll('script,img').length,close:(()=>{const b=this.querySelector('button').getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()}; }`,
      returnByValue: true,
    })
    return result.value as {
      text: string
      x: number
      y: number
      right: number
      bottom: number
      overflow: number
      links: number
      scripts: number
      close: { x: number; y: number }
    }
  }
  const waitDialog = async (text?: string) => {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const result = await inspect()
      if (result && (!text || result.text.includes(text))) return result
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error('Page evidence dialog did not open')
  }
  const tags = '[data-expert-evidence-tags] button'
  assert.equal((await ui.$$(tags)).length, 2)
  await ui.click(`${tags}:first-child`)
  let detail = await waitDialog()
  assert(detail.text.includes('第七章 报销管理'))
  assert(detail.text.includes('第一章 总则'))
  assert(detail.text.includes('票据遗失需提供证明'))
  assert(
    detail.text.includes('<script>window.__evidenceInjected = true</script>'),
  )
  assert.equal(detail.scripts, 0)
  assert.equal(detail.links, 0)
  assert.equal(
    await ui.$('[role="dialog"]'),
    null,
    'No sidebar dialog on a supported page',
  )
  assert.equal(
    await other.$('#browseros-expert-evidence-host'),
    null,
    'Do not route to the active unrelated tab',
  )
  assert.equal(
    await business.$eval(
      '#browseros-expert-evidence-host',
      (node) => node.shadowRoot,
    ),
    null,
  )
  assert.equal(
    await business.evaluate(
      () =>
        (window as unknown as { __evidenceInjected?: boolean })
          .__evidenceInjected,
    ),
    undefined,
  )
  assert(
    detail.right <= 900 &&
      detail.x >= 0 &&
      detail.bottom <= 900 &&
      detail.overflow <= 1,
  )
  await business.screenshot({
    path: join(screenshots, 'expert-evidence-webpage.png'),
    captureBeyondViewport: false,
  })
  await ui.click(`${tags}:last-child`)
  detail = await waitDialog('第二十一条 防护与应急资金专项列支')
  assert(detail.text.includes('第二十一条 防护与应急资金专项列支'))
  assert(!detail.text.includes('票据遗失'))
  await business.setViewport({ width: 380, height: 650 })
  detail = await waitDialog()
  assert(
    detail.x >= 0 &&
      detail.right <= 380 &&
      detail.bottom <= 650 &&
      detail.overflow <= 1,
  )
  await business.screenshot({
    path: join(screenshots, 'expert-evidence-webpage-narrow.png'),
    captureBeyondViewport: false,
  })
  await business.keyboard.press('Escape')
  assert.equal(await inspect(), null)
  await ui.click(`${tags}:first-child`)
  detail = await waitDialog()
  await business.mouse.click(detail.close.x, detail.close.y)
  assert.equal(await inspect(), null)
  await ui.click(`${tags}:last-child`)
  await waitDialog()
  await ui.click('#switch-conversation')
  await business.waitForFunction(
    () => !document.getElementById('browseros-expert-evidence-host'),
  )
  assert.equal(await inspect(), null)
  await ui.click('#switch-conversation')
  await ui.click(`${tags}:last-child`)
  await waitDialog()
  await business.reload({ waitUntil: 'networkidle0' })
  assert.equal(await inspect(), null)
  await ui.click(`${tags}:first-child`)
  await waitDialog()
  await ui.click('#switch-conversation')
  await business.waitForFunction(
    () => !document.getElementById('browseros-expert-evidence-host'),
  )
  // A protected page has no content script: the local dialog remains available.
  await business.goto('chrome://version')
  await ui.click('#switch-conversation')
  await ui.click(`${tags}:first-child`)
  await ui.waitForSelector('[role="dialog"]')
  assert(
    (await ui.$eval('[role="dialog"]', (node) => node.textContent))?.includes(
      '当前页面无法展示网页浮层',
    ),
  )
  assert(
    requests.every((path) =>
      ['/business', '/other', '/favicon.ico'].includes(path),
    ),
    JSON.stringify(requests),
  )
  console.log(
    'PASS: real extension-to-content messaging, owning tab, all slices, file switch, closed shadow DOM, CSS isolation, narrow viewport, Esc/X, conversation cleanup, navigation/reopen, protected-page fallback, inert text and no downloads',
  )
  console.log(`Screenshots: ${screenshots}`)
} catch (error) {
  console.error(error)
  throw error
} finally {
  await browser?.close()
  server.stop(true)
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 300,
  })
}
