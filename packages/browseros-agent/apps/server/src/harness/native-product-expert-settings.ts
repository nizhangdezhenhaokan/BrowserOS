import type { ExpertSettingKey } from '@browseros/harness-core-api/ports/expert-settings'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import type {
  AgentDiscoveryState,
  AgentExpertEnabledParams,
  AgentExpertEnabledReceipt,
  AgentExpertSetting,
} from '@browseros/harness-protocol/app/agent'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { refreshAuthorization, refreshDenied } from './native-expert-refresh'
import {
  type NativeExpertSettings,
  type SettingsAccess,
  settingsReadAuthorization,
  settingsWriteAuthorization,
} from './native-expert-settings'
import type { NativeProductExpertOptions } from './native-product-expert-config'

type Row = Readonly<AgentExpertSetting>
type Result = RuntimeResult<AgentExpertEnabledReceipt>
type Target = Readonly<AgentExpertEnabledParams>

const stale = {
  ok: false,
  error: {
    message: '专家配置或发现批次已变更，请重新核对',
    data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE, retryable: false },
  },
} as const
const unknown = {
  ok: false,
  error: {
    message: '专家设置提交结果未确认',
    data: { code: HARNESS_ERROR_CODES.RESULT_INDETERMINATE, retryable: false },
  },
} as const
const writeFailed = {
  ok: false,
  error: {
    message: '专家设置未写入',
    data: { code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE, retryable: false },
  },
} as const

function sameConfig(left: ExpertSettingKey, right: ExpertSettingKey) {
  return (
    left.expertId === right.expertId &&
    left.configRevision === right.configRevision
  )
}

function sameRequest(left: Target, right: Target) {
  return (
    sameConfig(left, right) &&
    left.afterDiscoveryId === right.afterDiscoveryId &&
    left.expectedRevision === right.expectedRevision &&
    left.enabled === right.enabled
  )
}

