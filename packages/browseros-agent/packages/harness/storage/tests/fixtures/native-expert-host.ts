import { Database } from 'bun:sqlite'
import { expect } from 'bun:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import {
  NATIVE_CLIENT_CONNECT,
  NATIVE_CLIENT_CONNECTION,
  NATIVE_CLIENT_TICKET_PREFIX,
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  NativeClientConnectionSchema,
} from '@browseros/harness-protocol/native/client-connection'
import { HOST_IPC_VERSION } from '@browseros/harness-protocol/native/host-ipc'
import { runNativeHost } from '../../../../../apps/server/src/harness/native-host'
import {
  createNativeProductOptions,
  type NativeProductBrowserOptions,
} from '../../../../../apps/server/src/harness/native-product-bootstrap'
import type { NativeProductChatOptions } from '../../../../../apps/server/src/harness/native-product-chat-config'
import type { NativeProductExpertOptions } from '../../../../../apps/server/src/harness/native-product-expert-config'
import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { caller } from './core-sqlite-harness'
import { connectWire, privateCalls } from './wire-client'

export const extensionId = 'a'.repeat(32)
export const profileBinding = caller('fixture').principal

export function owner(path: string) {
  using db = new Database(path, { readonly: true })
  return db
    .query<{ host_epoch: string | null }, []>(
      'SELECT host_epoch FROM harness_host_ownership',
    )
    .get()?.host_epoch
}

export function prepare(
  path: string,
  options: NativeProductExpertOptions | undefined,
  model?: NativeProductBrowserOptions,
  chat?: NativeProductChatOptions,
  browser?: NativeProductBrowserOptions,
  binding = profileBinding,
  services?: Parameters<typeof createNativeProductOptions>[5],
) {
  const identity = {
    browserEpoch: crypto.randomUUID(),
    launchId: crypto.randomUUID(),
    profileBinding: binding,
  }
  const product = createNativeProductOptions(
    { database: path, extensionId, identity },
    browser,
    options,
    model,
    chat,
    services,
  )
  const handshake = {
    ...identity,
    ipcVersion: HOST_IPC_VERSION,
    clientConnection: NATIVE_CLIENT_CONNECTION,
  }
  return { product, identity, handshake }
}

export function start(
  path: string,
  composition: 'static' | 'cordis',
  options: NativeProductExpertOptions,
  model?: NativeProductBrowserOptions,
) {
  const prepared = prepare(path, options, model)
  const { experts } = prepared.product.bootstrap
  assert(experts)
  return { ...startProduct(composition, prepared), experts }
}

export function startProduct(
  composition: 'static' | 'cordis',
  { product, identity, handshake }: ReturnType<typeof prepare>,
  createHost: Parameters<typeof runNativeHost>[0]['createHost'] = (boot) =>
    createHostLifecycle({ ...boot, composition }),
) {
  const { hostEpoch } = product.bootstrap
  const input = new PassThrough()
  const output = new PassThrough()
  const { lines, rpc, nextFrame } = privateCalls({ input, output })
  const running = runNativeHost({
    ...product,
    identity,
    input,
    output,
    createHost,
  })
  const earlyExit = running.then(() => {
    throw new Error('Native Host 提前退出')
  })
  void earlyExit.catch(() => {})
  const request = (method: string, params: object, id?: string) =>
    Promise.race([rpc(method, params, id), earlyExit])
  const wires: ReturnType<typeof connectWire>[] = []
  async function issue() {
    const { port, ticket } = NativeClientConnectionSchema.parse(
      (await request(NATIVE_CLIENT_CONNECT, { extensionId })).result,
    )
    return {
      url: new URL(`ws://127.0.0.1:${port}/harness/ws`),
      headers: {
        origin: `chrome-extension://${extensionId}`,
        'sec-websocket-protocol': `${NATIVE_CLIENT_WEBSOCKET_PROTOCOL}, ${NATIVE_CLIENT_TICKET_PREFIX}${ticket}`,
      },
    }
  }
  async function connect(issued?: Awaited<ReturnType<typeof issue>>) {
    const { url, headers } = issued ?? (await issue())
    const wire = connectWire(url, headers)
    wires.push(wire)
    const initialized = await wire.initialize()
    expect(initialized.hostEpoch).toBe(hostEpoch)
    expect(
      initialized.capabilities.transport.maxSubscriptionsPerConnection,
    ).toBe(2)
    return wire
  }
  return {
    request,
    nextFrame,
    handshake,
    hostEpoch,
    issue,
    connect,
    input,
    running,
    async close() {
      input.end()
      await Promise.all(wires.map((wire) => wire.close()))
      lines.close()
      await running
      output.destroy()
    },
  }
}
