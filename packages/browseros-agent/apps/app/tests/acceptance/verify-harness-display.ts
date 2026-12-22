/** 在 WXT 实际侧栏 target 上检查响应式布局，不替换生产组件、浏览器接口或 Host。 */
import assert from 'node:assert/strict'
import type { Page } from 'puppeteer'

const opener = 'button[title="历史临时对话记录"]'
const history = '[role="dialog"][aria-labelledby="conversation-history-title"]'
const close = `${history} button[title="关闭历史对话记录"]`
const input = '[data-chat-input] textarea'

export async function verifyHarnessFonts(page: Page) {
  const loaded = await page.evaluate(async () => {
    const ok = []
    for (const family of ['Geist', 'Geist Mono']) {
      for (const style of ['normal', 'italic']) {
        const fonts = await document.fonts.load(
          `${style} 400 16px "${family}"`,
          'GensideAI 123',
        )
        ok.push(
          fonts.some(
            (font) => font.status === 'loaded' && font.style === style,
          ),
        )
      }
    }
    return ok
  })
  assert.deepEqual(loaded, [true, true, true, true])
}

async function verifyKeyboard(page: Page) {
  await page.focus(opener)
  await page.keyboard.press('Enter')
  await page.waitForSelector(close, { visible: true })
  const palette = await page.$eval(history, (dialog) => [
    getComputedStyle(dialog).backgroundColor,
    getComputedStyle(dialog.querySelector('h2') as HTMLElement).color,
  ])
  await verifyDialogCycle(page, history, close)
  await page.keyboard.press('Escape')
  await page.waitForSelector(history, { hidden: true })
  assert(
    await page.$eval(opener, (button) => document.activeElement === button),
  )
  return palette
}

export async function verifyDialogCycle(
  page: Page,
  dialogSelector: string,
  first: string,
) {
  const focused = () =>
    page.$eval(first, (button) => document.activeElement === button)
  assert(await focused(), '弹窗面板初始焦点')
  await page.$eval(first, (button) => {
    button.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        keyCode: 229,
        bubbles: true,
      }),
    )
    button.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        isComposing: true,
        bubbles: true,
      }),
    )
  })
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  )
  assert(await page.$(dialogSelector), '组字 Escape 不应关闭弹窗')
  await page.keyboard.down('Shift')
  try {
    await page.keyboard.press('Tab')
  } finally {
    await page.keyboard.up('Shift')
  }
  assert(
    await page.$eval(dialogSelector, (dialog) =>
      dialog.contains(document.activeElement),
    ),
    '反向 Tab 离开弹窗',
  )
  assert.equal(await focused(), false)
  await page.keyboard.press('Tab')
  assert(await focused(), '正向 Tab 应回到首个控件')
}
async function verifyDraft(page: Page) {
  await page.focus(input)
  const before = await page.$eval(
    input,
    (field) => (field as HTMLTextAreaElement).value,
  )
  await page.keyboard.press('End')
  const sample = '中文输入与长行🔎'.repeat(96)
  await page.keyboard.sendCharacter(sample)
  await page.waitForFunction(
    (selector, length) => {
      const field = document.querySelector<HTMLTextAreaElement>(selector)
      return (
        field &&
        field.value.length === length &&
        field.scrollHeight > field.clientHeight
      )
    },
    {},
    input,
    before.length + sample.length,
  )
  await page.keyboard.down('Control')
  try {
    await page.keyboard.press('End')
  } finally {
    await page.keyboard.up('Control')
  }
  await page.waitForFunction(
    (selector) => (document.querySelector(selector)?.scrollTop ?? 0) > 0,
    {},
    input,
  )
  await page.keyboard.down('Control')
  try {
    await page.keyboard.press('a')
  } finally {
    await page.keyboard.up('Control')
  }
  await page.keyboard.sendCharacter(before)
  assert.equal(
    await page.$eval(input, (field) => (field as HTMLTextAreaElement).value),
    before,
  )
}

export async function verifyHarnessDisplay(page: Page) {
  await verifyHarnessFonts(page)
  const viewport = page.viewport()
  const colors = new Set<string>()
  const backgrounds = new Set<string>()
  const titles = new Set<string>()
  try {
    for (const [width, height] of [
      [280, 440],
      [336, 600],
      [820, 720],
    ] as const) {
      await page.setViewport({ width, height })
      for (const theme of ['light', 'dark']) {
        await page.emulateMediaFeatures([
          { name: 'prefers-color-scheme', value: theme },
        ])
        await page.waitForFunction(
          (t) => document.documentElement.classList.contains(t),
          {},
          theme,
        )
        const metrics = await page.evaluate(async (selector) => {
          const field = document.querySelector(selector)
          const form = field?.closest('form')
          if (!field || !form) throw Error('缺少侧栏输入框')
          // 核对已完成过渡的前景与背景，不能把过渡帧算成两个主题。
          const animations = [...field.getAnimations(), ...form.getAnimations()]
          await Promise.all(animations.map((a) => a.finished))
          const canvas = document.createElement('canvas')
          canvas.width = canvas.height = 1
          const ctx = canvas.getContext('2d')
          if (!ctx) throw Error('无法核对输入区颜色')
          const luminance = (color: string) => {
            ctx.fillStyle = color
            ctx.fillRect(0, 0, 1, 1)
            const [r = 0, g = 0, b = 0] = Array.from(
              ctx.getImageData(0, 0, 1, 1).data,
              (value) => {
                const v = value / 255
                return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
              },
            )
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
          }
          const bg = luminance(getComputedStyle(form).backgroundColor)
          const fg = luminance(getComputedStyle(field).color)
          const bounds = field.getBoundingClientRect()
          return {
            width: innerWidth,
            fits: document.documentElement.scrollWidth <= innerWidth + 1,
            input:
              !!bounds &&
              bounds.left >= -1 &&
              bounds.right <= innerWidth + 1 &&
              bounds.width > 0,
            color: getComputedStyle(field).color,
            contrast: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05),
            dark: fg > bg,
          }
        }, input)
        assert.equal(metrics.width, width)
        assert(
          metrics.fits && metrics.input && metrics.color,
          JSON.stringify(metrics),
        )
        assert.equal(metrics.dark, theme === 'dark')
        assert(metrics.contrast >= 4.5, JSON.stringify(metrics))
        colors.add(metrics.color)
        const [surface, title] = await verifyKeyboard(page)
        assert(surface && title)
        backgrounds.add(surface)
        titles.add(title)
        process.stdout.write(
          `${theme} ${metrics.color} ${surface} ${title} input contrast ${metrics.contrast.toFixed(2)}\n`,
        )
        await verifyDraft(page)
        process.stdout.write(
          `WXT sidepanel PASS ${width}×${height} ${theme} IME, Tab cycle, Escape, long draft, focus restored\n`,
        )
      }
    }
    assert(
      backgrounds.size >= 2 && titles.size >= 2,
      '历史对话背景与标题须同时响应主题切换',
    )
    assert(colors.size >= 2, '系统主题切换应改变输入文字颜色')
  } finally {
    await page.emulateMediaFeatures([])
    await page.setViewport(viewport)
  }
}
