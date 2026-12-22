import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { bindExpertCatalog } from '@browseros/harness-boot/factories/expert-catalog'
import type { PresentationDirectory } from '@browseros/harness-boot/factories/plugin-directory'
import {
  createExpertDiscoveryCredential,
  createExpertTaskCredential,
} from '@browseros/harness-boot/factories/resolve-expert-credential'
import type { ScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import {
  EXPERT_TASK_CANCEL_SCOPE,
  EXPERT_TASK_PURPOSE,
} from '@browseros/harness-core-api/ports/expert-task'
import { EXPERT_DISCOVERY_PURPOSE } from '@browseros/harness-credentials/api'
import { createCredentialResolver } from '@browseros/harness-credentials/service'
import type { ExpertTaskClientOptions } from '@browseros/harness-experts/a2a-client/task'
import {
  createExpertCatalog,
  type ExpertAccess,
} from '@browseros/harness-experts/registry/catalog'
import type {
  AgentDiscoveryChanged,
  AgentDiscoveryState,
  AgentExpertSetting,
  AgentListChanged,
} from '@browseros/harness-protocol/app/agent'
import {
  type NativeProfileBinding,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { ObserveNativeExperts } from './native-agent-list'
import {
  type NativeExpertRefresh,
  refreshAuthorization,
  refreshDenied,
} from './native-expert-refresh'
import type { NativeExpertDiscovery } from './native-host'
import type { NativeProductExpertOptions } from './native-product-expert-config'
import {
  createProductExpertRegistration,
  type RegistrationBatch,
} from './native-product-expert-registration'
import { createProductExpertSettings } from './native-product-expert-settings'

// 原 Turn 使用 native-profile-read，不能经 bindAdmission 捕获目录中的专家。
export const directoryAuthorization = Object.freeze({
  scopeId: 'native-expert-directory',
  policyRevision: 'native-product-v1',
})

export const expertCancelAuthorization = Object.freeze({
  scopeId: EXPERT_TASK_CANCEL_SCOPE,
  policyRevision: 'native-product-v1',
})

export const expertReadAuthorization = Object.freeze({
  scopeId: 'native-expert-task-read',
  policyRevision: 'native-product-v1',
})

export const expertSendAuthorization = Object.freeze({
  scopeId: 'native-expert-send',
  policyRevision: 'native-product-v1',
})

/** 仅在签名能力协商后启动。所有批次共用本代配置和 Boot 的关闭屏障。 */
export function createNativeProductExperts(
  options: NativeProductExpertOptions,
  owner: {
    hostEpoch: string
    principal: NativeProfileBinding
    registry: ToolRegistry
    scopes: ScopeRegistry
  },
): NativeExpertDiscovery & {
  presentation: PresentationDirectory
  taskClient?: ExpertTaskClientOptions
  canCancelTask: (
    access: ExpertAccess,
    selection: Parameters<
      ReturnType<typeof createExpertCatalog>['resolveTask']
    >[1],
  ) => boolean
  canReadTask: (
    access: ExpertAccess,
    selection: Parameters<
      ReturnType<typeof createExpertCatalog>['resolveTask']
    >[1],
  ) => boolean
  canSend: (
    access: ExpertAccess,
    selection: Parameters<
      ReturnType<typeof createExpertCatalog>['resolveTask']
    >[1],
  ) => boolean
} {
  const { hostEpoch, principal, registry, scopes } = owner
  if (!sameNativeProfileBinding(principal, options.profileBinding))
    throw new Error('专家配置与启动主体不匹配')
  const publisher = {
    principal,
    authorization: {
      scopeId: 'native-expert-discovery',
      policyRevision: 'native-product-v1',
    },
  }
  const all = [...options.experts, ...options.candidates]
  const definitions = new Map(all.map((entry) => [entry.expertId, entry]))
  let adding: RegistrationBatch | undefined
  const credentials = createCredentialResolver(
    hostEpoch,
    options.credentialSource,
  )
  let lifetime: AbortSignal | undefined
  let batch: AgentDiscoveryState | undefined
  let retiring: Promise<void> | undefined
  let latest: Promise<void> | undefined
  let refreshId: string | undefined
  const listeners = new Set<(hint: AgentDiscoveryChanged) => void>()
  const authorized = (
    access: ExpertAccess,
    expected: ExpertAccess['authorization'],
  ) =>
    lifetime?.aborted === false &&
    sameNativeProfileBinding(principal, access.principal) &&
    access.authorization.scopeId === expected.scopeId &&
    access.authorization.policyRevision === expected.policyRevision
  const canPublish = (access: ExpertAccess) =>
    authorized(access, publisher.authorization)
  const registration = createProductExpertRegistration(options, owner, {
    signal: () => lifetime,
    batch: () => batch,
    authorized,
    canRead: (access): boolean =>
      !settings.blocked && authorized(access, directoryAuthorization),
    enabled: (id): boolean => settings.enabled(id),
    changing: (): Promise<unknown> | undefined => settings.pending,
    revision: (id): number | undefined => settings.revision(id),
    selected: (id) => definitions.get(id),
    select(entry): void {
      definitions.set(entry.expertId, entry)
      settings.selectConfig(entry.expertId, entry.configRevision)
    },
    withdraw: ({ expertId, configRevision, discoveryId }, signal): void => {
      settings.resetRegistration(
        expertId,
        definitions.get(expertId)?.configRevision ?? configRevision,
      )
      withdraw(expertId, signal, discoveryId)
    },
    discover: async (signal, change) => {
      begin(signal, change)
      await latest
    },
  })
  const settings = createProductExpertSettings(all, owner, {
    registered: registration.registered,
    registering: () => !!registration.pending,
    signal: () => lifetime,
    batch: () => batch,
    authorized,
    canRead: (access) => authorized(access, directoryAuthorization),
    apply: applySetting,
    stop: () => catalog.stop(),
  })
  function taskGrant(
    expertId: string,
    action: 'read' | 'send' | 'cancel' = 'send',
  ) {
    const entry = definitions.get(expertId)
    if (
      !entry ||
      settings.blocked ||
      !registration.registered(expertId) ||
      !settings.enabled(expertId)
    )
      return
    const grants =
      action === 'read'
        ? options.taskReadGrants
        : action === 'cancel'
          ? options.taskCancelGrants
          : options.taskGrants
    return grants.find(
      (grant) =>
        grant.expertId === expertId &&
        grant.configRevision === entry.configRevision &&
        grant.authentication === entry.authentication,
    )
  }
  const catalog = createExpertCatalog({
    hostEpoch,
    canPublish,
    isAllowed: (access, reference) =>
      (authorized(access, directoryAuthorization) ||
        (authorized(access, expertSendAuthorization) &&
          !!taskGrant(reference.expertId)) ||
        (authorized(access, expertReadAuthorization) &&
          !!taskGrant(reference.expertId, 'read')) ||
        (authorized(access, expertCancelAuthorization) &&
          !!taskGrant(reference.expertId, 'cancel'))) &&
      registration.registered(reference.expertId) &&
      settings.enabled(reference.expertId),
    discovery: {
      network: options.network,
      fetch: options.fetch,
      credential: createExpertDiscoveryCredential(hostEpoch, credentials),
      isAllowed(access, config) {
        const replacement = adding?.replacement?.entry
        const entry =
          replacement?.expertId === config.expertId
            ? replacement
            : definitions.get(config.expertId)
        return (
          canPublish(access) &&
          (registration.registered(config.expertId) ||
            adding?.expertId === config.expertId) &&
          settings.enabled(config.expertId) &&
          entry?.configRevision === config.configRevision &&
          entry.authentication === config.authentication &&
          entry.cardUrl === config.cardUrl &&
          entry.endpoints.length === config.endpoints.length &&
          entry.endpoints.every((url, index) => url === config.endpoints[index])
        )
      },
    },
  })
  // Card 不授予执行能力。发送、查询和取消分别绑定本 Profile、原配置、策略和用途。
  const taskClient: ExpertTaskClientOptions = {
    network: options.network,
    fetch: options.fetch,
    credential: createExpertTaskCredential(hostEpoch, credentials),
    isAllowed(access, route, action) {
      if (
        (action !== 'send' && action !== 'read' && action !== 'cancel') ||
        !authorized(
          access,
          action === 'read'
            ? expertReadAuthorization
            : action === 'cancel'
              ? expertCancelAuthorization
              : expertSendAuthorization,
        )
      )
        return false
      const grant = taskGrant(route.expertId, action)
      const entry = definitions.get(route.expertId)
      return (
        grant?.configRevision === route.configRevision &&
        grant.authentication === route.authentication &&
        entry?.endpoints.includes(route.endpoint) === true &&
        (action !== 'send'
          ? isDeepStrictEqual(catalog.resolveTask(access, route), route)
          : catalog.resolveTask(access, route) === route)
      )
    },
  }
  // 发起页可能在提交前断线。其他面板按失效提示重读时，先等本次事务结束。
  const observeBatch: NativeExpertRefresh['observeBatch'] = (
    access,
    changed,
  ) => {
    const observeCurrent = () => {
      if (
        !batch ||
        settings.blocked ||
        !authorized(access, directoryAuthorization)
      )
        return null
      if (batch.status !== 'discovering') return { data: batch }
      listeners.add(changed)
      return {
        data: batch,
        unsubscribe: () => listeners.delete(changed),
      }
    }
    const pending = settings.pending ?? registration.preparing
    return pending ? pending.then(observeCurrent) : observeCurrent()
  }
  // 旧版观察只关心是否已有目录，不能把后续失败误报为版本 0。
  function legacyResult(result: AgentDiscoveryChanged): AgentListChanged {
    return result.catalogRevision
      ? { status: 'ready', catalogRevision: result.catalogRevision }
      : { status: 'failed', catalogRevision: 0 }
  }
  const observe: ObserveNativeExperts = (access, changed) => {
    if (!batch || !authorized(access, directoryAuthorization)) return null
    if (batch.status !== 'discovering') return { data: legacyResult(batch) }
    if (batch.catalogRevision)
      return {
        data: { status: 'ready', catalogRevision: batch.catalogRevision },
      }
    const listener = (hint: AgentDiscoveryChanged) =>
      changed(legacyResult(hint))
    listeners.add(listener)
    return {
      data: { status: 'discovering', catalogRevision: 0 },
      unsubscribe: () => listeners.delete(listener),
    }
  }
  async function discover(
    signal: AbortSignal,
    pending: AgentDiscoveryState,
    change?: RegistrationBatch,
  ) {
    const revoke: Array<() => void> = []
    let result: AgentDiscoveryChanged
    try {
      // 撤下可以中止在途候选。原 I/O 退出前不复用发现凭据或占用新候选。
      if (retiring) {
        await retiring
        if (signal.aborted || batch !== pending) return
        retiring = undefined
      }
      // 仅本次明确选中的候选可进入发现。注册落库前，目录和启停均不可见。
      adding = change
      const replacement = change?.replacement?.entry
      const enabled = [...definitions.values()]
        .map((entry) =>
          replacement?.expertId === entry.expertId ? replacement : entry,
        )
        .filter(
          ({ expertId }) =>
            (registration.registered(expertId) ||
              change?.expertId === expertId) &&
            settings.enabled(expertId),
        )
      for (const expert of enabled) {
        if (expert.authentication !== 'bearer') continue
        const grant = credentials.grant(
          { ...publisher, expert, purpose: EXPERT_DISCOVERY_PURPOSE },
          expert.credentialRef,
        )
        revoke.push(grant.revoke)
      }
      const catalogRevision = await catalog.refresh(
        publisher,
        enabled,
        signal,
        change?.commit,
      )
      change?.replacement?.published()
      result = { ...pending, status: 'ready', catalogRevision }
    } catch {
      // 可选服务失败只影响本批专家。禁止向私有管道或日志转发远端响应。
      if (!signal.aborted && batch === pending) {
        // 提交不明时撤销这一代的可见性和派发资格。失败批次不发布目录版本。
        change?.replacement?.quarantine()
        console.warn('Native Host 专家目录发现失败')
      }
      result = { ...pending, status: 'failed' }
    } finally {
      if (adding === change) adding = undefined
      for (const release of revoke) release()
    }
    if (signal.aborted || batch !== pending) return
    const finished = Object.freeze(result)
    batch = finished
    notifyBatch(finished, signal)
  }
  function notifyBatch(finished: AgentDiscoveryChanged, signal: AbortSignal) {
    // 回调可能同步登记下一批，先摘下本批的观察者。
    const callbacks = [...listeners]
    listeners.clear()
    for (const notify of callbacks) {
      if (signal.aborted) break
      try {
        notify(finished)
      } catch {
        // 单条连接的通知故障不改变已发布目录，也不阻塞其他面板。
      }
    }
  }
  function begin(
    signal: AbortSignal,
    change?: RegistrationBatch,
    discoveryId = change?.discoveryId ?? crypto.randomUUID(),
  ) {
    const pending = Object.freeze({
      discoveryId,
      previousDiscoveryId: batch?.discoveryId ?? null,
      status: 'discovering' as const,
      catalogRevision: batch?.catalogRevision ?? 0,
    })
    batch = pending
    latest = discover(signal, pending, change)
    return pending.discoveryId
  }
  function applySetting(
    setting: Readonly<AgentExpertSetting>,
    signal: AbortSignal,
  ): string {
    return setting.enabled
      ? begin(signal)
      : withdraw(setting.expertId, signal, crypto.randomUUID())
  }
  // 禁用与移除复用同一撤下过程，移除的后继必须与已保存的回执完全一致。
  function withdraw(
    expertId: string,
    signal: AbortSignal,
    discoveryId: string,
  ) {
    if (!batch) throw new Error('专家目录尚未启动')
    const previous = batch
    catalog.withdraw(publisher, expertId)
    const interrupted = previous.status === 'discovering'
    if (interrupted) retiring = catalog.drain()
    const { catalogRevision, experts } = catalog.readDirectory({
      principal,
      authorization: directoryAuthorization,
    })
    const enabled = all.filter(
      ({ expertId }) =>
        registration.registered(expertId) && settings.enabled(expertId),
    )
    // 从未发布过目录且最后一项也被停用时，发布已验证的空集。无需再向远端重试。
    if (!catalogRevision && !enabled.length) {
      const id = begin(signal, undefined, discoveryId)
      if (interrupted) notifyBatch({ ...previous, status: 'failed' }, signal)
      return id
    }
    // 撤下只使用已校验的其他条目。首次发现尚未发布时，剩余条目可显式重试。
    const next = Object.freeze({
      discoveryId,
      previousDiscoveryId: previous.discoveryId,
      status:
        catalogRevision > 0 && experts.length === enabled.length
          ? ('ready' as const)
          : ('failed' as const),
      catalogRevision,
    })
    batch = next
    if (interrupted) notifyBatch({ ...previous, status: 'failed' }, signal)
    return next.discoveryId
  }
  // 每个已结束批次仅可创建一个后继。同一前驱的并发请求与迟到重发都返回原回执。
  const refresh: NativeExpertRefresh['refresh'] = (
    access,
    afterDiscoveryId,
  ) => {
    if (
      !batch ||
      !lifetime ||
      settings.blocked ||
      !authorized(access.read, directoryAuthorization) ||
      !authorized(access.write, refreshAuthorization)
    )
      return refreshDenied
    if (
      batch.previousDiscoveryId === afterDiscoveryId &&
      refreshId === batch.discoveryId
    )
      return {
        ok: true,
        value: {
          previousDiscoveryId: afterDiscoveryId,
          discoveryId: batch.discoveryId,
        },
      }
    if (
      settings.pending ||
      registration.pending ||
      batch.discoveryId !== afterDiscoveryId ||
      batch.status === 'discovering'
    )
      return {
        ok: false,
        error: {
          message: '请重新核对当前专家发现批次',
          data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE, retryable: false },
        },
      }
    const discoveryId = begin(lifetime)
    refreshId = discoveryId
    return {
      ok: true,
      value: { previousDiscoveryId: afterDiscoveryId, discoveryId },
    }
  }
  return Object.freeze({
    principal,
    presentation: {
      watch: (wake: () => void) =>
        catalog.watchPublication(principal.profileId, wake),
      read() {
        const { catalogRevision, experts } = catalog.readDirectory({
          principal,
          authorization: directoryAuthorization,
        })
        return {
          catalogRevision,
          experts: experts.flatMap(({ expertId, expertRevision }) => {
            const id = registration.registrationId(expertId)
            const config = definitions.get(expertId)
            if (
              !id ||
              !config ||
              settings.blocked ||
              !settings.enabled(expertId)
            )
              return []
            const registrationHash = createHash('sha256')
              .update(JSON.stringify([expertId, id, config.configRevision]))
              .digest('hex')
            return [
              { expertId, expertRevision, registration: registrationHash },
            ]
          }),
        }
      },
    },
    ...(options.taskGrants.length && { taskClient }),
    canCancelTask(
      access: ExpertAccess,
      selection: Parameters<typeof catalog.resolveTask>[1],
    ) {
      const route = catalog.resolveTask(access, selection)
      return !!route && taskClient.isAllowed(access, route, 'cancel')
    },
    canReadTask(
      access: ExpertAccess,
      selection: Parameters<typeof catalog.resolveTask>[1],
    ) {
      const route = catalog.resolveTask(access, selection)
      return !!route && taskClient.isAllowed(access, route, 'read')
    },
    canSend(
      access: ExpertAccess,
      selection: Parameters<typeof catalog.resolveTask>[1],
    ) {
      const route = catalog.resolveTask(access, selection)
      return !!route && taskClient.isAllowed(access, route, 'send')
    },
    experts: bindExpertCatalog(
      {
        ...catalog,
        async drain() {
          // 包括等待被撤下候选实际退出、尚未进入下一次 refresh 的间隙。
          await settings.pending
          await registration.pending
          await latest
          await catalog.drain()
        },
      },
      registry,
      scopes,
      Date.now,
      async (storage) => {
        await registration.restore(storage)
        await settings.restore(storage)
      },
    ),
    settings: { read: settings.read, set: settings.set },
    ...(options.candidates.length && { registration: registration.controls }),
    observe,
    observeBatch,
    refresh,
    start(signal: AbortSignal) {
      if (lifetime || signal.aborted) return
      lifetime = signal
      for (const [grants, authorization, purpose] of [
        [options.taskGrants, expertSendAuthorization, EXPERT_TASK_PURPOSE.send],
        [
          options.taskCancelGrants,
          expertCancelAuthorization,
          EXPERT_TASK_PURPOSE.cancel,
        ],
        [
          options.taskReadGrants,
          expertReadAuthorization,
          EXPERT_TASK_PURPOSE.read,
        ],
      ] as const) {
        for (const grant of grants) {
          if (grant.authentication !== 'bearer') continue
          const { revoke } = credentials.grant(
            {
              principal,
              authorization,
              expert: grant,
              purpose,
            },
            grant.credentialRef,
          )
          signal.addEventListener('abort', () => revoke(), { once: true })
        }
      }
      signal.addEventListener('abort', () => listeners.clear(), { once: true })
      begin(signal)
    },
  })
}
