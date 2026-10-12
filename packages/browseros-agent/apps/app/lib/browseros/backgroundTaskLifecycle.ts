export function isBrowserShutdownError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : error
  return message === 'The browser is shutting down.'
}

export class BackgroundTaskLifecycle {
  private stopped = false
  private shuttingDown = false
  private abortController = new AbortController()
  private readonly cleanups = new Set<() => void>()

  constructor(
    private readonly reportError: (error: unknown, operation: string) => void,
  ) {}

  get isStopped(): boolean {
    return this.stopped
  }

  get signal(): AbortSignal {
    return this.abortController.signal
  }

  addCleanup(cleanup: () => void): void {
    if (this.stopped) {
      this.cleanup(cleanup)
      return
    }
    this.cleanups.add(cleanup)
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.abortController.abort()
    const cleanups = [...this.cleanups]
    this.cleanups.clear()
    for (const cleanup of cleanups) this.cleanup(cleanup)
  }

  resume(): boolean {
    if (!this.stopped || this.shuttingDown) return false
    this.stopped = false
    this.abortController = new AbortController()
    return true
  }

  async run(
    operation: string,
    task: (signal: AbortSignal) => Promise<unknown>,
  ): Promise<void> {
    if (this.stopped) return
    const signal = this.signal
    try {
      await task(signal)
    } catch (error) {
      if (
        signal.aborted &&
        error instanceof Error &&
        error.name === 'AbortError'
      )
        return
      this.handleError(error, operation)
    }
  }

  handleError(error: unknown, operation: string): void {
    if (this.stopped && error instanceof Error && error.name === 'AbortError')
      return
    if (isBrowserShutdownError(error)) {
      this.shuttingDown = true
      this.stop()
      return
    }
    try {
      this.reportError(error, operation)
    } catch {}
  }

  private cleanup(cleanup: () => void): void {
    try {
      cleanup()
    } catch (error) {
      this.handleError(error, 'cleanup')
    }
  }
}
