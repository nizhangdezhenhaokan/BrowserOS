import type {
  PersistenceOperationOptions,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import { AgentExecutionParamsSchema } from '@browseros/harness-protocol/app/agent-execution'
import {
  ThreadTurnLocateParamsSchema,
  ThreadTurnReadParamsSchema,
} from '@browseros/harness-protocol/app/turn'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import type { StorageAccessResolver, StorageThreadAccess } from '../api'

/** 仓储将条件拼入自己的 SQL，标识值始终作为预编译语句的参数。 */
interface ScopePredicate {
  readonly sql: string
  readonly bindings: readonly string[]
}

/** 单次操作的授权快照，由 Storage 内部仓储使用。 */
export interface SqliteAccessScope {
  readonly scope: PersistenceScope
  readonly threadAccess: StorageThreadAccess
  /** 列表读取在 SQL 内限制 Profile 和显式授权的 Thread。 */
  readonly whereThreads: (alias?: string) => ScopePredicate
  /** 点查先核对目标是否在授权内，再由 SQL 查找该 Profile 拥有的真实记录。 */
  readonly whereThread: (threadId: string, alias?: string) => ScopePredicate
  /** 写入已有或新建记录前核对读写种类和传入归属，已有记录仍须用带范围的 SQL 定位。 */
  readonly assertThreadWrite: (profileId: string, threadId: string) => void
}

function record(input: JsonValue | undefined): Record<string, JsonValue> {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new TypeError('SQLite 访问范围必须是普通 JSON 对象')
  return input
}

function assertFields(
  value: Record<string, JsonValue>,
  expected: readonly string[],
): void {
  if (
    Object.keys(value).length !== expected.length ||
    !expected.every((key) => Object.hasOwn(value, key))
  )
    throw new TypeError('SQLite 访问范围字段不匹配')
}

function identity(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0)
    throw new TypeError('SQLite 访问标识必须是非空字符串')
  return value
}

/** 防止 SQLite 的文本绑定或比较改变标识，合法 Unicode 保留原样。 */
export function sqliteIdentity(value: unknown): string {
  const id = identity(value)
  if (id.includes('\0') || /[\uD800-\uDFFF]/u.test(id))
    throw new TypeError('SQLite 记录标识不能包含 NUL 或孤立代理字符')
  return id
}

/** 复用协议 JSON 边界，跨 await 之前只保留独立、冻结的范围字段。 */
export function captureSqliteScope(input: PersistenceScope): PersistenceScope {
  const value = record(JsonValueSchema.parse(input))
  assertFields(value, ['hostEpoch', 'principal', 'authorization', 'access'])
  const principal = record(value.principal)
  assertFields(principal, ['profileId', 'subjectId'])
  const authorization = record(value.authorization)
  assertFields(authorization, ['scopeId', 'policyRevision'])
  const access = value.access
  if (access !== 'read' && access !== 'write')
    throw new TypeError('SQLite 访问种类无效')

  return Object.freeze({
    hostEpoch: identity(value.hostEpoch),
    principal: Object.freeze({
      profileId: sqliteIdentity(principal.profileId),
      subjectId: identity(principal.subjectId),
    }),
    authorization: Object.freeze({
      scopeId: identity(authorization.scopeId),
      policyRevision: identity(authorization.policyRevision),
    }),
    access,
  })
}

function captureThreadAccess(input: unknown): StorageThreadAccess {
  const value = record(JsonValueSchema.parse(input))
  if (value.type === 'root-locator') {
    const { type, ...params } = value
    const { threadId, throughSeq } = ThreadTurnLocateParamsSchema.parse(params)
    return Object.freeze({
      type,
      threadId: sqliteIdentity(threadId),
      throughSeq,
    })
  }
  if (value.type === 'root-turn') {
    const { type, ...params } = value
    const execution =
      'acceptedSeq' in params
        ? AgentExecutionParamsSchema.parse(params)
        : undefined
    const target = execution ?? ThreadTurnReadParamsSchema.parse(params)
    const { threadId, turnId, throughSeq } = target
    return Object.freeze({
      type,
      threadId: sqliteIdentity(threadId),
      turnId: sqliteIdentity(turnId),
      ...(execution && { acceptedSeq: execution.acceptedSeq }),
      throughSeq,
    })
  }
  if (value.type === 'root-history' || value.type === 'root-history-watch') {
    assertFields(value, ['type', 'threadId'])
    return Object.freeze({
      type: value.type,
      threadId: sqliteIdentity(value.threadId),
    })
  }
  if (value.type === 'mcp-audit') {
    assertFields(value, ['type', 'clientId'])
    return Object.freeze({
      type: 'mcp-audit',
      clientId: sqliteIdentity(value.clientId),
    })
  }
  if (
    value.type === 'root-metadata' ||
    value.type === 'plugin-settings' ||
    value.type === 'expert-settings' ||
    value.type === 'expert-unregistration' ||
    value.type === 'expert-config-change' ||
    value.type === 'expert-registration'
  ) {
    assertFields(value, ['type'])
    return Object.freeze({ type: value.type })
  }
  if (value.type === 'profile') {
    assertFields(value, ['type'])
    return Object.freeze({ type: 'profile' })
  }
  if (value.type !== 'threads' || !Array.isArray(value.threadIds))
    throw new TypeError('SQLite 解析器返回的 Thread 范围无效')
  assertFields(value, ['type', 'threadIds'])
  const threadIds = [...new Set(value.threadIds.map(sqliteIdentity))].sort()
  return Object.freeze({ type: 'threads', threadIds: Object.freeze(threadIds) })
}

