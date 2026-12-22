/** 用 Puppeteer 的一次性 Profile 加载 WXT 产物，不启动本地 Server 或提交任务。 */
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import puppeteer, { type Page } from 'puppeteer'
import {
  verifyDialogCycle,
  verifyHarnessDisplay,
  verifyHarnessFonts,
} from './verify-harness-display'

/** 从真实导航往返旧定时任务和原生任务，不借用旧端点或路径上的预填参数。 */
async function verifyNativeTasks(page: Page) {
  await page.evaluate(() => {
    window.location.hash = '/home'
  })
  const root = '[data-native-tasks]'
  const entry = 'nav a[href$="#/scheduled/native"]'
  await page.waitForSelector(entry)
  await page.focus(entry)
  await page.keyboard.press('Enter')
  await page.waitForSelector(root, { visible: true })
  const failed = () =>
    page.waitForFunction(() =>
      document
        .querySelector('[data-native-tasks] .task-directory')
        ?.textContent?.includes('重新连接'),
    )
  await failed()
  assert.equal(
    await page.$(`${root} form,${root} [data-job],${root} [data-job-detail]`),
    null,
  )
  await page.click(`${root} .task-directory button`)
  await failed()
  await page.focus(`${root} .task-tabs button:last-child`)
  await page.keyboard.press('Enter')
  await page.waitForSelector(`${root} [aria-label="原生工作流"]`)
  await failed()
  assert.equal(
    await page.$(`${root} form,${root} select,${root} [data-workflow]`),
    null,
  )
  assert.equal(
    await page.$eval(root, (box) => {
      const section = box as HTMLElement
      section.style.width = '280px'
      return section.scrollWidth <= section.clientWidth + 1
    }),
    true,
  )
  await page.click(`${root} a[href$="#/scheduled"]`)
  await page.waitForSelector('[role=tablist]')
  assert.equal(await page.$(root), null)
  await page.waitForFunction(() =>
    ['运行结果', '定时任务'].every((label) =>
      Array.from(document.querySelectorAll('[role="tab"]')).some(
        (t) => t.textContent === label,
      ),
    ),
  )
  const shortcut = 'a[href$="#/scheduled/native"]:not(nav a)'
  await page.waitForSelector(shortcut)
  await page.focus(shortcut)
  await page.keyboard.press('Enter')
  await failed()
  assert.equal(await page.$('[role=tablist]'), null)
  process.stdout.write('WXT 原生任务、旧定时任务、无权限重连与窄屏入口通过。\n')
}

/** WXT 解压入口不具备受信 Host。旧服务的操作不应替代原生目录权限。 */
async function verifyNativeSettings(page: Page) {
  const services = '.native-services'
  const preset = '.native-preset-panel'
  await page.bringToFront()
  async function open(container: string, label: string) {
    await page.waitForSelector(container)
    assert.equal(await page.$$eval(container, (nodes) => nodes.length), 1)
    assert.equal(
      await page.$eval(container, (node) => node.hasAttribute('data-open')),
      false,
    )
    const row = `${container} [data-disclosure-row]`
    assert.equal(
      await page.$eval(
        row,
        (node, text) => node.textContent?.includes(text),
        label,
      ),
      true,
    )
    await page.focus(row)
    await page.keyboard.press('Enter')
    await page.waitForSelector(`${container}[data-open]`)
    return row
  }
  const toggle = await open(services, '原生服务')
  await page.waitForFunction(() =>
    document
      .querySelector('.native-services')
      ?.textContent?.includes('重新连接'),
  )
  assert.equal(
    await page.$(
      '.native-services input,.native-services a,.native-services [data-skill],.native-services [data-mcp]',
    ),
    null,
  )
  await page.click(`${services} button`)
  await page.waitForFunction(() =>
    document
      .querySelector('.native-services')
      ?.textContent?.includes('重新连接'),
  )
  await page.click(toggle)
  await page.waitForSelector(`${services}[data-open]`, { hidden: true })
  assert.equal(await page.$(`${services} [role="status"]`), null)
  await page.evaluate(() => {
    window.location.hash = '/settings/ai'
  })
  const model = await open(preset, '原生对话配置')
  await page.waitForFunction(() =>
    document
      .querySelector('.native-preset-panel')
      ?.textContent?.includes('暂时无法读取配置'),
  )
  assert.equal(
    await page.$(
      '.native-preset-panel [data-preset],.native-preset-panel input',
    ),
    null,
  )
  assert.equal(
    await page.evaluate(() =>
      document.body.textContent?.includes('已配置的提供商'),
    ),
    true,
  )
  assert.equal(await page.$(services), null)
  await page.focus(`${preset} button`)
  await page.keyboard.press('Escape')
  await page.waitForFunction(
    (selector) => document.activeElement === document.querySelector(selector),
    {},
    model,
  )
  await page.waitForSelector(`${preset}[data-open]`, { hidden: true })
  await page.evaluate(() => {
    window.location.hash = '/settings/mcp'
  })
  await page.waitForSelector(services)
  assert.equal(await page.$(preset), null)
  assert.equal(await page.$(`${services}[data-open]`), null)
}

