/** Offline UI smoke test. Uses a disposable browser profile and synthetic evidence only. */
import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import puppeteer from '../apps/server/node_modules/puppeteer'

const root = resolve(import.meta.dir, '..')
const appRoot = join(root, 'apps/app')
const assetsArg = process.argv.indexOf('--assets')
const assets =
  assetsArg >= 0
    ? resolve(process.argv[assetsArg + 1])
    : join(appRoot, 'dist/chrome-mv3-dev/assets')
const directory = await mkdtemp(join(tmpdir(), 'expert-evidence-e2e-'))
const screenshots = resolve(root, '../..', '.tmp')
await mkdir(screenshots, { recursive: true })
const css = (await readdir(assets)).filter((name) => name.endsWith('.css'))
assert(
  css.length,
  'Build the extension or pass its CSS directory with --assets',
)
await writeFile(
  join(directory, 'styles.css'),
  (
    await Promise.all(css.map((name) => readFile(join(assets, name), 'utf8')))
  ).join('\n'),
)
await writeFile(
  join(directory, 'index.html'),
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="styles.css"><div id="root"></div><script src="expert-evidence.js"></script></html>',
)
const built = await Bun.build({
  entrypoints: [
    join(appRoot, 'components/chat/__fixtures__/expert-evidence.tsx'),
  ],
  outdir: directory,
  target: 'browser',
  minify: true,
  tsconfig: join(appRoot, 'tsconfig.json'),
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
})
assert(built.success, built.logs.join('\n'))
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const name = new URL(request.url).pathname.slice(1) || 'index.html'
    return ['index.html', 'styles.css', 'expert-evidence.js'].includes(name)
      ? new Response(Bun.file(join(directory, name)))
      : new Response('', { status: 404 })
  },
})
const baseUrl = `http://127.0.0.1:${server.port}`
const browserArg = process.argv.indexOf('--browser')
const executablePath =
  browserArg >= 0
    ? resolve(process.argv[browserArg + 1])
    : 'C:/Program Files/Google/Chrome/Application/chrome.exe'
