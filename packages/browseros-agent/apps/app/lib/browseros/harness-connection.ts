import '@browseros/harness-protocol/browser-config'
import { createHarnessClient } from '@browseros/harness-client/client'
import type { HarnessServerNotification } from '@browseros/harness-protocol/app/methods'
import {
  NATIVE_CLIENT_TICKET_PREFIX,
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  NativeClientConnectionSchema,
} from '@browseros/harness-protocol/native/client-connection'
import { foregroundConnection } from './harness-panel-activity'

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
  // Chromium 同时只能持有一个取票回调。排队者可撤回，已进入的回调须等
  // 原生结算再交接。Client 的 awaitSocket 仍可立即退出，锁不覆盖握手和 RPC。
  const issue = () =>
    new Promise<unknown>((resolve, reject) => {
      signal?.throwIfAborted()
      api.getHarnessConnection((result) => {
        if (browser?.runtime?.lastError || !result)
          reject(new Error('Harness connection is unavailable'))
        else resolve(result)
      })
    })
  const locks = globalThis.navigator?.locks
  const connection = locks
    ? await locks.request(
        'browseros.harness.native-client-ticket',
        signal ? { signal } : {},
        issue,
      )
    : await issue()
  signal?.throwIfAborted()
  return NativeClientConnectionSchema.parse(connection)
}

/** 每个连接代次通过 Chromium 重新取票，票只保留到 socket 构造完成。 */
export function createBrowserOSHarnessClient(
  onNotification?: (notification: HarnessServerNotification) => void,
  purpose?: 'presentation',
) {
  let expectedHostEpoch: string | undefined
  return createHarnessClient({
    url: 'ws://127.0.0.1/harness/ws',
    maxReassembledBytes: 1_048_576,
    clientInfo: { name: 'browseros-extension', version: '1' },
    ...(onNotification && { onNotification }),
    async createSocket(base, signal) {
      if (signal && purpose !== 'presentation') foregroundConnection(signal)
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
