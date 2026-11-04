import { describe, expect, it, mock } from 'bun:test'
import {
  LocalPageContextController,
  type PageContextDeps,
  type PageDocument,
} from './controller'
import { prerequisitePageRules } from './rules'
import type { CaptureResult } from './types'

const urls = prerequisitePageRules.map(
  (rule) => `${rule.origin}${rule.pathname}#${rule.hashPath}`,
)
const success = (
  url: string,
  dom = '<!DOCTYPE html><html><body>PRIVATE_DOM_MARKER</body></html>',
): CaptureResult => ({
  ok: true,
  url,
  title: 'Actual title',
  dom,
  capturedAt: 1234,
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function fixture(overrides: Partial<PageContextDeps> = {}) {
  const tabs = new Map([
    [
      1,
      { id: 1, windowId: 10, url: urls[0], title: 'Tab 1', status: 'complete' },
    ],
    [
      2,
      { id: 2, windowId: 20, url: urls[1], title: 'Tab 2', status: 'complete' },
    ],
    [
      3,
      {
        id: 3,
        windowId: 10,
        url: 'https://example.com/',
        title: 'Ordinary',
        status: 'complete',
      },
    ],
  ])
  const documents = new Map<number, PageDocument>(
    [...tabs].map(([id, tab]) => [
      id,
      { documentId: `doc-${id}`, url: tab.url },
    ]),
  )
  const capture = mock(async (_id: number, url: string, _rule: string) =>
    success(url),
  )
  const controller = new LocalPageContextController({
    getTab: async (id) => {
      const tab = tabs.get(id)
      if (!tab) throw new Error('closed')
      return { ...tab }
    },
    getDocument: async (id) => documents.get(id),
    capture,
    ...overrides,
  })
  return { controller, tabs, documents, capture }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('local page context lifecycle', () => {
  it('captures both prerequisites on open without any chat action', async () => {
    const { controller, capture } = fixture()
    await controller.open(1)
    await controller.open(2)
    expect(capture).toHaveBeenCalledTimes(2)
    expect(controller.read(1, 1)).toMatchObject({
      tabId: 1,
      windowId: 10,
      documentId: 'doc-1',
      status: 'captured',
      matchedRuleId: 'icise-center-enter',
      capturedAt: 1234,
      title: 'Actual title',
    })
    expect(controller.read(2, 2)?.dom).toContain('PRIVATE_DOM_MARKER')
    expect(JSON.stringify(controller.snapshot(1))).not.toContain(
      'PRIVATE_DOM_MARKER',
    )
    expect(controller.snapshot(1).pages[0].domLength).toBe(
      controller.read(1, 1)?.dom?.length ?? 0,
    )
    expect(controller.read(1, 2)).toBeUndefined()
  })

  it('only saves location metadata for ordinary pages', async () => {
    const { controller, capture } = fixture()
    await controller.open(3)
    expect(capture).not.toHaveBeenCalled()
    expect(controller.read(3, 3)).toMatchObject({
      tabId: 3,
      windowId: 10,
      title: 'Ordinary',
      url: 'https://example.com/',
      status: 'unmatched',
    })
    expect(controller.read(3, 3)?.dom).toBeUndefined()
  })

  it('replaces references, isolates multiple tabs, and releases unbound DOM', async () => {
    const { controller } = fixture()
    await controller.open(1)
    await controller.bind(1, [2, 3])
    expect(controller.read(1, 1)).toBeUndefined()
    expect(controller.snapshot(1).tabIds).toEqual([2, 3])
    expect(controller.read(1, 2)?.status).toBe('captured')
    expect(controller.read(1, 3)?.status).toBe('unmatched')
    await controller.bind(1, [])
    expect(controller.snapshot(1).pages).toEqual([])
    // Opening again must preserve an explicit unbind.
    await controller.open(1)
    expect(controller.snapshot(1).tabIds).toEqual([])
  })

  it('keeps a shared target for another owner when one owner unbinds or closes', async () => {
    const { controller } = fixture()
    await controller.bind(1, [2])
    await controller.bind(3, [2])
    await controller.bind(1, [])
    expect(controller.read(3, 2)?.status).toBe('captured')
    controller.closeTab(1)
    expect(controller.read(3, 2)?.dom).toBeDefined()
    controller.closeTab(2)
    expect(controller.read(3, 2)).toMatchObject({
      status: 'closed',
      error: { code: 'TAB_CLOSED' },
    })
    expect(controller.read(3, 2)?.dom).toBeUndefined()
  })

  it('clears immediately for same-URL reload and captures the new document', async () => {
    const { controller, documents, capture } = fixture()
    await controller.open(1)
    controller.invalidate(1, urls[0])
    expect(controller.read(1, 1)).toMatchObject({ status: 'loading' })
    expect(controller.read(1, 1)?.dom).toBeUndefined()
    documents.set(1, { documentId: 'reloaded', url: urls[0] })
    await controller.refresh(1)
    expect(controller.read(1, 1)).toMatchObject({
      status: 'captured',
      documentId: 'reloaded',
    })
    expect(capture).toHaveBeenCalledTimes(2)
  })

  it('recaptures dynamic parameters and clears DOM for other hash routes', async () => {
    const { controller, tabs, documents, capture } = fixture()
    await controller.open(1)
    const dynamicUrl = `${urls[0]}?_d=999`
    const target = tabs.get(1)
    if (!target) throw new Error('missing fixture tab')
    target.url = dynamicUrl
    documents.set(1, { documentId: 'doc-1', url: dynamicUrl })
    controller.invalidate(1, dynamicUrl, 'doc-1')
    await controller.refresh(1)
    expect(controller.read(1, 1)?.status).toBe('captured')
    const other = urls[0].replace('/centerEnter', '/another')
    target.url = other
    documents.set(1, { documentId: 'doc-1', url: other })
    controller.invalidate(1, other, 'doc-1')
    expect(controller.read(1, 1)?.dom).toBeUndefined()
    await controller.refresh(1)
    expect(controller.read(1, 1)?.status).toBe('unmatched')
    expect(capture).toHaveBeenCalledTimes(2)
  })

  it('rejects a late result after switching references', async () => {
    const old = deferred<CaptureResult>()
    const { controller } = fixture({
      capture: async (id, url) =>
        id === 1 ? old.promise : success(url, 'NEW_DOM'),
    })
    const opening = controller.open(1)
    await flush()
    await controller.bind(1, [2])
    old.resolve(success(urls[0], 'OLD_DOM'))
    await opening
    expect(controller.read(1, 1)).toBeUndefined()
    expect(controller.read(1, 2)?.dom).toBe('NEW_DOM')
  })

  it('rejects an old result after a reload with the same URL', async () => {
    const old = deferred<CaptureResult>()
    let count = 0
    const { controller, documents } = fixture({
      capture: async (_id, url) =>
        ++count === 1 ? old.promise : success(url, 'NEW_DOCUMENT'),
    })
    const opening = controller.open(1)
    await flush()
    controller.invalidate(1, urls[0], 'new-document')
    documents.set(1, { documentId: 'new-document', url: urls[0] })
    await controller.refresh(1)
    old.resolve(success(urls[0], 'OLD_DOCUMENT'))
    await opening
    expect(controller.read(1, 1)?.dom).toBe('NEW_DOCUMENT')
  })

  it('checks the actual document again before accepting a result', async () => {
    const pending = deferred<CaptureResult>()
    const { controller, documents } = fixture({
      capture: () => pending.promise,
    })
    const opening = controller.open(1)
    await flush()
    documents.set(1, { documentId: 'changed-before-event', url: urls[0] })
    pending.resolve(success(urls[0]))
    await opening
    expect(controller.read(1, 1)?.error?.code).toBe('DOCUMENT_CHANGED')
    expect(controller.read(1, 1)?.dom).toBeUndefined()
  })

  it('does not lose a pending capture when duplicate lifecycle events arrive', async () => {
    const pending = deferred<CaptureResult>()
    const capture = mock(() => pending.promise)
    const { controller } = fixture({ capture })
    const opening = controller.open(1)
    await flush()
    await controller.refresh(1)
    pending.resolve(success(urls[0]))
    await opening
    expect(capture).toHaveBeenCalledTimes(1)
    expect(controller.read(1, 1)?.status).toBe('captured')
  })

  it('does not collect a loading SPA until completion', async () => {
    const { controller, tabs, capture } = fixture()
    const target = tabs.get(1)
    if (!target) throw new Error('missing fixture tab')
    target.status = 'loading'
    await controller.open(1)
    expect(controller.read(1, 1)?.status).toBe('loading')
    expect(capture).not.toHaveBeenCalled()
    target.status = 'complete'
    await controller.refresh(1)
    expect(controller.read(1, 1)?.status).toBe('captured')
  })

  it('records transport failure with bounded retries', async () => {
    const capture = mock(async () => {
      throw new Error('unavailable')
    })
    const { controller } = fixture({ capture })
    await controller.open(1)
    expect(capture).toHaveBeenCalledTimes(3)
    expect(controller.read(1, 1)?.error?.code).toBe('CONTENT_UNAVAILABLE')
    expect(controller.read(1, 1)?.dom).toBeUndefined()
  })

  it('records timeout and ignores a later success', async () => {
    const pending = deferred<CaptureResult>()
    const { controller } = fixture({
      capture: () => pending.promise,
      timeoutMs: 5,
    })
    await controller.open(1)
    expect(controller.read(1, 1)?.error?.code).toBe('TIMEOUT')
    pending.resolve(success(urls[0]))
    await flush()
    expect(controller.read(1, 1)?.dom).toBeUndefined()
  })

  it.each(['NOT_READY', 'TOO_LARGE', 'DOCUMENT_CHANGED'] as const)(
    'preserves %s failure without DOM',
    async (code) => {
      const { controller } = fixture({
        capture: async () => ({
          ok: false,
          error: { code, message: 'explicit failure' },
        }),
      })
      await controller.open(1)
      expect(controller.read(1, 1)?.error?.code).toBe(code)
      expect(controller.read(1, 1)?.dom).toBeUndefined()
    },
  )

  it('restores custom bindings after worker restart and records navigation errors', async () => {
    const { controller } = fixture()
    await controller.open(1, [2])
    expect(controller.snapshot(1).tabIds).toEqual([2])
    controller.failNavigation(2)
    expect(controller.read(1, 2)?.error?.code).toBe('DOCUMENT_UNAVAILABLE')
    expect(controller.read(1, 2)?.dom).toBeUndefined()
  })

  it('uses the current window when a tab moves while a capture is in flight', async () => {
    const pending = deferred<CaptureResult>()
    const { controller, tabs } = fixture({ capture: () => pending.promise })
    const opening = controller.open(1)
    await flush()
    const target = tabs.get(1)
    if (!target) throw new Error('missing fixture tab')
    target.windowId = 99
    await controller.refresh(1)
    pending.resolve(success(urls[0]))
    await opening
    expect(controller.read(1, 1)?.windowId).toBe(99)
  })

  it('cannot restore DOM after its target closes during capture', async () => {
    const pending = deferred<CaptureResult>()
    const { controller } = fixture({ capture: () => pending.promise })
    const opening = controller.bind(2, [1])
    await flush()
    controller.closeTab(1)
    pending.resolve(success(urls[0]))
    await opening
    expect(controller.read(2, 1)?.status).toBe('closed')
    expect(controller.read(2, 1)?.dom).toBeUndefined()
  })
})
