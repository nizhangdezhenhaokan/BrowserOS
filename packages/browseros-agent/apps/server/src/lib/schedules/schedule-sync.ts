/** Server-to-extension handoff: a saved job is ready only after its alarm exists. */
export class ScheduleSync {
  private readonly subscribers = new Set<(requestId: string | null) => void>()
  private readonly pending = new Map<
    string,
    (result: { success: boolean; error?: string }) => void
  >()

  constructor(private readonly timeoutMs = 10_000) {}

  subscribe(signal?: AbortSignal): ReadableStream<Uint8Array> {
    let cleanup = () => {}
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        let closed = false
        const encoder = new TextEncoder()
        const send = (requestId: string | null) => {
          if (closed) return
          try {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ requestId })}\n\n`),
            )
          } catch {
            cleanup()
          }
        }
        // A new worker repairs alarms even when no creation is in progress.
        const heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': heartbeat\n\n'))
          } catch {
            cleanup()
          }
        }, 15_000)
        cleanup = () => {
          closed = true
          clearInterval(heartbeat)
          this.subscribers.delete(send)
          signal?.removeEventListener('abort', abort)
        }
        const abort = () => {
          if (closed) return
          cleanup()
          controller.close()
        }
        this.subscribers.add(send)
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) {
          abort()
          return
        }
        send(null)
        for (const requestId of this.pending.keys()) send(requestId)
      },
      cancel: () => cleanup(),
    })
  }

  /** Also used after rollback so the extension removes any orphaned alarm. */
  notify(): void {
    for (const send of this.subscribers) send(null)
  }

  request(): Promise<void> {
    const requestId = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error('浏览器未确认定时任务闹钟，请确认扩展已启用后重试。'))
      }, this.timeoutMs)
      this.pending.set(requestId, (result) => {
        clearTimeout(timer)
        this.pending.delete(requestId)
        if (result.success) resolve()
        else reject(new Error(result.error || '浏览器注册定时任务闹钟失败。'))
      })
      for (const send of this.subscribers) send(requestId)
    })
  }

  acknowledge(
    requestId: string,
    result: { success: boolean; error?: string },
  ): boolean {
    const complete = this.pending.get(requestId)
    if (!complete) return false
    complete(result)
    return true
  }
}

export const scheduleSync = new ScheduleSync()
