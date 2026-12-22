import type { ExpertUnregistration } from '@browseros/harness-core-api/ports/expert-registration'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import type {
  AgentDiscoveryState,
  AgentExpertCandidate,
  AgentExpertUnregistrationParams,
  AgentExpertUnregistrationReceipt,
} from '@browseros/harness-protocol/app/agent'
import {
  matchesExpertRegistrationReceipt,
  sameExpertRegistrationRequest,
} from '@browseros/harness-protocol/app/agent'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { refreshDenied } from './native-expert-refresh'
import { settingsReadAuthorization } from './native-expert-settings'
import {
  type NativeExpertUnregistration,
  registrationListAuthorization,
  unregistrationReadAuthorization,
  unregistrationWriteAuthorization,
} from './native-expert-unregistration'
import {
  expertFailure as failure,
  persistExpertMutation,
} from './native-product-expert-mutation'

type Target = Readonly<AgentExpertUnregistrationParams>
type Receipt = Readonly<AgentExpertUnregistrationReceipt>
type Result = RuntimeResult<AgentExpertUnregistrationReceipt>
type Access = Parameters<NativeExpertUnregistration['unregister']>[0]

const stale = failure(
  HARNESS_ERROR_CODES.STALE_RESOURCE,
  '原注册、启停版本或发现批次已改变',
)
const conflict = failure(
  HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
  '移除请求与原记录不符',
)
const unknown = failure(
  HARNESS_ERROR_CODES.RESULT_INDETERMINATE,
  '移除结果未确认，请核对原请求',
)
const failed = failure(HARNESS_ERROR_CODES.HOST_UNAVAILABLE, '移除注册未提交')

function matches(
  row: ExpertUnregistration,
  target: Target,
  configDigest: string,
) {
  return (
    row.configDigest === configDigest &&
    matchesExpertRegistrationReceipt(target, row.receipt)
  )
}

