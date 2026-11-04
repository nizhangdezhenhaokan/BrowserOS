import {
  captureWhenReady,
  sampleDocumentReadiness,
  serializeMainDocument,
} from './capture'
import { onPageCapture } from './messages'
import { matchPrerequisitePage } from './rules'

/** Main-frame capture only; registration never reads DOM until explicitly requested. */
export function registerLocalPageCapture() {
  let invalidated = false
  let generation = 0
  const stop = onPageCapture(
    'localPageContext.capture',
    async ({ data, sender }) => {
      if (sender.id !== chrome.runtime.id || sender.tab) {
        return {
          ok: false,
          error: { code: 'CAPTURE_FAILED', message: '采集请求来源无效' },
        }
      }
      const rule = matchPrerequisitePage(location.href)
      if (
        window !== window.top ||
        !rule ||
        rule.id !== data.ruleId ||
        location.href !== data.url
      ) {
        return {
          ok: false,
          error: {
            code: 'DOCUMENT_CHANGED',
            message: '目标主文档或前置规则已变化',
          },
        }
      }
      const requestGeneration = ++generation
      return captureWhenReady({
        url: data.url,
        readiness: rule.readiness,
        sample: () => sampleDocumentReadiness(document, rule.readiness),
        currentUrl: () => location.href,
        title: () => document.title,
        serialize: () => serializeMainDocument(document),
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now: Date.now,
        invalidated: () => invalidated || requestGeneration !== generation,
      }).catch(() => ({
        ok: false as const,
        error: {
          code: 'CAPTURE_FAILED' as const,
          message: '读取主文档 DOM 失败',
        },
      }))
    },
  )
  return () => {
    invalidated = true
    stop()
  }
}
