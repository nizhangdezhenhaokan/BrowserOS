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
    protocolTimeout: 30_000,
    userDataDir: join(directory, 'profile'),
    args: [
      `--disable-extensions-except=${directory}`,
      `--load-extension=${directory}`,
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--window-size=2048,1200',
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
  const clickUI = async (selector: string) => {
    await ui.bringToFront()
    await ui.click(selector)
  }
  const resizeBusiness = async (width: number, height: number) => {
    await business.bringToFront()
    await business.setViewport({ width, height })
    await business.evaluate(() => new Promise(requestAnimationFrame))
  }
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
  await clickUI('#finish-reply')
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
      functionDeclaration: `function() { const b=this.getBoundingClientRect(),m=this.querySelector('main'); return {text:this.textContent,x:b.x,y:b.y,width:b.width,height:b.height,right:b.right,bottom:b.bottom,bottomGap:b.bottom-m.lastElementChild.getBoundingClientRect().bottom,overflow:this.scrollWidth-this.clientWidth,scrollable:m.scrollHeight>m.clientHeight,icons:[...this.querySelectorAll('h3 svg')].map(n=>n.innerHTML),links:this.querySelectorAll('a,[download]').length,scripts:this.querySelectorAll('script,img').length,handle:{x:b.x+40,y:b.y+20},close:(()=>{const b=this.querySelector('button').getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()}; }`,
      returnByValue: true,
    })
    return result.value as {
      text: string
      x: number
      y: number
      width: number
      height: number
      right: number
      bottom: number
      bottomGap: number
      overflow: number
      links: number
      scripts: number
      scrollable: boolean
      icons: string[]
      handle: { x: number; y: number }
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
  await clickUI(`${tags}:first-child`)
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
    detail.width,
    320,
    'Keep the reading minimum at a 900px viewport',
  )
  assert.equal(detail.height, 400, 'Long evidence reaches the height limit')
  assert(detail.scrollable, 'Long evidence scrolls inside the compact dialog')
  assert(detail.icons[0].includes('<polyline points="14 2 14 8 20 8"'))
  assert(detail.icons[1].includes('M4 19.5A2.5 2.5 0 0 1 6.5 17H20'))
  assert.equal((detail.icons[2].match(/<line /g) ?? []).length, 6)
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
  await business.bringToFront()
  const drag = async (x: number, y: number) => {
    await business.bringToFront()
    const before = await waitDialog()
    await business.mouse.move(before.handle.x, before.handle.y)
    await business.mouse.down()
    await business.mouse.move(before.handle.x + x, before.handle.y + y, {
      steps: 6,
    })
    await business.mouse.up()
    return waitDialog()
  }
  const original = detail
  detail = await drag(-150, 60)
  assert(Math.abs(detail.x - (original.x - 150)) < 1)
  assert(Math.abs(detail.y - (original.y + 60)) < 1)
  detail = await drag(-2000, -2000)
  assert.equal(detail.x, 12)
  assert.equal(detail.y, 12)
  detail = await drag(2000, 2000)
  assert.equal(detail.right, 888)
  assert.equal(detail.bottom, 888)
  await business.keyboard.press('ArrowLeft')
  const keyboardMoved = await waitDialog()
  assert.equal(keyboardMoved.x, detail.x - 10)
  for (const width of [1440, 1920, 900]) {
    await resizeBusiness(width, 900)
    detail = await waitDialog()
    const expectedWidth = Math.min(480, Math.max(320, width / 4))
    assert.equal(detail.width, expectedWidth)
    assert(detail.height <= expectedWidth * 1.25)
    if (!detail.scrollable)
      assert(detail.bottomGap >= 0 && detail.bottomGap <= 16)
    assert(detail.x >= 12 && detail.right <= width - 12)
    assert(detail.y >= 12 && detail.bottom <= 888)
  }
  await business.screenshot({
    path: join(screenshots, 'expert-evidence-webpage.png'),
    captureBeyondViewport: false,
  })
  await clickUI(`${tags}:last-child`)
  detail = await waitDialog('第二十一条 防护与应急资金专项列支')
  assert(detail.text.includes('第二十一条 防护与应急资金专项列支'))
  assert(!detail.text.includes('票据遗失'))
  await resizeBusiness(1920, 900)
  detail = await waitDialog()
  assert.equal(detail.width, 480)
  assert(detail.height < 600, 'Short evidence shrinks below the height limit')
  assert(!detail.scrollable, 'Short evidence needs no internal scrollbar')
  assert(
    detail.bottomGap >= 0 && detail.bottomGap <= 16,
    `Only padding remains below the last clause: ${detail.bottomGap}px`,
  )
  await business.screenshot({
    path: join(screenshots, 'expert-evidence-webpage-short.png'),
    captureBeyondViewport: false,
  })
  await resizeBusiness(380, 280)
  detail = await waitDialog()
  assert(detail.height <= 256 && detail.y >= 12 && detail.bottom <= 268)
  assert(detail.scrollable, 'Evidence still scrolls in a short viewport')
  await resizeBusiness(380, 650)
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
  await clickUI(`${tags}:first-child`)
  detail = await waitDialog()
  await business.bringToFront()
  await business.mouse.click(detail.close.x, detail.close.y)
  assert.equal(await inspect(), null)
  await clickUI(`${tags}:last-child`)
  await waitDialog()
  await clickUI('#switch-conversation')
  await business.bringToFront()
  await business.waitForFunction(
    () => !document.getElementById('browseros-expert-evidence-host'),
  )
  assert.equal(await inspect(), null)
  await clickUI('#switch-conversation')
  await clickUI(`${tags}:last-child`)
  await waitDialog()
  await business.reload({ waitUntil: 'networkidle0' })
  assert.equal(await inspect(), null)
  await clickUI(`${tags}:first-child`)
  await waitDialog()
  await clickUI('#switch-conversation')
  await business.bringToFront()
  await business.waitForFunction(
    () => !document.getElementById('browseros-expert-evidence-host'),
  )
  // A protected page has no content script: the local dialog remains available.
  await business.goto('chrome://version')
  await clickUI('#switch-conversation')
  await clickUI(`${tags}:first-child`)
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
    'PASS: extension messaging, owning tab, all slices, prototype icons, content-sized height without bottom whitespace, height limits and internal scrolling, pointer/keyboard dragging, viewport bounds and resize, file switch, CSS isolation, Esc/X, conversation cleanup, navigation/reopen, fallback and no downloads',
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
