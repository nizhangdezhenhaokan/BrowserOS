import { isDeepStrictEqual } from 'node:util'
import type {
  HarnessPersistence,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type {
  PluginMutation,
  PluginReceipt,
} from '@browseros/harness-protocol/app/plugins'
import {
  HARNESS_ERROR_CODES,
  type HarnessErrorCode,
} from '@browseros/harness-protocol/rpc/errors'

type Outcome = RuntimeResult<PluginReceipt>
export function pluginFailure(
  code: Exclude<HarnessErrorCode, 'CURSOR_EXPIRED'>,
  message: string,
) {
  return {
    ok: false,
    error: { message, data: { code, retryable: false } },
  } as const
}
export const stalePlugin = () =>
  pluginFailure(
    HARNESS_ERROR_CODES.STALE_RESOURCE,
    '原插件、权限或配置已变化，请重新核对',
  )
const conflict = () =>
  pluginFailure(
    HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
    '此请求已用于另一项操作',
  )
const uncertain = () =>
  pluginFailure(
    HARNESS_ERROR_CODES.RESULT_INDETERMINATE,
    '未确认插件设置，请核对原请求',
  )

/** 每个 Profile/主体只允许一个配置提交。最新设置与原请求回执共用事实，未知结果不重放。 */
export function createPluginSettings(options: {
  configRevision: string
  scope: Pick<PersistenceScope, 'hostEpoch' | 'principal'>
  valid: () => boolean
  accepts: (command: PluginMutation) => boolean
  apply: (receipts: readonly PluginReceipt[]) => Promise<void>
  committing: (current: PluginMutation | undefined) => void
  failClosed: () => void
}) {
  const { configRevision, scope, valid, accepts, apply } = options
  const read = {
    ...scope,
    access: 'read',
    authorization: pluginStorageScope('read'),
  } as const
  const write = {
    ...scope,
    access: 'write',
    authorization: pluginStorageScope('write'),
  } as const
  let db: HarnessPersistence | undefined
  let revision = 0
  let pending: { command: PluginMutation; result: Promise<Outcome> } | undefined
  async function restore(storage: HarnessPersistence) {
    const rows = await storage.read(read, async ({ pluginSettings }) => {
      if (!pluginSettings) throw new Error('缺少插件设置存储')
      return pluginSettings.latest(configRevision)
    })
    if (!valid()) return
    revision = rows.at(-1)?.revision ?? 0
    await apply(rows)
    db = storage
  }
  async function find(storage: HarnessPersistence, command: PluginMutation) {
    return storage.read(read, async ({ pluginSettings }) => {
      if (!pluginSettings) throw new Error('缺少插件设置存储')
      return pluginSettings.receipt(command.clientRequestId)
    })
  }
  async function commit(
    storage: HarnessPersistence,
    command: PluginMutation,
    signal: AbortSignal | undefined,
  ): Promise<Outcome> {
    const existing = await find(storage, command)
    if (existing)
      return isDeepStrictEqual(existing.request, command)
        ? { ok: true, value: existing }
        : conflict()
    const current = () =>
      valid() &&
      !signal?.aborted &&
      command.configRevision === configRevision &&
      command.expectedRevision === revision &&
      accepts(command)
    if (!current()) return stalePlugin()
    const result = await storage
      .write<PluginReceipt | null>(
        write,
        async ({ writePluginSettings }) => {
          const row = current() && (await writePluginSettings?.apply(command))
          if (!row) return { action: 'rollback', value: null }
          return {
            action: 'commit',
            value: row,
            checkCommit: () => {
              if (!current()) return { value: null }
              options.committing(command)
              return undefined
            },
          }
        },
        signal ? { signal } : {},
      )
      .catch(() => undefined)
    if (result?.status === 'failed')
      return pluginFailure(
        HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
        '插件设置未写入',
      )
    if (result?.status === 'rolled-back') return stalePlugin()
    // 提交后归 Host 收尾，即使提交方已离线，也不能遗留可用的旧工具。
    const receipt =
      result?.status === 'committed'
        ? result.value
        : await find(storage, command)
    if (
      !receipt ||
      !isDeepStrictEqual(receipt.request, command) ||
      receipt.revision !== revision + 1
    ) {
      options.failClosed()
      return uncertain()
    }
    revision = receipt.revision
    if (valid()) await apply([receipt])
    return { ok: true, value: receipt }
  }
  return {
    revision: () => revision,
    restore,
    async receipt(
      command: PluginMutation,
    ): Promise<RuntimeResult<{ receipt: PluginReceipt | null }>> {
      if (!db || !valid()) return stalePlugin()
      const receipt = await find(db, command)
      if (receipt && !isDeepStrictEqual(receipt.request, command))
        return conflict()
      return { ok: true, value: { receipt } }
    },
    async change(
      command: PluginMutation,
      signal?: AbortSignal,
    ): Promise<Outcome> {
      if (!db || !valid() || signal?.aborted) return stalePlugin()
      if (pending) {
        if (pending.command.clientRequestId !== command.clientRequestId)
          return stalePlugin()
        return isDeepStrictEqual(pending.command, command)
          ? pending.result
          : conflict()
      }
      const result = commit(db, command, signal).catch(() => {
        options.failClosed()
        return uncertain()
      })
      pending = { command, result }
      try {
        return await result
      } finally {
        if (pending?.result === result) {
          pending = undefined
          options.committing(undefined)
        }
      }
    },
    async drain() {
      await pending?.result
    },
  }
}
export function pluginStorageScope(access: 'read' | 'write') {
  return {
    scopeId: `native-plugin-settings-${access}`,
    policyRevision: '1',
  } as const
}
