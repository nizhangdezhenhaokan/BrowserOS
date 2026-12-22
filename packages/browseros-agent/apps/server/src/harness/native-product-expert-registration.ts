import type {
  ActiveExpertRegistration,
  ExpertRegistration,
} from '@browseros/harness-core-api/ports/expert-registration'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import type {
  AgentDiscoveryState,
  AgentExpertCandidate,
  AgentExpertRegistrationParams,
  AgentExpertRegistrationReceipt,
  AgentExpertUnregistrationReceipt,
} from '@browseros/harness-protocol/app/agent'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { refreshAuthorization, refreshDenied } from './native-expert-refresh'
import {
  candidateAuthorization,
  type NativeExpertRegistration,
  registrationReadAuthorization,
  registrationWriteAuthorization,
} from './native-expert-registration'
import {
  type ProductExpert as Candidate,
  configDigest,
  type NativeProductExpertOptions,
  trustedSuccessor,
} from './native-product-expert-config'
import { createProductExpertConfigChange } from './native-product-expert-config-change'
import {
  expertFailure as failure,
  persistExpertMutation,
} from './native-product-expert-mutation'
import { createProductExpertUnregistration } from './native-product-expert-unregistration'

type Target = Readonly<AgentExpertRegistrationParams>
type Result = RuntimeResult<AgentExpertRegistrationReceipt>
type Access = Parameters<NativeExpertRegistration['register']>[0]
export interface RegistrationBatch {
  readonly expertId: string
  readonly discoveryId: string
  readonly commit: (assertCurrent: () => void) => Promise<void>
  readonly replacement?: {
    entry: Candidate
    published: () => void
    quarantine: () => void
  }
}

const stale = failure(
  HARNESS_ERROR_CODES.STALE_RESOURCE,
  '候选配置或发现批次已变更，请重新核对',
)
const conflict = failure(
  HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
  '注册请求与原记录不符',
)
const unknown = failure(
  HARNESS_ERROR_CODES.RESULT_INDETERMINATE,
  '注册结果未确认，请核对原请求',
)
const failed = failure(
  HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
  '未完成专家验证或注册',
)

export interface RegistrationHost {
  signal: () => AbortSignal | undefined
  batch: () => AgentDiscoveryState | undefined
  authorized: (
    access: ExpertAccess,
    expected: ExpertAccess['authorization'],
  ) => boolean
  canRead: (access: ExpertAccess) => boolean
  enabled: (id: string) => boolean
  changing: () => Promise<unknown> | undefined
  revision: (id: string) => number | undefined
  withdraw: (
    receipt: AgentExpertUnregistrationReceipt,
    signal: AbortSignal,
  ) => void
  discover: (
    signal: AbortSignal,
    registration: RegistrationBatch,
  ) => Promise<void>
  selected: (id: string) => Candidate | undefined
  select: (entry: Candidate) => void
}

function matches(row: ExpertRegistration, target: Target, entry: Candidate) {
  const { receipt } = row
  return (
    row.configDigest === configDigest(entry) &&
    receipt.expertId === target.expertId &&
    receipt.configRevision === target.configRevision &&
    receipt.requestId === target.requestId &&
    receipt.previousDiscoveryId === target.afterDiscoveryId
  )
}

