import { A2AError } from './sdk/errors'

export type A2AErrorStatus = 400 | 401 | 403 | 404 | 409 | 422 | 499 | 502 | 504

export class A2AClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: A2AErrorStatus = 502,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'A2AClientError'
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        retryable: this.status === 504,
      },
    }
  }
}

export class A2AConfigurationError extends A2AClientError {
  constructor(
    message: string,
    code = 'A2A_CONFIGURATION_ERROR',
    status: A2AErrorStatus = 400,
  ) {
    super(code, message, status)
  }
}

/** Never send arbitrary remote response text, URLs, headers or SDK stacks to logs/API clients. */
export function normalizeA2AError(
  error: unknown,
  signal?: AbortSignal,
): A2AClientError {
  if (signal?.aborted) {
    return signal.reason?.name === 'TimeoutError'
      ? new A2AClientError('A2A_TIMEOUT', 'The A2A operation timed out', 504)
      : new A2AClientError('A2A_ABORTED', 'The A2A operation was canceled', 499)
  }
  if (error instanceof A2AClientError) return error
  if (error instanceof A2AError) {
    const status =
      error.reason === 'TASK_NOT_FOUND'
        ? 404
        : error.reason === 'TASK_NOT_CANCELABLE'
          ? 409
          : 502
    return new A2AClientError(
      error.reason,
      `Remote A2A request failed (${error.reason})`,
      status,
      { cause: error },
    )
  }
  return new A2AClientError(
    'A2A_REMOTE_ERROR',
    'Unable to complete the remote A2A request',
    502,
    { cause: error },
  )
}
