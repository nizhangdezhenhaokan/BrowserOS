import { EventSourceParserStream } from 'eventsource-parser/stream'

export interface ScheduleSyncBrokerDeps {
  resolveServerUrl(): Promise<string>
  fetch(input: string, init: RequestInit): Promise<Response>
  synchronize(serverUrl: string, signal: AbortSignal): Promise<void>
  reportError(error: unknown): void
}

/** Owns the scheduling subscription independently of any mounted chat card. */
export class ScheduleSyncBroker {
  private abort: AbortController | undefined
  private running: Promise<void> | undefined

  constructor(private readonly deps: ScheduleSyncBrokerDeps) {}

  start(): Promise<void> {
    if (this.running) return this.running
    const controller = new AbortController()
    this.abort = controller
    this.running = this.run(controller.signal).finally(() => {
      this.running = undefined
    })
    return this.running
  }

  stop(): void {
    this.abort?.abort()
  }

  private async run(signal: AbortSignal): Promise<void> {
    let delay = 250
    while (!signal.aborted) {
      try {
        await this.consume(signal)
        delay = 250
      } catch (error) {
        if (signal.aborted) return
        this.deps.reportError(error)
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, delay)
        signal.addEventListener('abort', done, { once: true })
        if (signal.aborted) done()
      })
      delay = Math.min(delay * 2, 5000)
    }
  }

  private async consume(signal: AbortSignal): Promise<void> {
    const serverUrl = await this.deps.resolveServerUrl()
    signal.throwIfAborted()
    const response = await this.deps.fetch(
      `${serverUrl}/scheduled-jobs/events`,
      {
        headers: { Accept: 'text/event-stream' },
        signal,
      },
    )
    if (!response.ok || !response.body) {
      throw new Error(`定时任务同步服务不可用 (${response.status})`)
    }
    const events = response.body
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(new EventSourceParserStream())
    for await (const event of events) {
      signal.throwIfAborted()
      const data: unknown = JSON.parse(event.data)
      if (!data || typeof data !== 'object' || !('requestId' in data)) continue
      const requestId = data.requestId
      if (requestId !== null && typeof requestId !== 'string') continue
      let result: { success: boolean; error?: string } = { success: true }
      try {
        await this.deps.synchronize(serverUrl, signal)
      } catch (error) {
        signal.throwIfAborted()
        result = {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        }
        this.deps.reportError(error)
      }
      if (requestId) {
        const ack = await this.deps.fetch(
          `${serverUrl}/scheduled-jobs/sync/${encodeURIComponent(requestId)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(result),
            signal,
          },
        )
        if (!ack.ok) throw new Error(`定时任务同步确认失败 (${ack.status})`)
      } else if (!result.success) {
        // Retry a failed initial reconciliation instead of leaving old alarms
        // missing until a chat happens to create another task.
        throw new Error(result.error)
      }
    }
  }
}
