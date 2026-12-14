import '@browseros/harness-protocol/browser-config'
import { createHarnessClient } from '@browseros/harness-client/client'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import {
  NATIVE_CLIENT_TICKET_PREFIX,
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  NativeClientConnectionSchema,
} from '@browseros/harness-protocol/native/client-connection'

/** 仅在回调作用域读取 Chromium API 的 lastError。 */
export async function requestBrowserOSHarnessConnection(signal?: AbortSignal) {
  signal?.throwIfAborted()
  const browser = (
    globalThis as {
      chrome?: typeof chrome & { runtime?: { lastError?: unknown } }
    }
  ).chrome
  const api = browser?.browserOS
  if (typeof api?.getHarnessConnection !== 'function')
    throw new Error('Harness connection is unavailable')
  const connection = await new Promise((resolve, reject) => {
    const abort = () => reject(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      api.getHarnessConnection((result) => {
        signal?.removeEventListener('abort', abort)
        if (browser?.runtime?.lastError || !result)
          reject(new Error('Harness connection is unavailable'))
        else resolve(result)
      })
    } catch (error) {
      signal?.removeEventListener('abort', abort)
      reject(error)
    }
  })
  signal?.throwIfAborted()
  return NativeClientConnectionSchema.parse(connection)
}

/** 每个连接代次通过 Chromium 重新取票，票只保留到 socket 构造完成。 */
export function createBrowserOSHarnessClient(
  onNotification?: (notification: HarnessServerNotification) => void,
) {
  let expectedHostEpoch: string | undefined
  return createHarnessClient({
    url: 'ws://127.0.0.1/harness/ws',
    maxReassembledBytes: 1_048_576,
    clientInfo: { name: 'browseros-extension', version: '1' },
    ...(onNotification && { onNotification }),
    async createSocket(base, signal) {
      const { hostEpoch, port, ticket } =
        await requestBrowserOSHarnessConnection(signal)
      expectedHostEpoch = hostEpoch
      const endpoint = new URL(base)
      endpoint.port = String(port)
      return new WebSocket(endpoint, [
        NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
        `${NATIVE_CLIENT_TICKET_PREFIX}${ticket}`,
      ])
    },
    validateInitialization(initialization) {
      if (initialization.hostEpoch !== expectedHostEpoch)
        throw new Error('Harness Host identity changed')
    },
  })
}
