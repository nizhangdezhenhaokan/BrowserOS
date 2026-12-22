import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { HistoryReadParams } from '@browseros/harness-protocol/app/history'
import type {
  Thread,
  ThreadListParams,
} from '@browseros/harness-protocol/app/thread'
import { type SqliteAccessScope, sqliteIdentity } from './access-scope'

type ThreadListPosition = Pick<Thread, 'threadId' | 'updatedAt'>
const threadListVersion = 1
const historyVersion = 1
const cursorLifetimeMs = 15 * 60 * 1000

/** 列表和历史分别绑定各自查询，复用同一签名和编码规则。 */
function createCursorSigner() {
  const key = randomBytes(32)
  return (bindings: readonly unknown[], label: string) => {
    const binding = JSON.stringify(bindings)
    function mac(body: string): Buffer {
      return createHmac('sha256', key)
        .update(binding)
        .update('\0')
        .update(body)
        .digest()
    }
    return {
      decode(cursor: string): unknown {
        const separator = cursor.indexOf('.')
        const body = cursor.slice(0, separator)
        const tag = cursor.slice(separator + 1)
        if (separator <= 0 || tag.length !== 43) throw new Error(`${label}无效`)
        const signature = Buffer.from(tag, 'base64url')
        if (
          signature.length !== 32 ||
          signature.toString('base64url') !== tag ||
          !timingSafeEqual(signature, mac(body))
        )
          throw new Error(`${label}无效`)
        return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
      },
      encode(position: readonly (number | string)[]): string {
        const body = Buffer.from(JSON.stringify(position)).toString('base64url')
        return `${body}.${mac(body).toString('base64url')}`
      },
    }
  }
}

/** 每个 Storage 实例持有一个列表签发器，读写视图共用。 */
export function createSqliteThreadListCursor(now = () => performance.now()) {
  const signFor = createCursorSigner()
  return Object.freeze({
    page(scope: SqliteAccessScope, params: ThreadListParams) {
      // 授权与筛选只作为签名输入，游标正文只携带位置和有效期。
      const { decode, encode } = signFor(
        [
          'thread/list',
          scope.scope,
          scope.threadAccess,
          params.archived ?? false,
          params.includeInternal ?? false,
          params.query ?? null,
        ],
        'SQLite Thread 列表游标',
      )
      const observedAt = Math.floor(now())
      let expiresAt = observedAt + cursorLifetimeMs
      let after: ThreadListPosition | undefined

      if (params.cursor !== undefined) {
        const decoded = decode(params.cursor)
        if (!Array.isArray(decoded) || decoded.length !== 4)
          throw new Error('SQLite Thread 列表游标格式无效')
        const [version, expiration, updatedAt, threadId] = decoded
        if (
          version !== threadListVersion ||
          !Number.isSafeInteger(expiration) ||
          !Number.isSafeInteger(updatedAt) ||
          updatedAt < 0
        )
          throw new Error('SQLite Thread 列表游标格式无效')
        if (observedAt >= expiration)
          throw new Error('SQLite Thread 列表游标已过期')
        expiresAt = expiration
        after = { updatedAt, threadId: sqliteIdentity(threadId) }
      }

      return {
        after,
        next({ updatedAt, threadId }: ThreadListPosition): string {
          return encode([threadListVersion, expiresAt, updatedAt, threadId])
        },
      }
    },
  })
}

export type SqliteThreadListCursor = ReturnType<
  typeof createSqliteThreadListCursor
>

/** 续页沿用首屏的事件边界和有效期，查询页大小可以调整。 */
export function createSqliteHistoryCursor(now = () => performance.now()) {
  const signFor = createCursorSigner()
  return Object.freeze({
    page(
      scope: SqliteAccessScope,
      params: HistoryReadParams,
      projectorVersion: number,
      currentThroughSeq: number,
    ) {
      const { decode, encode } = signFor(
        [
          'history/read',
          scope.scope,
          scope.threadAccess,
          params.threadId,
          projectorVersion,
        ],
        'SQLite 历史游标',
      )
      const observedAt = Math.floor(now())
      let expiresAt = observedAt + cursorLifetimeMs
      let throughSeq = params.throughSeq ?? currentThroughSeq
      let afterCreatedSeq = 0

      if (params.cursor !== undefined) {
        const decoded = decode(params.cursor)
        if (!Array.isArray(decoded) || decoded.length !== 4)
          throw new Error('SQLite 历史游标格式无效')
        const [version, expiration, boundary, position] = decoded
        if (
          version !== historyVersion ||
          !Number.isSafeInteger(expiration) ||
          !Number.isSafeInteger(boundary) ||
          !Number.isSafeInteger(position) ||
          position < 2 ||
          position >= boundary
        )
          throw new Error('SQLite 历史游标格式无效')
        if (observedAt >= expiration) throw new Error('SQLite 历史游标已过期')
        if (params.throughSeq !== undefined && params.throughSeq !== boundary)
          throw new Error('SQLite 历史游标的固定边界与请求不一致')
        expiresAt = expiration
        throughSeq = boundary
        afterCreatedSeq = position
      }

      return {
        throughSeq,
        afterCreatedSeq,
        next(createdSeq: number): string {
          return encode([historyVersion, expiresAt, throughSeq, createdSeq])
        },
      }
    },
  })
}

export type SqliteHistoryCursor = ReturnType<typeof createSqliteHistoryCursor>

/** 后台列表按入库顺序倒序。续页只向更早的持久记录移动，同毫秒新增不会串入。 */
export function createBackgroundCursor(now = () => performance.now()) {
  const sign = createCursorSigner()
  return (
    scope: SqliteAccessScope,
    kind: 'jobs' | 'workflow',
    agent: string,
    cursor?: string,
  ) => {
    const { decode, encode } = sign(
      [kind, agent, scope.scope, scope.threadAccess],
      '任务游标',
    )
    const at = Math.floor(now())
    let expires = at + cursorLifetimeMs
    let before: number | null = null
    if (cursor !== undefined) {
      const position = decode(cursor)
      if (
        !Array.isArray(position) ||
        position.length !== 2 ||
        !Number.isSafeInteger(position[0]) ||
        position[0] <= at ||
        !Number.isSafeInteger(position[1]) ||
        position[1] < 1
      )
        throw new Error('任务游标已失效')
      expires = position[0]
      before = position[1]
    }
    return {
      before,
      next: (ordinal: bigint) => {
        const value = Number(ordinal)
        if (!Number.isSafeInteger(value) || value < 1)
          throw new Error('目录位置无效')
        return encode([expires, value])
      },
    }
  }
}
export type BackgroundCursor = ReturnType<typeof createBackgroundCursor>
