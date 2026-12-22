import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'

/** 只验证本机夹具创建的环回监听。重新独占原端口后再等待实际关闭。 */
export async function verifyLoopbackRelease(endpoint: string | URL) {
  const port = Number(new URL(endpoint).port)
  assert(Number.isInteger(port) && port > 0 && port <= 65535)
  const listener = createServer()
  const bound = once(listener, 'listening')
  listener.listen({ host: '127.0.0.1', port, exclusive: true })
  await bound
  const closed = once(listener, 'close')
  listener.close()
  await closed
}
