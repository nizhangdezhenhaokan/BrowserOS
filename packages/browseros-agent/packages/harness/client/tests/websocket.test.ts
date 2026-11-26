import { expect, test } from 'bun:test'
import { connectHarnessWebSocket } from '@browseros/harness-client/websocket'
import { websocketFrames } from '@browseros/harness-protocol/rpc/websocket-framing'

function serve(websocket: Bun.WebSocketHandler<undefined>) {
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, server) {
      if (server.upgrade(request)) return undefined
      return new Response(null, { status: 400 })
    },
    websocket,
  })
}

const createSocket = (url: string | URL) => new WebSocket(url)

test('上行发送单条文本，下行按序重组跨分片的 UTF-8', async () => {
  const outgoing = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'health/ping',
  })
  const large = JSON.stringify({ text: '浏览器😀' })
  const short = JSON.stringify({ text: 'ok' })
  const sent = Promise.withResolvers<string | Buffer>()
  const server = serve({
    message(ws, message) {
      sent.resolve(message)
      for (const frame of websocketFrames(large, 1)) {
        if (typeof frame === 'string') ws.sendText(frame)
        else ws.sendBinary(frame)
      }
      ws.sendText(short)
    },
  })
  try {
    const done = Promise.withResolvers<void>()
    const received: string[] = []
    const transport = await connectHarnessWebSocket({
      url: server.url.href,
      createSocket,
      maxReassembledBytes: new TextEncoder().encode(large).length,
      onMessage(text) {
        received.push(text)
        if (text === short) done.resolve()
      },
    })
    transport.send(outgoing)
    expect(await sent.promise).toBe(outgoing)
    await done.promise
    expect(received).toEqual([large, short])
    transport.close()
    const firstReason = transport.signal.reason
    transport.close()
    expect(transport.signal.aborted).toBe(true)
    expect(transport.signal.reason).toBe(firstReason)
    expect(() => transport.send(outgoing)).toThrow()
  } finally {
    await server.stop(true)
  }
})

test('服务端在一条消息中途关闭，下一连接可独立接收完整文本', async () => {
  const short = '{"result":1}'
  const received: string[] = []
  let connections = 0
  const server = serve({
    message(ws) {
      if (++connections === 1) {
        ws.sendBinary(new Uint8Array([0xe4]))
        ws.close(1000)
      } else {
        ws.sendText(short)
      }
    },
  })
  try {
    const done = Promise.withResolvers<void>()
    const options = {
      url: server.url.href,
      createSocket,
      maxReassembledBytes: 32,
      onMessage(text: string) {
        received.push(text)
        done.resolve()
      },
    }
    const first = await connectHarnessWebSocket(options)
    const disconnected = Promise.withResolvers<void>()
    first.signal.addEventListener('abort', () => disconnected.resolve(), {
      once: true,
    })
    first.send('{}')
    await disconnected.promise
    expect(first.signal.reason).toMatchObject({
      message: expect.stringContaining('1000'),
    })
    expect(received).toEqual([])
    const second = await connectHarnessWebSocket(options)
    second.send('{}')
    await done.promise
    expect(received).toEqual([short])
    second.close()
  } finally {
    await server.stop(true)
  }
})

test('重组超限时结束连接，后续帧不会交给 RPC', async () => {
  const received: string[] = []
  const server = serve({
    message(ws) {
      ws.sendBinary(new Uint8Array(3).fill(0x61))
      ws.sendBinary(new Uint8Array(2).fill(0x61))
      ws.sendText('\n')
      ws.sendText('{}')
    },
  })
  try {
    const transport = await connectHarnessWebSocket({
      url: server.url.href,
      createSocket,
      maxReassembledBytes: 4,
      onMessage: (text) => received.push(text),
    })
    const disconnected = Promise.withResolvers<void>()
    transport.signal.addEventListener('abort', () => disconnected.resolve(), {
      once: true,
    })
    transport.send('{}')
    await disconnected.promise
    expect(transport.signal.reason).toMatchObject({
      cause: { message: 'WebSocket 分片长度无效' },
    })
    expect(received).toEqual([])
  } finally {
    await server.stop(true)
  }
})

test('取消连接时保留原原因，升级拒绝会结束打开等待', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(null, { status: 403 }),
  })
  try {
    const controller = new AbortController()
    const reason = new Error('测试取消')
    const options = {
      url: server.url.href,
      createSocket,
      maxReassembledBytes: 32,
      onMessage() {},
    }
    const connecting = connectHarnessWebSocket({
      ...options,
      signal: controller.signal,
    })
    controller.abort(reason)
    await expect(connecting).rejects.toBe(reason)
    await expect(connectHarnessWebSocket(options)).rejects.toThrow(
      'Harness WebSocket 连接失败',
    )
  } finally {
    await server.stop(true)
  }
})
