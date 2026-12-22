import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'

/** 每次操作独占一次换票连接。视图失效或超时只结束本次等待。 */
export async function withShortHarnessConnection<
  Client extends { connect(): Promise<InitializeResult>; close(): void },
  Result,
>(
  lifetime: AbortSignal,
  create: () => Client,
  request: (
    client: Client,
    signal: AbortSignal,
    connection: InitializeResult,
  ) => Promise<Result>,
  timeoutMs = 10_000,
) {
  lifetime.throwIfAborted()
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(timeoutMs)])
  const client = create()
  const stopWaiting = () => client.close()
  signal.addEventListener('abort', stopWaiting, { once: true })
  try {
    const connection = await client.connect()
    signal.throwIfAborted()
    const result = await request(client, signal, connection)
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', stopWaiting)
    if (!signal.aborted) client.close()
  }
}
