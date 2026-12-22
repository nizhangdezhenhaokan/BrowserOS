import type { ExpertConfigChange } from '@browseros/harness-core-api/ports/expert-config-change'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type AgentExpertConfigChangeParams,
  type AgentExpertConfigChangeReceipt,
  matchesExpertRegistrationReceipt,
  sameExpertRegistrationRequest,
} from '@browseros/harness-protocol/app/agent'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import {
  configCandidatesAuthorization,
  configChangeReadAuthorization,
  configChangeWriteAuthorization,
  type NativeExpertConfigChange,
} from './native-expert-config-change'
import { refreshAuthorization, refreshDenied } from './native-expert-refresh'
import { settingsReadAuthorization } from './native-expert-settings'
import { registrationListAuthorization } from './native-expert-unregistration'
import {
  configDigest,
  type NativeProductExpertOptions,
  trustedSuccessor,
} from './native-product-expert-config'
import {
  expertFailure as failure,
  persistExpertMutation,
} from './native-product-expert-mutation'
import type { RegistrationHost } from './native-product-expert-registration'

type Target = Readonly<AgentExpertConfigChangeParams>
type Receipt = Readonly<AgentExpertConfigChangeReceipt>
type Result = RuntimeResult<AgentExpertConfigChangeReceipt>
type Access = Parameters<NativeExpertConfigChange['change']>[0]

const stale = failure(
  HARNESS_ERROR_CODES.STALE_RESOURCE,
  '原注册、可信后继或启停版本已改变，请重新核对',
)
const conflict = failure(
  HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
  '换版请求与原记录不符',
)
const unknown = failure(
  HARNESS_ERROR_CODES.RESULT_INDETERMINATE,
  '换版结果未确认，请核对原请求',
)
const failed = failure(
  HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
  '未完成专家验证或配置换版',
)

