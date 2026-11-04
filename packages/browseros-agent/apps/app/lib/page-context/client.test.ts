import { afterEach, describe, expect, it, mock } from 'bun:test'
import type {
  PageContextCommand,
  PageContextEvent,
  PageContextSnapshot,
} from './types'

mock.module('@/lib/browseros/panelTab', () => ({
  resolvePanelTabId: async () => 7,
}))
const { LocalPageContextClient } = await import('./client')
const originalChrome = globalThis.chrome
const clients: InstanceType<typeof LocalPageContextClient>[] = []
afterEach(() => {
  for (const client of clients) client.stop()
  clients.length = 0
  globalThis.chrome = originalChrome
})

function fixture() {
  const ports: ReturnType<typeof makePort>[] = []
  function makePort() {
    const messages: PageContextCommand[] = []
    let onMessage = (_event: PageContextEvent) => {}
    let onDisconnect = () => {}
    return {
      messages,
      onMessage: {
        addListener: (listener: typeof onMessage) => {
          onMessage = listener
        },
      },
      onDisconnect: {
        addListener: (listener: typeof onDisconnect) => {
          onDisconnect = listener
        },
      },
      disconnect: () => onDisconnect(),
      postMessage: (message: PageContextCommand) => messages.push(message),
      emit: (event: PageContextEvent) => onMessage(event),
    }
  }
  globalThis.chrome = {
    runtime: {
      connect: () => {
        const port = makePort()
        ports.push(port)
        return port
      },
    },
  } as unknown as typeof chrome
  const snapshots: PageContextSnapshot[] = []
  const errors: string[] = []
  const client = new LocalPageContextClient(
    (value) => snapshots.push(value),
    (message) => errors.push(message),
  )
  clients.push(client)
  return { client, ports, snapshots, errors }
}

describe('panel root local context connection', () => {
  it('uses the fixed panel owner, receives metadata, and reads full HTML only on demand', async () => {
    const { client, ports, snapshots } = fixture()
    await client.start()
    const port = ports[0]
    expect(port.messages[0]).toMatchObject({ type: 'open', ownerTabId: 7 })
    port.emit({
      type: 'snapshot',
      snapshot: { ownerTabId: 7, tabIds: [7], pages: [] },
    })
    expect(snapshots).toHaveLength(1)
    expect(port.messages.some((message) => message.type === 'read')).toBe(false)
    const pending = client.read(7)
    const request = port.messages.at(-1)
    if (request?.type !== 'read') throw new Error('expected read command')
    port.emit({
      type: 'context',
      requestId: request.requestId,
      context: {
        tabId: 7,
        windowId: 1,
        url: 'http://example.test',
        title: '',
        status: 'captured',
        dom: 'FULL_LOCAL_DOM',
      },
    })
    expect((await pending)?.dom).toBe('FULL_LOCAL_DOM')
  })

  it.each([{ tabIds: [8, 9] }, { tabIds: [] }])(
    'restores explicit bindings after a worker disconnect (%j)',
    async ({ tabIds: restoredTabIds }) => {
      const tabIds = [...restoredTabIds]
      const { client, ports, errors } = fixture()
      await client.start()
      client.bind(tabIds)
      ports[0].emit({
        type: 'snapshot',
        snapshot: { ownerTabId: 7, tabIds, pages: [] },
      })
      const pending = client.read(8)
      ports[0].disconnect()
      expect(await pending).toBeUndefined()
      await new Promise((resolve) => setTimeout(resolve, 1_020))
      expect(ports).toHaveLength(2)
      expect(ports[1].messages[0]).toEqual({
        type: 'open',
        ownerTabId: 7,
        tabIds,
      })
      expect(errors).toHaveLength(1)
    },
  )
})
