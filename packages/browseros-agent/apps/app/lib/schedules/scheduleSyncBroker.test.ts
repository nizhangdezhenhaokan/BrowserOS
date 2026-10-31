import { describe, expect, test } from 'bun:test'
import { ScheduleSyncBroker } from './scheduleSyncBroker'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('ScheduleSyncBroker', () => {
  for (const success of [true, false]) {
    test(`acknowledges ${success ? 'success only after' : 'failure from'} alarm synchronization`, async () => {
      const entered = deferred()
      const release = deferred()
      const acknowledged = deferred()
      const receipts: unknown[] = []
      const errors: unknown[] = []
      const broker = new ScheduleSyncBroker({
        resolveServerUrl: async () => 'http://localhost:9105',
        synchronize: async (url) => {
          expect(url).toBe('http://localhost:9105')
          entered.resolve()
          await release.promise
          if (!success) throw new Error('Alarm quota exceeded')
        },
        reportError: (error) => errors.push(error),
        fetch: async (url, init) => {
          if (url.endsWith('/events')) {
            return new Response(
              new ReadableStream<Uint8Array>({
                start: (controller) => {
                  // Split SSE messages exercise the parser's chunk buffering.
                  controller.enqueue(
                    new TextEncoder().encode('data: {"request'),
                  )
                  controller.enqueue(
                    new TextEncoder().encode('Id":"request-1"}\n\n'),
                  )
                  init.signal?.addEventListener(
                    'abort',
                    () => controller.close(),
                    { once: true },
                  )
                },
              }),
            )
          }
          expect(url).toBe(
            'http://localhost:9105/scheduled-jobs/sync/request-1',
          )
          receipts.push(JSON.parse(String(init.body)))
          acknowledged.resolve()
          return Response.json({ accepted: true })
        },
      })
      const running = broker.start()
      try {
        await entered.promise
        expect(receipts).toEqual([])
        release.resolve()
        await acknowledged.promise
        expect(receipts).toEqual([
          success
            ? { success: true }
            : { success: false, error: 'Alarm quota exceeded' },
        ])
        expect(errors).toHaveLength(success ? 0 : 1)
      } finally {
        release.resolve()
        broker.stop()
        await running
      }
    })
  }

  test('reconnects when the server returns and repairs alarms without a chat view', async () => {
    const repaired = deferred()
    let attempts = 0
    const broker = new ScheduleSyncBroker({
      resolveServerUrl: async () => 'http://localhost:9105',
      reportError: () => {},
      synchronize: async () => {
        repaired.resolve()
      },
      fetch: async (_url, init) => {
        attempts++
        if (attempts === 1) return new Response(null, { status: 503 })
        return new Response(
          new ReadableStream<Uint8Array>({
            start: (controller) => {
              controller.enqueue(
                new TextEncoder().encode('data: {"requestId":null}\n\n'),
              )
              init.signal?.addEventListener('abort', () => controller.close(), {
                once: true,
              })
            },
          }),
        )
      },
    })
    const running = broker.start()
    try {
      await repaired.promise
      expect(attempts).toBe(2)
    } finally {
      broker.stop()
      await running
    }
  })
})