let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined
try {
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    userDataDir: join(directory, 'profile'),
    args: [
      '--disable-extensions',
      '--disable-background-networking',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  })
  const page = await browser.newPage()
  const errors: string[] = []
  const remoteRequests: string[] = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    if (
      /^https?:/.test(request.url()) &&
      !request.url().startsWith(`${baseUrl}/`)
    ) {
      remoteRequests.push(request.url())
      void request.abort()
    } else void request.continue()
  })
  await page.setViewport({ width: 1280, height: 900 })
  await page.goto(baseUrl, { waitUntil: 'networkidle0' })
  assert.equal(await page.$('[data-expert-evidence-tags]'), null)
  await page.click('#finish-reply')
  await page.waitForSelector('[data-expert-evidence-tags] button')
  assert.equal(
    await page.$$eval(
      '[data-expert-evidence-tags] button',
      (buttons) => buttons.length,
    ),
    2,
  )
  await page.screenshot({
    path: join(screenshots, 'expert-evidence-tags-desktop.png'),
  })
  const firstTag = '[data-expert-evidence-tags] button:first-child'
  type CloseFrame = {
    state: string | null
    height: number
    text: string | null
  }
  const closeDialog = async (method: 'button' | 'Escape' | 'outside') => {
    await page.waitForFunction(() => {
      const dialog = document.querySelector('[role="dialog"]')
      return (
        dialog?.getAttribute('data-state') === 'open' &&
        dialog
          .getAnimations()
          .every((animation) => animation.playState === 'finished')
      )
    })
    const before = await page.$eval('[role="dialog"]', (node) => ({
      height: (node as HTMLElement).offsetHeight,
      text: node.querySelector('[data-expert-evidence-details]')?.textContent,
    }))
    assert(before.text, 'Evidence must be populated before closing')
    await page.evaluate(() => {
      const frames: CloseFrame[] = []
      ;(
        window as Window & { evidenceCloseFrames?: CloseFrame[] }
      ).evidenceCloseFrames = frames
      const sample = () => {
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
        if (!dialog) return
        frames.push({
          state: dialog.getAttribute('data-state'),
          height: dialog.offsetHeight,
          text:
            dialog.querySelector('[data-expert-evidence-details]')
              ?.textContent ?? null,
        })
        requestAnimationFrame(sample)
      }
      sample()
    })
    if (method === 'button') await page.click('[aria-label="关闭引用依据原文"]')
    else if (method === 'outside') await page.mouse.click(2, 2)
    else await page.keyboard.press(method)
    await page.waitForSelector('[role="dialog"]', { hidden: true })
    const frames = await page.evaluate(
      () =>
        (window as Window & { evidenceCloseFrames?: CloseFrame[] })
          .evidenceCloseFrames ?? [],
    )
    const closing = frames.filter((frame) => frame.state === 'closed')
    assert(closing.length > 0, 'Exercise the actual dialog exit animation')
    for (const frame of closing) {
      assert.equal(
        frame.text,
        before.text,
        'Keep every clause through the exit animation',
      )
      assert.equal(
        frame.height,
        before.height,
        'Do not collapse into a short closing shell',
      )
    }
    console.log(
      `PASS: ${method} closes without collapsing (${closing.length} animation frames)`,
    )
  }
  for (const width of [1280, 380]) {
    await page.setViewport({ width, height: 900 })
    await page.click(firstTag)
    await page.waitForSelector('[role="dialog"]')
    await page.waitForFunction(() => {
      const dialog = document.querySelector('[role="dialog"]')
      return (
        dialog &&
        getComputedStyle(dialog).opacity === '1' &&
        dialog
          .getAnimations()
          .every((animation) => animation.playState === 'finished')
      )
    })
    const content = await page.$eval(
      '[role="dialog"]',
      (node) => node.textContent,
    )
    for (const expected of [
      '引用依据原文',
      '引用文件',
      '对应章节',
      '对应条例内容',
      '差旅费管理办法相关问题答疑清单（汇总）-总部下发版.xlsx',
      '第一章 总则',
      '第七章 报销管理',
      '票据遗失需提供证明',
    ])
      assert(content?.includes(expected), expected)
    assert.equal(
      await page.$('[role="dialog"] a, [role="dialog"] [download]'),
      null,
    )
    assert.equal(
      await page.evaluate(
        () =>
          (window as unknown as { __evidenceInjected?: boolean })
            .__evidenceInjected,
      ),
      undefined,
    )
    const bounds = await page.$eval('[role="dialog"]', (node) => {
      const rect = node.getBoundingClientRect()
      return {
        x: rect.x,
        y: rect.y,
        right: rect.right,
        bottom: rect.bottom,
        overflow: node.scrollWidth - node.clientWidth,
      }
    })
    assert(
      bounds.x >= 0 &&
        bounds.y >= 0 &&
        bounds.right <= width + 1 &&
        bounds.bottom <= 901,
      JSON.stringify(bounds),
    )
    assert(
      bounds.overflow <= 1,
      'Evidence dialog must not overflow horizontally',
    )
    await page.screenshot({
      path: join(
        screenshots,
        `expert-evidence-${width === 380 ? 'sidebar' : 'desktop'}.png`,
      ),
    })
    await closeDialog(width === 1280 ? 'button' : 'Escape')
    assert(
      await page.$eval(firstTag, (node) => node === document.activeElement),
      'Focus must return to the clicked citation',
    )
  }
  await page.keyboard.press('Enter')
  await page.waitForSelector('[role="dialog"]')
  await closeDialog('outside')
  await page.click('[data-expert-evidence-tags] button:last-child')
  await page.waitForSelector('[role="dialog"]')
  const other = await page.$eval(
    '[data-expert-evidence-details]',
    (node) => node.textContent,
  )
  assert(other?.includes('第二十一条 防护与应急资金专项列支'))
  assert(!other?.includes('票据遗失'))
  await page.keyboard.press('Escape')
  await page.waitForSelector('[role="dialog"]', { hidden: true })
  await page.click('#switch-conversation')
  assert.equal(await page.$('[data-expert-evidence-tags]'), null)
  await page.click('#switch-conversation')
  await page.waitForSelector('[data-expert-evidence-tags]')
  assert.equal(await page.$('[role="dialog"]'), null)
  await page.screenshot({
    path: join(screenshots, 'expert-evidence-tags-sidebar.png'),
  })
  assert.deepEqual(errors, [])
  assert.deepEqual(remoteRequests, [])
  console.log(
    'PASS: post-answer citations, grouping, all clauses, desktop/sidebar layout, stable content throughout close animations, click/keyboard/outside/close/focus, conversation switching, inert content and no downloads or external requests',
  )
  console.log(`Screenshots: ${screenshots}`)
} finally {
  await browser?.close()
  server.stop(true)
  await rm(directory, { recursive: true, force: true })
}