// 单独核对 WXT 随包样式。使用布局夹具模拟另一页先登记、再结清审批造成的高度变化。
async function verifyHistoryApprovalAnchor(page: Page) {
  const evidence = await page.evaluate(async () => {
    const area = document.createElement('div')
    area.className = 'history-messages'
    area.setAttribute('aria-busy', 'false')
    area.style.cssText = 'position:fixed;top:0;left:0;width:255px;height:170px'
    const turn = document.createElement('div')
    turn.className = 'thread-turn'
    const details = document.createElement('div')
    details.className = 'thread-turn-info'
    const approval = document.createElement('div')
    approval.className = 'browser-turn-approval'
    approval.style.height = '150px'
    details.append(approval)
    turn.append(details)
    const item = document.createElement('article')
    item.textContent = '阅读位置'
    item.style.height = '420px'
    area.append(turn, item)
    document.body.append(area)
    try {
      const layout = () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        )
      await layout()
      area.scrollTop = item.offsetTop
      await layout()
      const top = () => item.getBoundingClientRect().top
      const start = top()
      const height = area.scrollHeight
      approval.style.height = '52px'
      await layout()
      const pending = top()
      approval.remove()
      await layout()
      return {
        start,
        pending,
        settled: top(),
        released: height - area.scrollHeight,
      }
    } finally {
      area.remove()
    }
  })
  assert(evidence.released > 100)
  assert(Math.abs(evidence.pending - evidence.start) < 2)
  assert(Math.abs(evidence.settled - evidence.start) < 2)
}