/** 别名由内部仓储给出，不接受列名或任意 SQL 片段。 */
function columnPrefix(alias?: string): string {
  if (alias === undefined) return ''
  if (typeof alias !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(alias))
    throw new TypeError('SQLite 范围条件的表别名无效')
  return `"${alias}".`
}

/**
 * 每次操作重新向 boot 注入的权威解析范围。
 * 调用方在取得连接租用后、访问持久记录前调用，Host 写入资格仍需独立核对。
 */
export async function resolveSqliteAccessScope(
  resolveAccess: StorageAccessResolver,
  input: PersistenceScope,
  options?: PersistenceOperationOptions,
): Promise<SqliteAccessScope> {
  const signal = options?.signal
  signal?.throwIfAborted()
  const scope = captureSqliteScope(input)
  const decision = await resolveAccess(
    scope,
    signal === undefined ? undefined : Object.freeze({ signal }),
  )
  signal?.throwIfAborted()

  return createScope(scope, captureThreadAccess(decision))
}

/** 仅在原事务完成根会话核验后借给历史回放，不安装到对外的仓储视图。 */
export function historyReplayScope(scope: SqliteAccessScope, threadId: string) {
  const access = scope.threadAccess
  if (access.type !== 'root-history') return scope
  if (threadId !== access.threadId || scope.scope.access !== 'read')
    throw new Error('历史回放超出授权范围')
  return createScope(scope.scope, { type: 'threads', threadIds: [threadId] })
}

export function isRootHistoryAccess(access: StorageThreadAccess) {
  return access.type === 'root-history' || access.type === 'root-history-watch'
}

function createScope(
  scope: PersistenceScope,
  threadAccess: StorageThreadAccess,
): SqliteAccessScope {
  const rootRead =
    threadAccess.type === 'root-metadata' ||
    threadAccess.type === 'root-turn' ||
    threadAccess.type === 'root-locator' ||
    isRootHistoryAccess(threadAccess)
  if (rootRead && scope.access !== 'read')
    throw new Error('根会话目录、历史和执行状态只允许读取')
  const noThreads =
    rootRead ||
    threadAccess.type === 'plugin-settings' ||
    threadAccess.type === 'expert-settings' ||
    threadAccess.type === 'expert-unregistration' ||
    threadAccess.type === 'expert-config-change' ||
    threadAccess.type === 'expert-registration' ||
    threadAccess.type === 'mcp-audit'
  const profileId = scope.principal.profileId
  const allowedIds =
    threadAccess.type === 'threads'
      ? new Set(threadAccess.threadIds)
      : undefined
  // 单个参数装入整个列表，空数组在 json_each 中产生零行。
  const listBindings = Object.freeze(
    threadAccess.type === 'threads'
      ? [profileId, JSON.stringify(threadAccess.threadIds)]
      : [profileId],
  )

  function requireThread(threadId: string): string {
    const id = sqliteIdentity(threadId)
    if (noThreads || (allowedIds !== undefined && !allowedIds.has(id)))
      throw new Error('SQLite Thread 超出授权范围')
    return id
  }

  return Object.freeze({
    scope,
    threadAccess,
    whereThreads(alias?: string): ScopePredicate {
      const prefix = columnPrefix(alias)
      if (noThreads) return { sql: '0', bindings: [] }
      const profile = `${prefix}profile_id COLLATE BINARY = ?`
      return Object.freeze({
        sql:
          allowedIds === undefined
            ? `(${profile})`
            : `(${profile} AND ${prefix}thread_id COLLATE BINARY IN (SELECT value FROM json_each(?)))`,
        bindings: listBindings,
      })
    },
    whereThread(threadId: string, alias?: string): ScopePredicate {
      const id = requireThread(threadId)
      const prefix = columnPrefix(alias)
      return Object.freeze({
        sql: `(${prefix}profile_id COLLATE BINARY = ? AND ${prefix}thread_id COLLATE BINARY = ?)`,
        bindings: Object.freeze([profileId, id]),
      })
    },
    assertThreadWrite(targetProfileId: string, threadId: string): void {
      if (scope.access !== 'write' || targetProfileId !== profileId)
        throw new Error('SQLite 操作超出授权写入范围')
      requireThread(threadId)
    },
  })
}
