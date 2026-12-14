import { createHash, randomBytes } from 'node:crypto'
import {
  NATIVE_CLIENT_TICKET_PREFIX,
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  type NativeClientConnection,
  NativeClientTicketSchema,
} from '@browseros/harness-protocol/native/client-connection'

const lifetimeMs = 15_000
const maxPendingTickets = 16
const digest = (ticket: string) =>
  createHash('sha256').update(ticket).digest('hex')

/** 每代 Host 持有有限的票摘要，单调时钟约束实际接纳期限。 */
export function createNativeClientTickets(
  extensionId: string,
  hostEpoch: string,
) {
  const origin = `chrome-extension://${extensionId}`
  const pending = new Map<string, number>()
  let closed = false
  return {
    issue(caller: string, port: number): NativeClientConnection | null {
      if (closed || caller !== extensionId) return null
      const now = performance.now()
      for (const [key, expires] of pending) {
        if (expires <= now) pending.delete(key)
      }
      if (pending.size >= maxPendingTickets) return null
      const ticket = randomBytes(32).toString('base64url')
      pending.set(digest(ticket), now + lifetimeMs)
      return { port, hostEpoch, ticket, expiresAt: Date.now() + lifetimeMs }
    },
    redeem(request: Request, port: number): boolean {
      if (closed || request.headers.get('origin') !== origin) return false
      const url = new URL(request.url)
      if (
        url.hostname !== '127.0.0.1' ||
        Number(url.port || 80) !== port ||
        url.search
      )
        return false
      const [protocol, credential, ...extra] =
        request.headers
          .get('sec-websocket-protocol')
          ?.split(',')
          .map((part) => part.trim()) ?? []
      if (
        protocol !== NATIVE_CLIENT_WEBSOCKET_PROTOCOL ||
        !credential?.startsWith(NATIVE_CLIENT_TICKET_PREFIX) ||
        extra.length
      )
        return false
      const ticket = NativeClientTicketSchema.safeParse(
        credential.slice(NATIVE_CLIENT_TICKET_PREFIX.length),
      )
      if (!ticket.success) return false
      const key = digest(ticket.data)
      const expires = pending.get(key)
      // 升级尝试同步消费一次，失败时由调用方重新取票。
      return (
        expires !== undefined &&
        pending.delete(key) &&
        expires > performance.now()
      )
    },
    close() {
      closed = true
      pending.clear()
    },
  }
}