/** 只从可信配置取得键。每个 Host 在唯一 SQLite owner 就绪后恢复一次。 */
export function createProductExpertSettings(
  definitions: NativeProductExpertOptions['experts'],
  owner: { hostEpoch: string; principal: NativeProfileBinding },
  host: {
    signal: () => AbortSignal | undefined
    registered: (expertId: string) => boolean
    registering: () => boolean
    batch: () => AgentDiscoveryState | undefined
    canRead: (access: ExpertAccess) => boolean
    authorized: (
      access: ExpertAccess,
      expected: ExpertAccess['authorization'],
    ) => boolean
    apply: (row: Row, signal: AbortSignal) => string
    stop: () => void
  },
) {
  const { hostEpoch, principal } = owner
  const items = new Map<string, Row>(
    definitions.map(({ expertId, configRevision }) => [
      expertId,
      Object.freeze({ expertId, configRevision, revision: 0, enabled: true }),
    ]),
  )
  const readScope = {
    hostEpoch,
    principal,
    access: 'read',
    authorization: settingsReadAuthorization,
  } as const
  const writeScope = {
    hostEpoch,
    principal,
    access: 'write',
    authorization: settingsWriteAuthorization,
  } as const
  let persistence: HarnessPersistence | undefined
  let active: { target: Target; result: Promise<Result> } | undefined
  let last: { target: Target; receipt: AgentExpertEnabledReceipt } | undefined
  let blocked = false

  async function restore(storage: HarnessPersistence) {
    if (persistence || host.signal()) throw new Error('专家设置已装配')
    const rows = await storage.read(readScope, async ({ expertSettings }) => {
      if (!expertSettings) throw new Error('专家设置存储不可用')
      return Promise.all(
        [...items.values()].map(async ({ expertId, configRevision }) => {
          const key = { expertId, configRevision }
          const row = await expertSettings.read(key)
          if (!sameConfig(row, key)) throw new Error('专家设置与启动配置不符')
          return row
        }),
      )
    })
    for (const row of rows) items.set(row.expertId, Object.freeze(row))
    persistence = storage
  }

  const readable = (access: SettingsAccess) =>
    !!persistence &&
    !blocked &&
    host.canRead(access.directory) &&
    host.authorized(access.settings, settingsReadAuthorization)

  // 事务内只执行版本比较和改行。提交确认丢失时只回读，不重跑写回调。
  async function save(
    storage: HarnessPersistence,
    previous: Row,
    target: Target,
    signal: AbortSignal,
    valid: () => boolean,
  ): Promise<RuntimeResult<Row>> {
    const result = await storage
      .write<Row | null>(
        writeScope,
        async ({ writeExpertSettings }) => {
          if (!writeExpertSettings || !valid())
            return { action: 'rollback', value: null }
          const next = await writeExpertSettings.set(previous, target.enabled)
          return next
            ? {
                action: 'commit',
                value: next,
                checkCommit: () => (valid() ? undefined : { value: null }),
              }
            : { action: 'rollback', value: null }
        },
        { signal },
      )
      .catch(() => undefined)
    if (result?.status === 'rolled-back') return stale
    if (result?.status === 'failed') return writeFailed
    const row =
      result?.status === 'committed'
        ? result.value
        : await storage.read(
            readScope,
            async ({ expertSettings }) => {
              if (!expertSettings) throw new Error('专家设置不可查询')
              return expertSettings.read({
                expertId: previous.expertId,
                configRevision: previous.configRevision,
              })
            },
            { signal },
          )
    if (!row || !sameConfig(row, previous))
      throw new Error('专家设置与原配置不符')
    if (
      result?.status !== 'committed' &&
      row.revision === previous.revision &&
      row.enabled === previous.enabled
    )
      return stale
    if (
      row.revision !== previous.revision + 1 ||
      row.enabled !== target.enabled
    )
      throw new Error('专家设置版本未确认')
    return { ok: true, value: row }
  }

  async function commit(
    storage: HarnessPersistence,
    previous: Row,
    target: Target,
    signal: AbortSignal,
    valid: () => boolean,
  ): Promise<Result> {
    try {
      const saved = await save(storage, previous, target, signal, valid)
      if (!saved.ok) return saved
      if (signal.aborted) return unknown
      const next = saved.value
      items.set(next.expertId, Object.freeze(next))
      const receipt = Object.freeze({
        ...next,
        previousDiscoveryId: target.afterDiscoveryId,
        discoveryId: host.apply(next, signal),
      })
      last = { target, receipt }
      return { ok: true, value: receipt }
    } catch {
      // 无法确认已提交值时，不允许继续使用可能已经禁用的旧目录。
      blocked = true
      host.stop()
      return unknown
    }
  }

  const read: NativeExpertSettings['read'] = async (access) => {
    if (!readable(access)) return refreshDenied
    if (active) await active.result
    const current = host.batch()
    const visible = [...items.values()].filter((row) =>
      host.registered(row.expertId),
    )
    if (!current || !visible.length || !readable(access)) return refreshDenied
    const data = { discoveryId: current.discoveryId, items: visible }
    return {
      ok: true,
      value: {
        data,
        canDeliver: () =>
          readable(access) && !active && host.batch() === current,
      },
    }
  }

  const set: NativeExpertSettings['set'] = async (access, input) => {
    const target = Object.freeze({ ...input })
    const signal = host.signal()
    const batch = host.batch()
    const authorized = () =>
      readable(access) &&
      host.authorized(access.write, settingsWriteAuthorization) &&
      (!target.enabled ||
        (!!access.refresh &&
          host.authorized(access.refresh, refreshAuthorization)))
    if (!signal || !batch || !persistence || !authorized()) return refreshDenied
    if (host.registering() || !host.registered(target.expertId)) return stale
    if (active)
      return sameRequest(active.target, target) ? active.result : stale
    if (
      last?.receipt.discoveryId === batch.discoveryId &&
      sameRequest(last.target, target)
    )
      return { ok: true, value: last.receipt }
    const previous = items.get(target.expertId)
    if (
      !previous ||
      previous.configRevision !== target.configRevision ||
      previous.revision !== target.expectedRevision ||
      previous.enabled === target.enabled ||
      target.afterDiscoveryId !== batch.discoveryId ||
      (target.enabled && batch.status === 'discovering')
    )
      return stale
    // 同一前驱只让一项变更占用。已接纳的事务归 Host，不跟随发起面板断开。
    const storage = persistence
    const valid = () =>
      authorized() && host.batch()?.discoveryId === target.afterDiscoveryId
    const result = Promise.resolve()
      .then(() => commit(storage, previous, target, signal, valid))
      .finally(() => {
        active = undefined
      })
    active = { target, result }
    return result
  }

  return {
    restore,
    read,
    set,
    revision: (expertId: string) => items.get(expertId)?.revision,
    // 正常换版不改变启停版本。启动恢复先选出持久后继，再读取该版本的启停行。
    selectConfig(expertId: string, configRevision: string) {
      const previous = items.get(expertId)
      if (!previous || previous.configRevision === configRevision) return
      items.set(expertId, Object.freeze({ ...previous, configRevision }))
      last = undefined
    },
    // 持久行与注册在同一事务中解除，下一次显式注册重新从默认版本开始。
    resetRegistration(expertId: string, configRevision: string) {
      items.set(
        expertId,
        Object.freeze({ expertId, configRevision, revision: 0, enabled: true }),
      )
    },
    enabled: (expertId: string) =>
      !blocked && items.get(expertId)?.enabled === true,
    get pending() {
      return active?.result
    },
    get blocked() {
      return blocked
    },
  }
}
