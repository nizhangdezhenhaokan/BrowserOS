import { describe, expect, it } from 'bun:test'
import {
  COLLECTION_QUEUE_NAMES,
  parseCollectionServiceStatus,
} from './collection-service'

describe('collection service status', () => {
  it('handles unavailable or older browser APIs', () => {
    for (const value of [undefined, null, [], 'ready', { state: 'unknown' }]) {
      expect(parseCollectionServiceStatus(value).state).toBe('unavailable')
    }
  })

  it('requires every named queue before displaying ready', () => {
    const queues = Object.fromEntries(
      COLLECTION_QUEUE_NAMES.map((name) => [name, true]),
    )
    expect(parseCollectionServiceStatus({ state: 'ready', queues }).state).toBe(
      'ready',
    )
    for (const name of COLLECTION_QUEUE_NAMES) {
      expect(
        parseCollectionServiceStatus({
          state: 'ready',
          queues: { ...queues, [name]: 'true' },
        }).state,
      ).toBe('unhealthy')
    }
  })

  it('preserves port conflicts and manager diagnostics', () => {
    expect(
      parseCollectionServiceStatus({
        state: 'port_conflict',
        error: 'port occupied',
        restarts: 2,
        max_restarts: 3,
        log_directory: 'C:\\User Data\\CollectionService\\logs',
      }),
    ).toMatchObject({
      state: 'port_conflict',
      error: 'port occupied',
      restarts: 2,
      maxRestarts: 3,
      logDirectory: 'C:\\User Data\\CollectionService\\logs',
    })
  })
})