export function createProductExpertRegistration(
  options: NativeProductExpertOptions,
  owner: { hostEpoch: string; principal: NativeProfileBinding },
  host: RegistrationHost,
) {
  const { hostEpoch, principal } = owner
  const readScope = {
    hostEpoch,
    principal,
    access: 'read',
    authorization: registrationReadAuthorization,
  } as const
  const writeScope = {
    hostEpoch,
    principal,
    access: 'write',
    authorization: registrationWriteAuthorization,
  } as const
  const preset = new Set(options.experts.map((entry) => entry.expertId))
  const runtime = new Map<string, string>()
  const registered = (id: string) => preset.has(id) || runtime.has(id)
  const candidates = new Map(
    options.candidates.map((entry) => [entry.expertId, entry]),
  )
  const mismatched = new Set<string>()
  // 提交一度不明且无法回读时，隔离此配置直至重启恢复，保留其他已验证的目录项。
  const uncertain = new Map<string, Readonly<AgentExpertRegistrationReceipt>>()
  let persistence: HarnessPersistence | undefined
  let active:
    | { target: Target; ready: Promise<void>; result: Promise<Result> }
    | undefined

  // 已换版的注册必须重验整条受信链，任何版本缺失或摘要漂移都不能回落到旧路由。
  function restoreConfig(entry: Candidate, row: ActiveExpertRegistration) {
    if (
      row.receipt.expertId !== entry.expertId ||
      row.receipt.configRevision !== entry.configRevision ||
      row.configDigest !== configDigest(entry)
    )
      return
    let selected = entry
    for (const choice of row.successors ?? []) {
      const next = trustedSuccessor(options, selected)
      if (
        !next ||
        next.configRevision !== choice.configRevision ||
        configDigest(next) !== choice.configDigest
      )
        return
      selected = next
    }
    return selected
  }

  async function restore(storage: HarnessPersistence) {
    if (persistence || host.signal()) throw new Error('专家注册已装配')
    if (candidates.size) {
      const rows = await storage.read(
        readScope,
        async ({ expertRegistrations }) => {
          if (!expertRegistrations) throw new Error('专家注册存储不可用')
          return Promise.all(
            options.candidates.map(async (entry) => ({
              entry,
              row: await expertRegistrations.read(entry),
            })),
          )
        },
      )
      for (const { entry, row } of rows) {
        if (!row) continue
        const selected = restoreConfig(entry, row)
        if (!selected) mismatched.add(entry.expertId)
        else {
          host.select(selected)
          runtime.set(entry.expertId, row.receipt.discoveryId)
        }
      }
    }
    persistence = storage
  }

  function candidate(target: AgentExpertCandidate) {
    const entry = candidates.get(target.expertId)
    return entry?.configRevision === target.configRevision &&
      !mismatched.has(target.expertId)
      ? entry
      : undefined
  }
  const canList = (
    access: Parameters<NativeExpertRegistration['candidates']>[0],
  ) =>
    !!persistence &&
    host.canRead(access.directory) &&
    host.authorized(access.candidates, candidateAuthorization)
  const canRead = (access: Parameters<NativeExpertRegistration['read']>[0]) =>
    canList(access) &&
    host.authorized(access.receipt, registrationReadAuthorization)
  const canRegister = (access: Access) =>
    canRead(access) &&
    host.authorized(access.write, registrationWriteAuthorization) &&
    host.authorized(access.refresh, refreshAuthorization)
  const available = (id: string) =>
    !registered(id) &&
    !removal.uncertain(id) &&
    !config.uncertain(id) &&
    !mismatched.has(id) &&
    !uncertain.has(id) &&
    host.enabled(id)
  const list: NativeExpertRegistration['candidates'] = async (access) => {
    if (!canList(access)) return refreshDenied
    await (active?.ready ?? removal.pending ?? config.preparing)
    const batch = host.batch()
    if (!batch || !canList(access)) return refreshDenied
    const items = options.candidates
      .filter((item) => available(item.expertId))
      .map(({ expertId, configRevision }) => ({ expertId, configRevision }))
    return {
      ok: true,
      value: {
        data: {
          discoveryId: batch.discoveryId,
          discovering: batch.status === 'discovering',
          items,
        },
        canDeliver: () =>
          canList(access) &&
          host.batch() === batch &&
          items.every((item) => available(item.expertId)),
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
      async ({ expertRegistrations }) => {
        if (!expertRegistrations) throw new Error('无法核对专家注册')
        return expertRegistrations.findRequest(requestId)
      },
      { signal },
    )
  }
  const read: NativeExpertRegistration['read'] = async (access, input) => {
    const target = Object.freeze({ ...input })
    const signal = host.signal()
    if (!signal || !persistence || !canRead(access)) return refreshDenied
    const entry = candidate(target)
    if (!entry) return stale
    if (active?.target.requestId === target.requestId) await active.result
    try {
      const batch = host.batch()
      const row = await find(persistence, target.requestId, signal)
      if (!canRead(access)) return refreshDenied
      if (row && !matches(row, target, entry)) return conflict
      const expected = uncertain.get(target.expertId)
      // 不确定的 COMMIT 曾产生过确定的批次号。稍后的核对也必须匹配这个后继。
      if (
        expected?.requestId === target.requestId &&
        row?.receipt.discoveryId !== expected.discoveryId
      )
        return unknown
      const data = { receipt: row?.receipt ?? null }
      return {
        ok: true,
        value: {
          data,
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
    row: ExpertRegistration,
    target: Target,
    entry: Candidate,
    signal: AbortSignal,
    assertCurrent: () => void,
  ) {
    const saved = await persistExpertMutation(storage, writeScope, signal, {
      valid: () => {
        try {
          assertCurrent()
          return true
        } catch {
          return false
        }
      },
      write: async ({ writeExpertRegistrations }) => {
        if (!writeExpertRegistrations) throw new Error('注册写入不可用')
        return writeExpertRegistrations.insert(row)
      },
      find: () => find(storage, target.requestId, signal),
      matches: (stored) => matches(stored, target, entry),
      discoveryId: row.receipt.discoveryId,
    })
    return saved === true
  }

  async function run(
    storage: HarnessPersistence,
    access: Access,
    entry: Candidate,
    target: Target,
    signal: AbortSignal,
    ready: () => void,
  ): Promise<Result> {
    let outcome: Result = failed
    try {
      const prior = await find(storage, target.requestId, signal)
      if (!canRegister(access)) return refreshDenied
      if (prior) {
        if (!matches(prior, target, entry)) return conflict
        return prior.receipt.discoveryId === host.batch()?.discoveryId &&
          runtime.get(entry.expertId) === prior.receipt.discoveryId
          ? { ok: true, value: prior.receipt }
          : stale
      }
      if (
        !available(entry.expertId) ||
        host.batch()?.discoveryId !== target.afterDiscoveryId
      )
        return stale
      const receipt = Object.freeze({
        expertId: entry.expertId,
        configRevision: entry.configRevision,
        requestId: target.requestId,
        previousDiscoveryId: target.afterDiscoveryId,
        discoveryId: crypto.randomUUID(),
      })
      const completion = host.discover(signal, {
        expertId: entry.expertId,
        discoveryId: receipt.discoveryId,
        async commit(check) {
          const assertCurrent = () => {
            check()
            if (
              !canRegister(access) ||
              host.batch()?.discoveryId !== receipt.discoveryId ||
              !available(entry.expertId)
            )
              throw new Error('注册已失效')
          }
          const row = { receipt, configDigest: configDigest(entry) }
          outcome = unknown
          let saved: boolean
          try {
            saved = await save(
              storage,
              row,
              target,
              entry,
              signal,
              assertCurrent,
            )
          } catch (error) {
            uncertain.set(entry.expertId, receipt)
            throw error
          }
          if (!saved) {
            outcome = failed
            throw new Error('专家注册未提交')
          }
          runtime.set(entry.expertId, receipt.discoveryId)
          outcome = { ok: true, value: receipt }
        },
      })
      ready()
      await completion
      return outcome
    } catch {
      return outcome
    } finally {
      ready()
    }
  }

  const register: NativeExpertRegistration['register'] = async (
    access,
    input,
  ) => {
    const target = Object.freeze({ ...input })
    const signal = host.signal()
    const batch = host.batch()
    const storage = persistence
    if (!signal || !storage || !batch || !canRegister(access))
      return refreshDenied
    const entry = candidate(target)
    if (!entry) return stale
    if (active) {
      const previous = active.target
      if (previous.requestId !== target.requestId) return stale
      return previous.expertId === target.expertId &&
        previous.configRevision === target.configRevision &&
        previous.afterDiscoveryId === target.afterDiscoveryId
        ? active.result
        : conflict
    }
    if (
      removal.pending ||
      config.pending ||
      host.changing() ||
      batch.status === 'discovering' ||
      (target.afterDiscoveryId !== batch.discoveryId &&
        target.afterDiscoveryId !== batch.previousDiscoveryId)
    )
      return stale
    // 先占用前驱再异步读取。客户端断线后仍由同一个 Host 结束原批次。
    const gate = Promise.withResolvers<void>()
    const result = Promise.resolve()
      .then(() => run(storage, access, entry, target, signal, gate.resolve))
      .finally(() => {
        active = undefined
      })
    active = { target, ready: gate.promise, result }
    return result
  }
  const config = createProductExpertConfigChange(options, owner, {
    ...host,
    storage: () => persistence,
    registrationId: (id) => runtime.get(id),
    changing: (): Promise<unknown> | undefined =>
      active?.ready ?? removal.pending ?? host.changing(),
    quarantine: (id) => runtime.delete(id),
  })
  const removal = createProductExpertUnregistration(owner, {
    ...host,
    storage: () => persistence,
    // 读目录只等批次就绪，互斥检查在完整注册结束前仍持有该 Promise。
    changing: (): Promise<unknown> | undefined =>
      active?.ready ?? config.preparing ?? host.changing(),
    candidates: () =>
      options.candidates.map((entry) => host.selected(entry.expertId) ?? entry),
    registrationId: (id) => runtime.get(id),
    digest: (target) => {
      const entry =
        candidate(target) ??
        options.successors.find(
          (item) =>
            item.expertId === target.expertId &&
            item.configRevision === target.configRevision,
        )
      return entry && configDigest(entry)
    },
    withdraw: (receipt, signal) => {
      runtime.delete(receipt.expertId)
      const root = candidates.get(receipt.expertId)
      if (root) host.select(root)
      host.withdraw(receipt, signal)
    },
  })
  return {
    restore,
    registrationId: (id: string) =>
      preset.has(id) ? 'preset' : runtime.get(id),
    registered,
    controls: {
      candidates: list,
      read,
      register,
      removal: removal.controls,
      ...(options.successors.length && { config: config.controls }),
    },
    get pending() {
      return active?.result ?? removal.pending ?? config.pending
    },
    get preparing() {
      return active?.ready ?? removal.pending ?? config.preparing
    },
  }
}
