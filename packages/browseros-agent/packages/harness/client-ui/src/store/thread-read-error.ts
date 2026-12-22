type Problem = 'changed' | 'denied' | 'invalid' | 'unsupported' | 'stale'
export class ThreadDirectoryError extends Error {
  constructor(
    readonly reason: Problem,
    readonly resource: 'directory' | 'history' | 'turn' = 'directory',
  ) {
    super(reason)
  }
}