export function createProductExpertUnregistration(
  {
    hostEpoch,
    principal,
  }: { hostEpoch: string; principal: NativeProfileBinding },
  host: {
    storage: () => HarnessPersistence | undefined
    signal: () => AbortSignal | undefined
    batch: () => AgentDiscoveryState | undefined
    authorized: (
      access: ExpertAccess,
      expected: ExpertAccess['authorization'],
    ) => boolean
    canRead: (access: ExpertAccess) => boolean
    changing: () => Promise<unknown> | undefined
    candidates: () => readonly AgentExpertCandidate[]
    registrationId: (id: string) => string | undefined
    revision: (id: string) => number | undefined
    digest: (target: AgentExpertCandidate) => string | undefined
    withdraw: (receipt: Receipt, signal: AbortSignal) => void
  },
) {
  const readScope = {
    hostEpoch,
    principal,
    access: 'read',
    authorization: unregistrationReadAuthorization,
  } as const
  const writeScope = {
    hostEpoch,
    principal,
    access: 'write',
    authorization: unregistrationWriteAuthorization,
  } as const
  const uncertain = new Map<string, Receipt>()
  let active: { target: Target; result: Promise<Result> } | undefined
  const canList = (access: Parameters<NativeExpertUnregistration['list']>[0]) =>
    !!host.storage() &&
    host.canRead(access.directory) &&
    host.authorized(access.settings, settingsReadAuthorization) &&
    host.authorized(access.registrations, registrationListAuthorization)
  const canRead = (access: Parameters<NativeExpertUnregistration['read']>[0]) =>
    canList(access) &&
    host.authorized(access.receipt, unregistrationReadAuthorization)
  const canRemove = (access: Access) =>
    canRead(access) &&
    host.authorized(access.write, unregistrationWriteAuthorization)
  const list: NativeExpertUnregistration['list'] = async (access) => {
    if (!canList(access)) return refreshDenied
    await (active?.result ?? host.changing())
    const batch = host.batch()
    if (!batch || !canList(access)) return refreshDenied
    const items = host.candidates().flatMap(({ expertId, configRevision }) => {
      const registrationId = host.registrationId(expertId)
      return registrationId
        ? [{ expertId, configRevision, registrationId }]
        : []
    })
    return {
      ok: true,
      value: {
        data: { discoveryId: batch.discoveryId, items },
        canDeliver: () => canList(access) && !active && host.batch() === batch,
      },
    }
  }
  function find(
    storage: HarnessPersistence,
    requestId: string,
    signal: AbortSignal,
  ) {
    return storage.read(
      readScope,
      async ({ expertUnregistrations }) => {
        if (!expertUnregistrations) throw new Error('移除回执不可查询')
        return expertUnregistrations.findRequest(requestId)
      },
      { signal },
    )
  }
  const read: NativeExpertUnregistration['read'] = async (access, input) => {
    const target = Object.freeze({ ...input })
    const signal = host.signal(),
      storage = host.storage()
    if (!signal || !storage || !canRead(access)) return refreshDenied
    const digest = host.digest(target)
    if (!digest) return stale
    if (active?.target.requestId === target.requestId) await active.result
    try {
      const batch = host.batch()
      const row = await find(storage, target.requestId, signal)
      if (!canRead(access)) return refreshDenied
      if (row && !matches(row, target, digest)) return conflict
      const expected = uncertain.get(target.expertId)
      if (
        expected?.requestId === target.requestId &&
        row?.receipt.discoveryId !== expected.discoveryId
      )
        return unknown
      return {
        ok: true,
        value: {
          data: { receipt: row?.receipt ?? null },
          canDeliver: () =>
            canRead(access) &&
            (!!row ||
              (host.batch() === batch &&
                active?.target.requestId !== target.requestId)),
        },
      }
    } catch {
      return unknown
    }
  }

  async function save(
    storage: HarnessPersistence,
    entry: ExpertUnregistration,
    target: Target,
    signal: AbortSignal,
    valid: () => boolean,
  ) {
    return persistExpertMutation(storage, writeScope, signal, {
      valid,
      write: async ({ writeExpertUnregistrations }) => {
        if (!writeExpertUnregistrations) throw new Error('移除存储不可用')
        return writeExpertUnregistrations.remove(entry)
      },
      find: () => find(storage, target.requestId, signal),
      matches: (row) => matches(row, target, entry.configDigest),
      discoveryId: entry.receipt.discoveryId,
    })
  }

  async function run(
    storage: HarnessPersistence,
    access: Access,
    target: Target,
    digest: string,
    signal: AbortSignal,
  ): Promise<Result> {
    const valid = () =>
      canRemove(access) &&
      host.batch()?.discoveryId === target.afterDiscoveryId &&
      host.registrationId(target.expertId) === target.registrationId &&
      host
        .candidates()
        .some(
          (item) =>
            item.expertId === target.expertId &&
            item.configRevision === target.configRevision,
        ) &&
      host.revision(target.expertId) === target.expectedRevision
    const prior = await find(storage, target.requestId, signal)
    if (!canRemove(access)) return refreshDenied
    if (prior) {
      if (!matches(prior, target, digest)) return conflict
      return prior.receipt.discoveryId === host.batch()?.discoveryId &&
        !host.registrationId(target.expertId)
        ? { ok: true, value: prior.receipt }
        : stale
    }
    if (!valid()) return stale
    const { afterDiscoveryId, ...original } = target
    const receipt = Object.freeze({
      ...original,
      previousDiscoveryId: afterDiscoveryId,
      discoveryId: crypto.randomUUID(),
    })
    let committed: boolean | 'failed'
    try {
      committed = await save(
        storage,
        { configDigest: digest, receipt },
        target,
        signal,
        valid,
      )
    } catch {
      // 无法确认 COMMIT 时隔离这一代，重启从有效表恢复；其他专家保持可用。
      uncertain.set(target.expertId, receipt)
      if (!signal.aborted) host.withdraw(receipt, signal)
      return unknown
    }
    if (committed === 'failed') return failed
    if (!committed) return stale
    if (signal.aborted) return unknown
    host.withdraw(receipt, signal)
    return { ok: true, value: receipt }
  }

  const unregister: NativeExpertUnregistration['unregister'] = async (
    access,
    input,
  ) => {
    const target = Object.freeze({ ...input })
    const storage = host.storage(),
      signal = host.signal(),
      batch = host.batch()
    if (!storage || !signal || !batch || !canRemove(access))
      return refreshDenied
    const digest = host.digest(target)
    if (!digest) return stale
    if (active) {
      const previous = active.target
      if (previous.requestId !== target.requestId) return stale
      return sameExpertRegistrationRequest(previous, target)
        ? active.result
        : conflict
    }
    if (
      host.changing() ||
      (batch.discoveryId !== target.afterDiscoveryId &&
        batch.previousDiscoveryId !== target.afterDiscoveryId)
    )
      return stale
    // 在首次异步查询前占用前驱。接受后的事务跟随 Host 生命周期。
    const result = Promise.resolve()
      .then(() => run(storage, access, target, digest, signal))
      .catch(() => unknown)
      .finally(() => {
        active = undefined
      })
    active = { target, result }
    return result
  }
  return {
    controls: { list, read, unregister },
    uncertain: (expertId: string) => uncertain.has(expertId),
    get pending() {
      return active?.result
    },
  }
}
