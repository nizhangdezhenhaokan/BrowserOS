import { describe, expect, it, mock } from 'bun:test'
import { captureWhenReady } from './capture'
import { prerequisitePageRules } from './rules'
import { MAX_CAPTURE_MESSAGE_BYTES } from './types'

function options() {
  let now = 0
  return {
    url: 'http://example.test/#/business',
    readiness: { ...prerequisitePageRules[0].readiness },
    sample: mock(() => ({ ready: true, fingerprint: 'business content' })),
    currentUrl: () => 'http://example.test/#/business',
    title: () => 'Actual title',
    serialize: mock(
      () =>
        '<!DOCTYPE html><html><head></head><body>FULL_HTML_END</body></html>',
    ),
    wait: async (ms: number) => {
      now += ms
    },
    now: () => now,
    invalidated: () => false,
  }
}

describe('bounded SPA capture', () => {
  it('waits for settling, stable content and readiness before serializing once', async () => {
    const config = options()
    let samples = 0
    config.sample = mock(() => {
      samples++
      return {
        ready: samples > 2,
        fingerprint: samples < 4 ? 'shell' : 'business',
      }
    })
    const result = await captureWhenReady(config)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected capture')
    expect(result.dom).toEndWith('FULL_HTML_END</body></html>')
    expect(result.capturedAt).toBeGreaterThanOrEqual(1500)
    expect(config.serialize).toHaveBeenCalledTimes(1)
    expect(samples).toBe(6)
  })

  it('fails after a finite number of readiness attempts without reading HTML', async () => {
    const config = options()
    config.sample = mock(() => ({ ready: false, fingerprint: 'empty shell' }))
    const result = await captureWhenReady(config)
    expect(result).toMatchObject({ ok: false, error: { code: 'NOT_READY' } })
    expect(config.sample).toHaveBeenCalledTimes(config.readiness.maxAttempts)
    expect(config.serialize).not.toHaveBeenCalled()
  })

  it('refuses constantly changing content and resets stable samples on loading', async () => {
    const config = options()
    let samples = 0
    config.sample = mock(() => ({
      ready: true,
      fingerprint: String(samples++),
    }))
    expect(await captureWhenReady(config)).toMatchObject({
      ok: false,
      error: { code: 'NOT_READY' },
    })
    expect(config.serialize).not.toHaveBeenCalled()
  })

  it('aborts when the route or document changes', async () => {
    for (const change of [
      { currentUrl: () => 'http://example.test/#/other' },
      { invalidated: () => true },
    ]) {
      const config = { ...options(), ...change }
      expect(await captureWhenReady(config)).toMatchObject({
        ok: false,
        error: { code: 'DOCUMENT_CHANGED' },
      })
      expect(config.serialize).not.toHaveBeenCalled()
    }
  })

  it('rejects a large complete payload instead of returning a truncated DOM', async () => {
    const config = options()
    // JSON escaping must count toward the transport limit, not just string.length.
    config.serialize = mock(() =>
      '\u0000'.repeat(Math.ceil(MAX_CAPTURE_MESSAGE_BYTES / 6)),
    )
    expect(await captureWhenReady(config)).toMatchObject({
      ok: false,
      error: { code: 'TOO_LARGE' },
    })
  })
})