const executable = process.argv[2]
assert(
  executable,
  '用法：bun apps/app/tests/acceptance/verify-harness-sidebar.ts <BrowserOS Chromium 可执行文件>',
)
const nativeUnavailable = process.argv[3] === '--native-unavailable'
const directory = resolve(import.meta.dir, '../../dist/chrome-mv3')
const missingHost = resolve(directory, 'missing-harness-test-host.exe')
if (nativeUnavailable) assert.equal(await Bun.file(missingHost).exists(), false)
const manifest = await Bun.file(resolve(directory, 'manifest.json')).json()
const browser = await puppeteer.launch({
  executablePath: resolve(executable),
  headless: true,
  enableExtensions: true,
  defaultViewport: null,
  args: [
    '--window-size=1280,800',
    `--disable-extensions-except=${directory}`,
    `--load-extension=${directory}`,
    '--disable-browseros-extensions',
    nativeUnavailable
      ? `--harness-native-host=${missingHost}`
      : '--disable-browseros-server',
    '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--no-first-run',
    '--no-default-browser-check',
  ],
})
try {
  const worker = await browser.waitForTarget(
    (target) =>
      target.type() === 'service_worker' &&
      target.url().endsWith(`/${manifest.background.service_worker}`),
  )
  const base = new URL('.', worker.url())
  const settingsUrl = new URL('app.html#/settings/mcp', base).href
  const runtime = await worker.worker()
  assert(runtime)
  const web = await browser.newPage()
  await web.setRequestInterception(true)
  web.on('request', (request) => {
    void request.respond({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<title>Sample page ${'网页标题'.repeat(128)}</title>`,
    })
  })
  await web.goto('https://fixture.invalid/summary')
  assert.equal(await web.title(), `Sample page ${'网页标题'.repeat(128)}`)
  const tab = await browser.newPage()
  await tab.goto('data:text/html,<title>Harness sidebar</title>')
  await tab.bringToFront()
  const tabId = await runtime.evaluate(async () => {
    const [active] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
    })
    return active?.id
  })
  assert(typeof tabId === 'number')
  const path = `${manifest.side_panel.default_path}?tabId=${tabId}`
  const panelUrl = new URL(path, base).href
  const toggle = async (open: boolean) => {
    const state = await runtime.evaluate(
      async (tabId, path, open) => {
        if (open)
          await chrome.sidePanel.setOptions({ tabId, path, enabled: true })
        await chrome.sidePanel.browserosToggle({ tabId, open })
        if (!open) await chrome.sidePanel.close({ tabId })
        return chrome.sidePanel.browserosIsOpen({ tabId })
      },
      tabId,
      path,
      open,
    )
    assert.equal(state, open)
  }
  const more = 'header button[aria-label="更多插件"]'
  const input = '[data-chat-input] textarea'
  const openPanel = async (previous?: Page) => {
    await toggle(true)
    // Chromium 可能保留面板及 HashRouter 的 #/。仍须精确匹配扩展、路径和 tabId。
    const view = await browser.waitForTarget(
      (t) => t.url().split('#')[0] === panelUrl,
    )
    return previous?.target() === view ? previous : view.asPage()
  }
  const verifyPanel = async (panel: Page) => {
    await panel.waitForSelector(more, { visible: true })
    assert.equal(await panel.$$eval(more, (items) => items.length), 1)
    await panel.waitForSelector('[data-chat-input] button[type="submit"]')
  }
  const panel = await openPanel()
  await verifyPanel(panel)
  const progress = '.workspace-task-progress'
  const interrupt = '.workspace-task-interrupt'
  const browserInterrupt = '.browser-turn-interrupt'
  const summary = '.browser-turn-progress'
  const approval = '.browser-turn-approval'
  assert.equal(await panel.$(progress), null)
  assert.equal(await panel.$(interrupt), null)
  assert.equal(await panel.$(summary), null)
  assert.equal(await panel.$(browserInterrupt), null)
  assert.equal(await panel.$(approval), null)
  await panel.type(input, 'unsent draft')
  const footer = '.browser-turn-submit'
  const toggleSubmit = `${footer} button[aria-expanded]`
  const field = `${footer} select`
  const submit = `${footer} .browser-submit-actions button:last-child`
  const hasSubmit = await panel.evaluate(
    () =>
      typeof chrome.browserOS?.grantHarnessBrowserSnapshot === 'function' &&
      typeof chrome.browserOS?.getHarnessConnection === 'function',
  )
  const read = '.workspace-read-submit'
  const toggleRead = `${read} button[aria-expanded]`
  const hasRead = await panel.evaluate(
    () =>
      typeof chrome.browserOS?.chooseHarnessWorkspace === 'function' &&
      typeof chrome.browserOS?.getHarnessConnection === 'function',
  )
  const hasApi = await panel.evaluate(
    () => typeof chrome.browserOS?.getHarnessConnection === 'function',
  )
  async function verifyHistory(page: Page) {
    const opener = 'button[title="历史临时对话记录"]'
    const dialog =
      '[role="dialog"][aria-labelledby="conversation-history-title"]'
    const legacy = `${dialog} input[placeholder="搜索历史对话..."]`
    const batch = `${dialog} button[title="批量管理"]`
    const sources = `${dialog} .history-sources`
    const failure = `${dialog} .thread-directory [role="alert"]`
    const draft = () =>
      page.$eval(input, (el) => (el as HTMLTextAreaElement).value)
    const before = await draft()
    const chat = '.harness-footer-actions .native-chat-entry'
    if (hasApi) {
      await page.waitForSelector(chat, { visible: true })
      assert.equal(await page.$$eval(chat, (nodes) => nodes.length), 1)
      await page.focus(chat)
      await page.keyboard.press('Enter')
      await page.waitForSelector(failure, { visible: true })
      assert.equal(
        await page.$eval('#conversation-history-title', (el) => el.textContent),
        '原生对话',
      )
      assert.equal(await page.$(legacy), null)
      assert.equal(await page.$('.native-chat-composer'), null)
      assert.equal(
        await page.$$eval('.thread-directory button', (nodes) =>
          nodes.some(
            (el) =>
              !el.hasAttribute('disabled') && el.textContent === '新建原生对话',
          ),
        ),
        false,
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector(dialog, { hidden: true })
      assert.equal(
        await page.$eval(chat, (el) => document.activeElement === el),
        true,
      )
      assert.equal(await draft(), before)
    } else assert.equal(await page.$(chat), null)
    await page.focus(opener)
    await page.keyboard.press('Enter')
    await page.waitForSelector(`${opener}[aria-expanded="true"]`)
    await page.waitForSelector(dialog, { visible: true })
    if (hasApi) {
      // 解压包没有本机签名授权。失败时禁止悄悄转向旧服务或复用其管理操作。
      await page.waitForSelector(failure, { visible: true })
      assert.equal(await page.$(legacy), null)
      assert.equal(await page.$(batch), null)
      assert.equal(await page.$(`${dialog} .thread-details`), null)
      assert.deepEqual(
        await page.$$eval(`${sources} button`, (nodes) =>
          nodes.map((n) => [n.textContent, n.getAttribute('aria-pressed')]),
        ),
        [
          ['原生会话', 'true'],
          ['旧版对话', 'false'],
        ],
      )
      assert.equal(
        await page.$eval(
          dialog,
          (node) => node.scrollWidth <= node.clientWidth,
        ),
        true,
      )
      await page.click(`${sources} button:last-child`)
    } else assert.equal(await page.$(sources), null)
    await page.waitForSelector(legacy, { visible: true })
    await page.type(legacy, 'legacy only')
    await page.click(batch)
    await page.waitForSelector(`${dialog} button[title="完成批量管理"]`)
    assert.equal(await page.$(`${dialog} .thread-directory`), null)
    if (hasApi) {
      await page.click(`${sources} button:first-child`)
      await page.waitForSelector(failure, { visible: true })
      assert.equal(
        await page.$eval(
          `${dialog} input[type="search"]`,
          (el) => (el as HTMLInputElement).value,
        ),
        '',
      )
      assert.equal(await page.$(`${dialog} button[title="完成批量管理"]`), null)
    }
    await page.keyboard.press('Escape')
    await page.waitForSelector(dialog, { hidden: true })
    assert.equal(
      await page.$eval(opener, (el) => el === document.activeElement),
      true,
    )
    assert.equal(await draft(), before)
  }
  await verifyHistory(panel)
  await verifyHarnessDisplay(panel)
  if (hasApi) await verifyHistoryApprovalAnchor(panel)
  const directory = '.harness-agent-list'
  const disclosure = `${directory} [data-disclosure-row]`
  async function verifyFooter(page: Page) {
    if (hasApi) {
      await page.waitForSelector(disclosure, { visible: true })
      assert.deepEqual(
        await page.$$eval(disclosure, (items) =>
          items.map((item) => [
            item.textContent,
            item.getAttribute('aria-expanded'),
          ]),
        ),
        [['智能体与专家', 'false']],
      )
    } else assert.equal(await page.$(directory), null)

    if (hasRead) {
      await page.waitForSelector(toggleRead, { visible: true })
      assert.deepEqual(
        await page.$$eval(toggleRead, (buttons) =>
          buttons.map((button) => [
            button.textContent,
            button.getAttribute('aria-expanded'),
            getComputedStyle(button).height,
            !!button.closest('form'),
          ]),
        ),
        [['工作区读取', 'false', '28px', false]],
      )
      assert.equal(await page.$(`${read} input`), null)
    } else assert.equal(await page.$(read), null)
    if (!hasSubmit) {
      assert.equal(await page.$(footer), null)
      return
    }
    await page.waitForSelector(toggleSubmit, { visible: true })
    assert.deepEqual(
      await page.$$eval(toggleSubmit, (buttons) =>
        buttons.map((btn) => [
          btn.textContent,
          btn.getAttribute('aria-expanded'),
          getComputedStyle(btn).height,
          !!btn.closest('form'),
        ]),
      ),
      [['网页摘要', 'false', '28px', false]],
    )
    assert.equal(await page.$(field), null)
  }
  await verifyFooter(panel)
  if (hasApi) {
    await panel.focus(disclosure)
    await panel.keyboard.press('Enter')
    const refresh = `${directory} button[aria-label="刷新智能体与专家目录"]`
    await panel.waitForSelector(`${refresh}:not(:disabled)`)
    assert.match(
      await panel.$eval(directory, (el) => el.textContent ?? ''),
      /暂时无法读取目录/,
    )
    assert.equal(await panel.$(`${directory} [aria-pressed]`), null)
    await panel.click(refresh)
    await panel.waitForSelector(`${refresh}:not(:disabled)`)
    await panel.focus(refresh)
    await panel.keyboard.press('Escape')
    await panel.waitForSelector(`${disclosure}[aria-expanded="false"]`)
    assert.equal(
      await panel.evaluate(() =>
        document.activeElement?.hasAttribute('data-disclosure-row'),
      ),
      true,
    )
    assert.equal(
      await panel.$eval(input, (el) => (el as HTMLTextAreaElement).value),
      'unsent draft',
    )
    await verifyFooter(panel)
  }
  if (hasRead) {
    // 本地加载的 WXT 没有内置签名扩展的授权。只在本入口降级，并保留原草稿。
    const key = 'harness.workspace.pending-admission'
    const stored = {
      entries: [
        {
          hostEpoch: 'offline-host',
          profileId: 'offline-profile',
          subjectId: 'offline-subject',
          admissionOrder: 1,
          request: {
            threadId: 'unverified-thread',
            clientRequestId: 'unverified-request',
            workspaceId: crypto.randomUUID(),
            path: 'unverified-path.txt',
          },
        },
      ],
      lastAdmissionOrder: 1,
    }
    await runtime.evaluate(
      (key, value) => chrome.storage.session.set({ [key]: value }),
      key,
      stored,
    )
    await panel.focus(input)
    await panel.click(toggleRead)
    await panel.waitForFunction(
      (selector) =>
        document.querySelector(selector)?.textContent?.includes('重新查询授权'),
      {},
      read,
    )
    assert.equal(await panel.$(`${read} input`), null)
    assert.equal(await panel.$(`${read} [data-dismiss-order]`), null)
    assert.equal(
      await panel.$eval(read, (node) =>
        node.textContent?.includes('unverified-path.txt'),
      ),
      false,
    )
    assert.deepEqual(
      await runtime.evaluate(
        async (key) => (await chrome.storage.session.get(key))[key],
        key,
      ),
      stored,
    )
    await runtime.evaluate((key) => chrome.storage.session.remove(key), key)
    assert.equal(
      await panel.$eval(input, (el) => document.activeElement === el),
      true,
    )
    await panel.focus(`${read} .workspace-submit-body button`)
    await panel.keyboard.press('Escape')
    await verifyFooter(panel)
    assert.equal(
      await panel.$eval(toggleRead, (el) => document.activeElement === el),
      true,
    )
    assert.equal(
      await panel.$eval(input, (el) => (el as HTMLTextAreaElement).value),
      'unsent draft',
    )
  }
  if (hasSubmit) {
    // 用离线 HTTPS 文档验证普通网页可选。扩展页和 data: 页不能冒充可选目标。
    await panel.focus(input)
    await panel.click(toggleSubmit)
    await panel.waitForSelector(`${field}:enabled`)
    assert.equal(
      await panel.$eval(input, (el) => document.activeElement === el),
      true,
    )
    assert.equal(
      await panel.$eval(field, (el) => (el as HTMLSelectElement).value),
      '',
    )
    assert.equal(
      await panel.$eval(submit, (el) => el.matches(':disabled')),
      true,
    )
    const option = await panel.$eval(field, (el) => {
      const choices = Array.from((el as HTMLSelectElement).options).filter(
        (item) => item.value,
      )
      return choices.map((item) => ({
        value: item.value,
        label: item.textContent,
      }))
    })
    assert.equal(option.length, 1)
    const choice = option[0]
    assert(choice?.label?.includes('https://fixture.invalid/summary'))
    assert(choice.label.includes('网页标题'.repeat(12)))
    assert(
      await panel.$eval(
        field,
        (el) => el.getBoundingClientRect().right <= innerWidth + 1,
      ),
    )
    await panel.select(field, choice.value)
    await panel.waitForSelector(`${submit}:enabled`)
    await web.reload()
    await panel.waitForFunction(
      (field, submit) =>
        (document.querySelector(field) as HTMLSelectElement)?.value === '' &&
        document.querySelector(submit)?.matches(':disabled'),
      {},
      field,
      submit,
    )
    await panel.waitForSelector(`${field}:enabled`)
    await panel.select(field, choice.value)
    await panel.focus(field)
    await panel.keyboard.press('Escape')
    await verifyFooter(panel)
    assert.equal(
      await panel.$eval(toggleSubmit, (el) => document.activeElement === el),
      true,
    )
    assert.equal(
      await panel.$eval(input, (el) => (el as HTMLTextAreaElement).value),
      'unsent draft',
    )
  }
  const original = panel.url()
  const [target] = await Promise.all([
    browser.waitForTarget(
      (t) => t.type() === 'page' && t.url() === settingsUrl,
    ),
    panel.click(more),
  ])
  const settings = await target.page()
  assert(settings)
  await settings.waitForFunction(() => {
    const titles = Array.from(
      document.querySelectorAll('h3'),
      (h) => h.textContent,
    )
    return titles.includes('MCP 服务器') && titles.includes('可用技能')
  })
  assert.equal(await settings.evaluate(() => window.opener === null), true)
  const trigger =
    '[aria-labelledby="expert-agents-heading"] button[aria-haspopup="dialog"]'
  if (nativeUnavailable) {
    assert.equal(hasApi, true)
    await settings.waitForSelector(`${trigger}:enabled`)
    assert.equal(
      await settings.$eval('button[title="复制 URL"]', (button) =>
        button.hasAttribute('disabled'),
      ),
      true,
    )
    const modal = '[role="dialog"][aria-label="注册 A2A 专家"]'
    const legacy: string[] = []
    settings.on('request', (request) => {
      if (request.url().includes('/a2a/agents')) legacy.push(request.method())
    })
    await settings.click(trigger)
    await settings.waitForSelector(`${modal} [role="alert"]`)
    assert.deepEqual(
      await settings.$eval(modal, (element) => ({
        portal: element.parentElement?.parentElement === document.body,
        overlay: getComputedStyle(element.parentElement as HTMLElement)
          .position,
        hasInput: !!element.querySelector('input'),
        canSubmit: Array.from(element.querySelectorAll('button')).some(
          (button) => button.textContent === '验证并注册',
        ),
      })),
      { portal: true, overlay: 'fixed', hasInput: false, canSubmit: false },
    )
    await verifyDialogCycle(settings, modal, `${modal} button`)
    await settings.keyboard.press('Escape')
    await settings.waitForSelector(modal, { hidden: true })
    assert.equal(
      await settings.$eval(
        trigger,
        (button) => document.activeElement === button,
      ),
      true,
    )
    assert.deepEqual(legacy, [])
  } else {
    await settings.waitForFunction(() =>
      document
        .querySelector('[aria-labelledby="expert-agents-heading"]')
        ?.textContent?.includes('通过 A2A 协议接入专业智能体'),
    )
    assert.equal(await settings.$(trigger), null)
    assert.equal(
      await settings.$eval(
        '[aria-labelledby="expert-agents-heading"]',
        (section) =>
          section.textContent?.includes('通过 A2A 协议接入专业智能体'),
      ),
      true,
    )
  }
  await verifyHarnessFonts(settings)
  await verifyNativeSettings(settings)
  await verifyNativeTasks(settings)
  await settings.close()
  await tab.bringToFront()
  assert.equal(panel.url(), original)
  assert.equal(
    await panel.$eval(more, (button) => button === document.activeElement),
    true,
    '返回侧栏时恢复更多插件焦点',
  )
  assert.equal(
    await panel.$eval(input, (field) => (field as HTMLTextAreaElement).value),
    'unsent draft',
  )
  // 故意没有可匹配的 Host。会话记录本身既不能证明状态，也不能授权执行。
  const receiptKey = 'harness.workspace.recent-receipt'
  const browserKey = 'harness.browser.recent-receipt'
  const attemptKey = 'harness.browser.approval-attempts'
  const cancelKey = 'harness.workspace.pending-interrupt'
  const browserCancelKey = 'harness.browser.pending-interrupt'
  await runtime.evaluate(
    (key, browserKey, attemptKey, cancelKey, browserCancelKey) => {
      const saved = {
        hostEpoch: 'offline-host',
        profileId: 'offline-profile',
        subjectId: 'offline-subject',
        receipt: {
          threadId: 'unmatched-thread',
          turnId: 'unmatched-turn',
          status: 'created',
          acceptedSeq: 1,
        },
      }
      return chrome.storage.session.set({
        [key]: saved,
        [cancelKey]: {
          entries: [
            {
              attemptId: crypto.randomUUID(),
              target: {
                ...saved,
                receipt: { ...saved.receipt, turnId: 'earlier-workspace-turn' },
              },
            },
          ],
        },
        [browserCancelKey]: {
          entries: [
            {
              attemptId: crypto.randomUUID(),
              throughSeq: 4,
              target: {
                ...saved,
                receipt: {
                  ...saved.receipt,
                  threadId: 'earlier-browser',
                  turnId: 'earlier-browser-turn',
                },
              },
            },
          ],
        },
        [browserKey]: {
          ...saved,
          admissionOrder: 1,
          receipt: { ...saved.receipt, threadId: 'unmatched-browser' },
        },
        // 同一身份下更早的尝试，不能被新的任务入口覆盖或恢复成答复按钮。
        [attemptKey]: [
          {
            hostEpoch: saved.hostEpoch,
            profileId: saved.profileId,
            subjectId: saved.subjectId,
            threadId: 'previous-thread',
            turnId: 'previous-turn',
            acceptedSeq: 3,
            approvalId: 'previous-approval',
            invocationId: 'previous-call',
            attemptId: crypto.randomUUID(),
          },
        ],
      })
    },
    receiptKey,
    browserKey,
    attemptKey,
    cancelKey,
    browserCancelKey,
  )
  const verifyEntry = async (page: Page) => {
    await verifyFooter(page)
    if (hasApi) {
      await page.waitForSelector(`${progress} button`, { visible: true })
      await page.waitForSelector(`${summary} button`, { visible: true })
      await page.waitForSelector(`${approval} button`, { visible: true })
      for (const [selector, owner] of [
        [interrupt, 'earlier-workspace-turn'],
        [browserInterrupt, 'earlier-browser-turn'],
      ] as const) {
        await page.waitForSelector(`${selector} button`, { visible: true })
        assert.deepEqual(
          await page.$$eval(`${selector} button`, (buttons) =>
            buttons.map((button) => [
              button.textContent,
              getComputedStyle(button).height,
              !!button.closest('form'),
            ]),
          ),
          [['核对原任务状态', '28px', false]],
        )
        assert.equal(
          await page.$eval(
            selector,
            (el, id) =>
              el.textContent?.includes(id) && el.scrollWidth <= el.clientWidth,
            owner,
          ),
          true,
        )
      }
      assert.deepEqual(
        await page.$$eval(`${approval} button`, (buttons) =>
          buttons.map((button) => [
            button.textContent,
            getComputedStyle(button).height,
          ]),
        ),
        [['核对审批回执', '28px']],
      )
      assert.match(
        await page.$eval(approval, (item) => item.textContent),
        /previous-turn/,
      )
      assert.deepEqual(
        await page.$$eval(`${progress}, ${summary}`, (items) =>
          items.map((item) => item.textContent),
        ),
        ['查看上次工作区读取', '查看上次网页摘要'],
      )
    } else
      assert.equal(
        await page.$(
          `${progress}, ${summary}, ${approval}, ${interrupt}, ${browserInterrupt}`,
        ),
        null,
      )
  }
  await verifyEntry(panel)
  if (hasApi) {
    await panel.click(`${approval} button`)
    await panel.waitForFunction(
      (selector) =>
        document
          .querySelector(selector)
          ?.textContent?.includes('暂时无法核对审批回执'),
      {},
      approval,
    )
    await verifyEntry(panel)
    await panel.click(`${browserInterrupt} button`)
    await panel.waitForSelector(`${summary}[data-state="unavailable"]`, {
      visible: true,
    })
    await panel.click(`${summary} button[aria-label="收起网页摘要进度"]`)
    await verifyEntry(panel)
    await panel.click(`${interrupt} button`)
    await panel.waitForSelector(`${progress}[data-state="unavailable"]`, {
      visible: true,
    })
    await panel.click(`${progress} button[aria-label="收起工作区读取进度"]`)
    await verifyEntry(panel)
    await panel.click(`${progress} button`)
    await panel.waitForSelector(`${progress}[data-state="unavailable"]`, {
      visible: true,
    })
    assert.equal(
      await panel.$eval(
        progress,
        (item) => item.scrollWidth <= item.clientWidth,
      ),
      true,
    )
    assert.equal(
      await panel.$eval(progress, (item) => item.textContent),
      '工作区读取 · 暂时无法查询重新连接收起',
    )
    await panel.click(`${summary} button`)
    await panel.waitForSelector(`${summary}[data-state="unavailable"]`, {
      visible: true,
    })
    assert.equal(
      await panel.$eval(summary, (item) => item.textContent),
      '网页摘要 · 暂时无法查询重试收起',
    )
    assert.equal(
      await panel.$eval(summary, (item) => {
        const dot = item.querySelector('[data-state="error"]')
        return (
          item.scrollWidth <= item.clientWidth &&
          !!dot &&
          getComputedStyle(dot).color === 'rgb(180, 35, 24)' &&
          getComputedStyle(dot, '::after').content !== 'none'
        )
      }),
      true,
    )
    await panel.click(`${summary} button[aria-label="收起网页摘要进度"]`)
    await panel.waitForSelector(`${summary} button:only-child`, {
      visible: true,
    })
    assert.equal(
      await panel.$eval(progress, (item) => item.getAttribute('data-state')),
      'unavailable',
    )
    assert.equal(
      await panel.$eval(input, (field) => (field as HTMLTextAreaElement).value),
      'unsent draft',
    )
    await verifyPanel(panel)
  }
  if (hasSubmit) {
    await panel.click(toggleSubmit)
    await panel.waitForSelector(`${field}:enabled`)
    // 注入未验证的线索。无签名连接时只能重连，不显示原身份或发起业务查询。
    const pendingKey = 'harness.browser.pending-admission'
    const retry = `${footer} .browser-admission-actions button`
    await runtime.evaluate(
      (key) =>
        chrome.storage.session.set({
          [key]: {
            entries: [
              {
                hostEpoch: 'unverified-host',
                profileId: 'unverified-profile',
                subjectId: 'unverified-user',
                admissionOrder: 1,
                request: {
                  threadId: 'unverified-thread',
                  clientRequestId: 'unverified-request',
                  browserGrantFingerprint: 'd'.repeat(64),
                },
              },
            ],
          },
        }),
      pendingKey,
    )
    await panel.waitForSelector(retry, { visible: true })
    assert.deepEqual(
      await panel.$eval(retry, (el) => [
        el.textContent,
        getComputedStyle(el).height,
        !!el.closest('form'),
      ]),
      ['重新连接', '28px', false],
    )
    assert.doesNotMatch(
      await panel.$eval(footer, (el) => el.textContent ?? ''),
      /unverified|核对原回执|移除待核对记录|确认移除/,
    )
    // 在真实侧栏宽度下确认重连可点击，聊天输入框仍独立可用。
    const layout = await panel.$eval(
      retry,
      (button, selector) => {
        button.scrollIntoView({ block: 'nearest' })
        const box = button.getBoundingClientRect()
        const hit = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        )
        const field = document.querySelector<HTMLTextAreaElement>(selector)
        return {
          hit: !!hit && button.contains(hit),
          fits: box.left >= 0 && box.right <= innerWidth,
          separate:
            !!field &&
            !field.disabled &&
            box.bottom <= field.getBoundingClientRect().top,
        }
      },
      input,
    )
    assert.deepEqual(layout, { hit: true, fits: true, separate: true })
    await panel.click(retry)
    await panel.waitForSelector(retry, { visible: true })
    assert.equal(await panel.$(`${footer} [data-dismiss-order]`), null)
    assert.equal(
      await runtime.evaluate(
        async (key) => !!(await chrome.storage.session.get(key))[key],
        pendingKey,
      ),
      true,
    )
    await runtime.evaluate(
      (key) => chrome.storage.session.remove(key),
      pendingKey,
    )
    await panel.waitForSelector(retry, { hidden: true })
    assert.equal(
      await panel.$eval(input, (el) => (el as HTMLTextAreaElement).value),
      'unsent draft',
    )
    await panel.select(
      field,
      await panel.$eval(
        field,
        (el) => (el as HTMLSelectElement).options[1].value,
      ),
    )
    await panel.waitForSelector(`${submit}:enabled`)
  }
  const previous = await panel.$(more)
  assert(previous)
  await panel.click('button[title="新建临时对话"]')
  await panel.waitForFunction((element) => !element.isConnected, {}, previous)
  await verifyPanel(panel)
  await verifyEntry(panel)
  await panel.reload()
  await verifyPanel(panel)
  await verifyEntry(panel)
  await toggle(false)
  const reopened = await openPanel(panel)
  await verifyPanel(reopened)
  await verifyHistory(reopened)
  await verifyEntry(reopened)
  await runtime.evaluate(
    (keys) => chrome.storage.session.remove(keys),
    [receiptKey, browserKey, attemptKey, cancelKey, browserCancelKey],
  )
  await reopened.waitForSelector(
    `${progress}, ${summary}, ${approval}, ${interrupt}, ${browserInterrupt}`,
    {
      hidden: true,
    },
  )
  await toggle(false)
  process.stdout.write(
    `原生侧边栏入口唯一，原生服务与配置目录键盘展开、权限降级及换页释放，工具与技能新标签页、${nativeUnavailable ? '候选注册签名失败降级与焦点恢复' : '旧服务注册入口'}、原生对话入口权限、历史来源隔离和焦点恢复、原草稿、${hasRead ? '工作区未授权降级和收起焦点' : '无 API 隐藏工作区提交'}、${hasSubmit ? '显式选页、导航失效和收起焦点' : '无 API 隐藏网页提交'}、${hasApi ? '目录只读降级和收起焦点、状态样式、两类取消和审批核对入口恢复' : '缺少 API 时隐藏目录、进度、取消和审批'}、切换对话、重载和关闭重开通过。\n`,
  )
} finally {
  await browser.close()
}