export function createProductExpertConfigChange(
  options: NativeProductExpertOptions,
  {
    hostEpoch,
    principal,
  }: { hostEpoch: string; principal: NativeProfileBinding },
  host: RegistrationHost & {
    storage: () => HarnessPersistence | undefined
    registrationId: (id: string) => string | undefined
    quarantine: (id: string) => void
  },
) {
  const readScope = {
    hostEpoch,
    principal,
    access: 'read',
    authorization: configChangeReadAuthorization,
  } as const
  const writeScope = {
    hostEpoch,
    principal,
    access: 'write',
    authorization: configChangeWriteAuthorization,
  } as const
  const uncertain = new Map<string, Receipt>()
  let active:
    | { target: Target; ready: Promise<void>; result: Promise<Result> }
    | undefined
  const canList = (
    access: Parameters<NativeExpertConfigChange['candidates']>[0],
  ) =>
    !!host.storage() &&
    host.canRead(access.directory) &&
    host.authorized(access.settings, settingsReadAuthorization) &&
    host.authorized(access.registrations, registrationListAuthorization) &&
    host.authorized(access.candidates, configCandidatesAuthorization)
  const canRead = (access: Parameters<NativeExpertConfigChange['read']>[0]) =>
    canList(access) &&
    host.authorized(access.receipt, configChangeReadAuthorization)
  const canChange = (access: Access) =>
    canRead(access) &&
    host.authorized(access.write, configChangeWriteAuthorization) &&
    host.authorized(access.refresh, refreshAuthorization)

  const candidates: NativeExpertConfigChange['candidates'] = async (access) => {
    if (!canList(access)) return refreshDenied
    await (active?.ready ?? host.changing())
    const batch = host.batch()
    if (!batch || !canList(access)) return refreshDenied
    const items = options.successors.flatMap(
      ({
        expertId,
        fromConfigRevision: configRevision,
        configRevision: targetConfigRevision,
      }) => {
        const registrationId = host.registrationId(expertId)
        return registrationId &&
          host.selected(expertId)?.configRevision === configRevision
          ? [{ expertId, configRevision, targetConfigRevision, registrationId }]
          : []
      },
    )
    return {
      ok: true,
      value: {
        data: { discoveryId: batch.discoveryId, items },
        canDeliver: () => canList(access) && host.batch() === batch,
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
      async ({ expertConfigChanges }) => {
        if (!expertConfigChanges) throw new Error('换版回执不可查询')
        return expertConfigChanges.findRequest(requestId)
      },
      { signal },
    )
  }

  // 历史凭证与现在选中的版本无关，但两个版本的受信摘要均须与原记录一致。
  function matches(row: ExpertConfigChange, target: Target) {
    const from = [...options.candidates, ...options.successors].find(
      (entry) =>
        entry.expertId === target.expertId &&
        entry.configRevision === target.configRevision,
    )
    const to = trustedSuccessor(options, target)
    return (
      !!from &&
      to?.configRevision === target.targetConfigRevision &&
      matchesExpertRegistrationReceipt(target, row.receipt) &&
      row.configDigest === configDigest(from) &&
      row.targetDigest === configDigest(to)
    )
  }
  const read: NativeExpertConfigChange['read'] = async (access, input) => {
    const target = Object.freeze({ ...input })
    const storage = host.storage(),
      signal = host.signal()
    if (!signal || !storage || !canRead(access)) return refreshDenied
    if (active?.target.requestId === target.requestId) await active.result
    try {
      const batch = host.batch()
      const row = await find(storage, target.requestId, signal)
      if (!canRead(access)) return refreshDenied
      // 已进入提交但不能发布时，原键下的批次和双端摘要均匹配才算可核对。
      const expected = uncertain.get(target.expertId)
      const verified = row && matches(row, target)
      if (
        expected &&
        matchesExpertRegistrationReceipt(target, expected) &&
        (!verified || row.receipt.discoveryId !== expected.discoveryId)
      )
        return unknown
      if (row && !verified) return conflict
      if (
        trustedSuccessor(options, target)?.configRevision !==
        target.targetConfigRevision
      )
        return stale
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

  function current(target: Target) {
    return (
      host.registrationId(target.expertId) === target.registrationId &&
      host.selected(target.expertId)?.configRevision ===
        target.configRevision &&
      host.revision(target.expertId) === target.expectedRevision &&
      host.enabled(target.expertId)
    )
  }

  async function run(
    storage: HarnessPersistence,
    access: Access,
    target: Target,
    signal: AbortSignal,
    ready: () => void,
  ): Promise<Result> {
    const prior = await find(storage, target.requestId, signal)
    if (!canChange(access)) return refreshDenied
    if (prior) {
      if (!matches(prior, target)) return conflict
      return prior.receipt.discoveryId === host.batch()?.discoveryId &&
        host.registrationId(target.expertId) === target.registrationId &&
        host.selected(target.expertId)?.configRevision ===
          target.targetConfigRevision
        ? { ok: true, value: prior.receipt }
        : stale
    }
    const { afterDiscoveryId, ...original } = target
    const from = host.selected(target.expertId)
    const to = trustedSuccessor(options, target)
    if (
      !from ||
      !to ||
      to.configRevision !== target.targetConfigRevision ||
      !current(target) ||
      host.batch()?.discoveryId !== afterDiscoveryId
    )
      return stale
    const receipt = Object.freeze({
      ...original,
      previousDiscoveryId: afterDiscoveryId,
      discoveryId: crypto.randomUUID(),
    })
    const row = {
      receipt,
      configDigest: configDigest(from),
      targetDigest: configDigest(to),
    }
    let outcome: Result = failed
    const completion = host.discover(signal, {
      expertId: target.expertId,
      discoveryId: receipt.discoveryId,
      replacement: {
        entry: to,
        published() {
          host.select(to)
          outcome = { ok: true, value: receipt }
        },
        quarantine() {
          if (outcome !== unknown) return
          uncertain.set(target.expertId, receipt)
          host.quarantine(target.expertId)
        },
      },
      async commit(check) {
        const valid = () => {
          try {
            check()
          } catch {
            return false
          }
          return (
            canChange(access) &&
            host.batch()?.discoveryId === receipt.discoveryId &&
            current(target)
          )
        }
        // 网络已完成。直到持久回执和目录发布都确定前，不将目标版本视为已生效。
        outcome = unknown
        const saved = await persistExpertMutation(storage, writeScope, signal, {
          valid,
          discoveryId: receipt.discoveryId,
          write: async ({ writeExpertConfigChanges }) => {
            if (!writeExpertConfigChanges) throw new Error('换版存储不可用')
            return writeExpertConfigChanges.change(row)
          },
          find: () => find(storage, target.requestId, signal),
          matches: (stored) => matches(stored, target),
        })
        if (saved !== true) {
          outcome = saved === 'failed' ? failed : stale
          throw new Error('配置换版未提交')
        }
        if (!valid()) throw new Error('配置换版提交后发布授权已失效')
      },
    })
    ready()
    await completion
    return outcome
  }
  const change: NativeExpertConfigChange['change'] = async (access, input) => {
    const target = Object.freeze({ ...input })
    const storage = host.storage(),
      signal = host.signal(),
      batch = host.batch()
    if (!signal || !storage || !batch || !canChange(access))
      return refreshDenied
    if (active) {
      if (active.target.requestId !== target.requestId) return stale
      return sameExpertRegistrationRequest(active.target, target)
        ? active.result
        : conflict
    }
    if (
      host.changing() ||
      batch.status === 'discovering' ||
      (batch.discoveryId !== target.afterDiscoveryId &&
        batch.previousDiscoveryId !== target.afterDiscoveryId)
    )
      return stale
    // 先占用批次再读历史。重复请求只共享本次结果，断线不会停止 Host。
    const gate = Promise.withResolvers<void>()
    const result = Promise.resolve()
      .then(() => run(storage, access, target, signal, gate.resolve))
      .catch(() => unknown)
      .finally(() => {
        gate.resolve()
        active = undefined
      })
    active = { target, result, ready: gate.promise }
    return result
  }
  return {
    controls: { candidates, change, read },
    uncertain: (id: string) => uncertain.has(id),
    get pending() {
      return active?.result
    },
    get preparing() {
      return active?.ready
    },
  }
}
