import { describe, expect, it, mock } from 'bun:test'
import {
  BackgroundTaskLifecycle,
  isBrowserShutdownError,
} from './backgroundTaskLifecycle'

describe('BackgroundTaskLifecycle', () => {
  it('handles rejected tasks while keeping ordinary failures visible', async () => {
    const report = mock((_error: unknown, _operation: string) => {})
    const tasks = new BackgroundTaskLifecycle(report)
    const readError = new Error('Storage read failed')
    const writeError = new Error('Storage write failed')

    await tasks.run('read', () => Promise.reject(readError))
    await tasks.run('write', async () => {
      await Promise.resolve()
      throw writeError
    })

    expect(report.mock.calls).toEqual([
      [readError, 'read'],
      [writeError, 'write'],
    ])
    expect(tasks.isStopped).toBe(false)
  })

  it('stops on shutdown rejection and prevents further API work', async () => {
    const report = mock(() => {})
    const tasks = new BackgroundTaskLifecycle(report)
    const stopBroker = mock(() => {})
    const unsubscribe = mock(() => {})
    const nextTask = mock(async () => {})
    tasks.addCleanup(stopBroker)
    tasks.addCleanup(unsubscribe)

    await tasks.run('start', () =>
      Promise.reject(new Error('The browser is shutting down.')),
    )
    tasks.stop()
    await tasks.run('next', nextTask)

    expect(tasks.isStopped).toBe(true)
    expect(stopBroker).toHaveBeenCalledTimes(1)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(nextTask).not.toHaveBeenCalled()
    expect(report).not.toHaveBeenCalled()
  })

  it('handles synchronous API failures and failing diagnostics', async () => {
    const report = mock(() => {
      throw new Error('Diagnostics unavailable')
    })
    const tasks = new BackgroundTaskLifecycle(report)

    await tasks.run('api', () => {
      throw new Error('API unavailable')
    })

    expect(report).toHaveBeenCalledTimes(1)
  })

  it('continues cleanup after a failing unsubscribe', () => {
    const report = mock(() => {})
    const tasks = new BackgroundTaskLifecycle(report)
    const nextCleanup = mock(() => {})
    const error = new Error('Unsubscribe failed')
    tasks.addCleanup(() => {
      throw error
    })
    tasks.addCleanup(nextCleanup)

    tasks.stop()

    expect(report).toHaveBeenCalledWith(error, 'cleanup')
    expect(nextCleanup).toHaveBeenCalledTimes(1)
  })

  it('immediately removes a subscription registered after shutdown', () => {
    const tasks = new BackgroundTaskLifecycle(() => {})
    const unsubscribe = mock(() => {})
    tasks.stop()

    tasks.addCleanup(unsubscribe)

    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('does not classify ordinary server errors as browser shutdown', () => {
    expect(isBrowserShutdownError('The browser is shutting down.')).toBe(true)
    expect(isBrowserShutdownError(new Error('Server is shutting down.'))).toBe(
      false,
    )
    expect(isBrowserShutdownError(new Error('Failed to fetch'))).toBe(false)
  })

  it('allows services to resume after a canceled suspension', async () => {
    const tasks = new BackgroundTaskLifecycle(() => {})
    const unsubscribe = mock(() => {})
    const restart = mock(async () => {})
    tasks.addCleanup(unsubscribe)
    tasks.stop()

    expect(tasks.resume()).toBe(true)
    await tasks.run('resume', restart)
    expect(restart).toHaveBeenCalledTimes(1)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(tasks.resume()).toBe(false)
  })

  it('does not resume after a shutdown error arrives during suspension', () => {
    const tasks = new BackgroundTaskLifecycle(() => {})
    tasks.stop()
    tasks.handleError(new Error('The browser is shutting down.'), 'late-reply')

    expect(tasks.resume()).toBe(false)
    expect(tasks.isStopped).toBe(true)
  })

  it('does not report cancellation from an old scope after resuming', async () => {
    const report = mock(() => {})
    const tasks = new BackgroundTaskLifecycle(report)
    const pending = Promise.withResolvers<void>()
    const oldSignal = tasks.signal
    const task = tasks.run('pending', async (signal) => {
      await pending.promise
      signal.throwIfAborted()
    })

    tasks.stop()
    tasks.resume()
    pending.resolve()
    await task

    expect(oldSignal.aborted).toBe(true)
    expect(tasks.signal.aborted).toBe(false)
    expect(report).not.toHaveBeenCalled()
  })
})
