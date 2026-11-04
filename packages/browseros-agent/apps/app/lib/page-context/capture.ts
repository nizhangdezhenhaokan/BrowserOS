import type { PageReadiness } from './rules'
import { type CaptureResult, MAX_CAPTURE_MESSAGE_BYTES } from './types'

export interface ReadinessSample {
  ready: boolean
  fingerprint: string
}

export function sampleDocumentReadiness(
  doc: Document,
  options: PageReadiness,
): ReadinessSample {
  const root =
    (options.rootSelector && doc.querySelector(options.rootSelector)) ||
    doc.body
  if (!root || doc.readyState !== 'complete')
    return { ready: false, fingerprint: '' }
  const loading =
    options.loadingSelector &&
    [...doc.querySelectorAll(options.loadingSelector)].some(
      (element) =>
        element.getClientRects().length > 0 &&
        doc.defaultView?.getComputedStyle(element).visibility !== 'hidden',
    )
  // Exclude script/style text so an empty SPA shell cannot satisfy text readiness.
  const walker = doc.createTreeWalker(root, 4)
  const parts: string[] = []
  let node = walker.nextNode()
  while (node) {
    if (
      !node.parentElement?.closest(
        'script, style, noscript, template, [data-browseros-ui]',
      )
    ) {
      parts.push(node.textContent ?? '')
    }
    node = walker.nextNode()
  }
  const text = parts.join('').replace(/\s+/g, ' ').trim()
  const elements = root.querySelectorAll('*').length
  return {
    ready:
      !loading &&
      (!options.readySelector || !!doc.querySelector(options.readySelector)) &&
      text.length >= options.minTextLength &&
      elements >= options.minElements,
    fingerprint: `${elements}:${text}`,
  }
}

/** Preserve doctype and top-level comments as well as the complete HTML element. */
export function serializeMainDocument(doc: Document): string {
  const serializer = new XMLSerializer()
  return [...doc.childNodes]
    .map((node) =>
      node === doc.documentElement
        ? doc.documentElement.outerHTML
        : serializer.serializeToString(node),
    )
    .join('')
}

export async function captureWhenReady(options: {
  url: string
  readiness: PageReadiness
  sample(): ReadinessSample
  currentUrl(): string
  title(): string
  serialize(): string
  wait(ms: number): Promise<void>
  now(): number
  invalidated(): boolean
}): Promise<CaptureResult> {
  const startedAt = options.now()
  let lastFingerprint = ''
  let stable = 0
  for (let attempt = 0; attempt < options.readiness.maxAttempts; attempt++) {
    if (options.invalidated() || options.currentUrl() !== options.url) {
      return {
        ok: false,
        error: {
          code: 'DOCUMENT_CHANGED',
          message: '采集期间文档或网址已变化',
        },
      }
    }
    const sample = options.sample()
    stable = sample.ready
      ? sample.fingerprint === lastFingerprint
        ? stable + 1
        : 1
      : 0
    lastFingerprint = sample.fingerprint
    if (
      stable >= options.readiness.stableSamples &&
      options.now() - startedAt >= options.readiness.settleMs
    ) {
      const result: CaptureResult = {
        ok: true,
        url: options.currentUrl(),
        title: options.title(),
        dom: options.serialize(),
        capturedAt: options.now(),
      }
      if (
        new TextEncoder().encode(JSON.stringify(result)).byteLength >
        MAX_CAPTURE_MESSAGE_BYTES
      ) {
        return {
          ok: false,
          error: {
            code: 'TOO_LARGE',
            message: '完整 DOM 超过本地消息大小限制（32 MiB），未保存截断内容',
          },
        }
      }
      return result
    }
    if (attempt + 1 < options.readiness.maxAttempts)
      await options.wait(options.readiness.intervalMs)
  }
  return {
    ok: false,
    error: {
      code: 'NOT_READY',
      message: '在有限等待内页面未满足就绪条件；未保存不完整的页面快照',
    },
  }
}
