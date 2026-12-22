import { createHash } from 'node:crypto'
import type {
  ExpertVersionReference,
  TurnExpertBinding,
} from '@browseros/harness-core-api/configuration'
import {
  EXPERT_ID,
  EXPERT_REVISION,
  MAX_TURN_EXPERTS,
} from '@browseros/harness-core-api/configuration-data'
import {
  EXPERT_RESOURCE_NAMESPACE,
  type ExpertTaskRoute,
} from '@browseros/harness-core-api/ports/expert-task'
import {
  discoverExpert,
  type ExpertAccess,
  type ExpertConfig,
  type ExpertDiscoveryOptions,
} from '../a2a-client/discovery'

export type { ExpertAccess, ExpertConfig, ExpertDiscoveryOptions }

type Candidate = Awaited<ReturnType<typeof discoverExpert>>
interface Entry {
  readonly reference: ExpertVersionReference
  readonly fingerprint: string
  readonly summary: Candidate['summary']
  readonly taskRoute?: ExpertTaskRoute
}

interface Snapshot {
  readonly revision: number
  readonly entries: ReadonlyMap<string, Entry>
}

interface Refresh {
  readonly controller: AbortController
  readonly finished: Promise<void>
}

const maxProfiles = 128
const maxConfigVersions = 2048
const maxRefreshes = 16
const id = /^[A-Za-z0-9_.-]{1,128}$/u

/** 给出稳定非秘密身份，工具可从原接纳资源核对精确版本。 */
export function expertResource(reference: ExpertVersionReference) {
  return {
    namespace: EXPERT_RESOURCE_NAMESPACE,
    resourceId: `${reference.expertId}:${reference.expertRevision}`,
  }
}
export { EXPERT_RESOURCE_NAMESPACE }

export function expertReference(
  resourceId: string,
): ExpertVersionReference | undefined {
  const [expertId, expertRevision, extra] = resourceId.split(':')
  if (
    expertId &&
    EXPERT_ID.test(expertId) &&
    expertRevision &&
    EXPERT_REVISION.test(expertRevision) &&
    extra === undefined
  )
    return { expertId, expertRevision }
  return undefined
}

function captureConfigurations(configurations: readonly ExpertConfig[]) {
  if (configurations.length > MAX_TURN_EXPERTS)
    throw new Error('专家目录超出容量')
  const seen = new Set<string>()
  return configurations.map((config) => {
    const { expertId, configRevision, cardUrl, authentication, endpoints } =
      config
    if (
      typeof expertId !== 'string' ||
      !EXPERT_ID.test(expertId) ||
      seen.has(expertId) ||
      typeof configRevision !== 'string' ||
      !id.test(configRevision) ||
      typeof cardUrl !== 'string' ||
      cardUrl.length > 2048 ||
      (authentication !== 'bearer' && authentication !== 'none') ||
      !Array.isArray(endpoints) ||
      !endpoints.length ||
      endpoints.length > 8 ||
      endpoints.some((url) => typeof url !== 'string' || url.length > 2048)
    )
      throw new Error('专家目录配置无效')
    seen.add(expertId)
    return Object.freeze({
      expertId,
      configRevision,
      cardUrl,
      authentication,
      endpoints: Object.freeze([...endpoints]),
    })
  })
}

function capturedAccess(access: ExpertAccess): ExpertAccess {
  const { profileId, subjectId } = access.principal
  const { scopeId, policyRevision } = access.authorization
  if (
    [profileId, subjectId, scopeId, policyRevision].some(
      (item) => typeof item !== 'string' || !item.trim() || item.length > 256,
    )
  )
    throw new Error('专家发现授权身份无效')
  return Object.freeze({
    principal: Object.freeze({ profileId, subjectId }),
    authorization: Object.freeze({ scopeId, policyRevision }),
  })
}

/** 目录由一个 Host 持有。候选完整通过后才切换，读取永远核对原版本。 */
export function createExpertCatalog(options: {
  readonly hostEpoch: string
  readonly canPublish: (access: ExpertAccess) => boolean
  readonly discovery: ExpertDiscoveryOptions
  readonly isAllowed: (
    access: ExpertAccess,
    reference: ExpertVersionReference,
  ) => boolean
}) {
  const snapshots = new Map<string, Snapshot>()
  const publications = new Set<(profileId: string) => void>()
  const refreshing = new Map<string, Refresh>()
  // 授权绑定配置版本，保留已接受或已尝试的配置身份以防重用旧凭据改指端点。
  const configs = new Map<string, string>()
  let stopped = false

  function visible(access: ExpertAccess, entry: Entry) {
    return !stopped && options.isAllowed(access, entry.reference) === true
  }

  function current(access: ExpertAccess, reference: ExpertVersionReference) {
    const entry = snapshots
      .get(access.principal.profileId)
      ?.entries.get(reference.expertId)
    return entry?.reference.expertRevision === reference.expertRevision &&
      visible(access, entry)
      ? entry
      : undefined
  }

  function reserveConfigs(
    access: ExpertAccess,
    definitions: readonly ExpertConfig[],
  ) {
    const proposed = new Map<string, string>()
    for (const config of definitions) {
      const key = JSON.stringify([
        access.principal.profileId,
        config.expertId,
        config.configRevision,
      ])
      const content = JSON.stringify([
        config.cardUrl,
        config.authentication,
        config.endpoints,
      ])
      const previous = configs.get(key)
      if (previous !== undefined && previous !== content)
        throw new Error('同版本专家配置冲突')
      if (previous === undefined) proposed.set(key, content)
    }
    if (configs.size + proposed.size > maxConfigVersions)
      throw new Error('专家配置版本超出容量')
    for (const [key, content] of proposed) configs.set(key, content)
  }

  function publish(
    profileId: string,
    previous: Snapshot | undefined,
    entries: ReadonlyMap<string, Entry>,
  ) {
    if (
      previous &&
      previous.entries.size === entries.size &&
      [...entries].every(([key, entry]) => previous.entries.get(key) === entry)
    )
      return previous.revision
    const revision = (previous?.revision ?? 0) + 1
    if (!Number.isSafeInteger(revision)) throw new Error('专家目录版本超出容量')
    snapshots.set(profileId, { revision, entries })
    for (const notify of [...publications]) {
      try {
        notify(profileId)
      } catch {
        /* 观察者不能改变已发布快照。 */
      }
    }
    return revision
  }

  return Object.freeze({
    hostEpoch: options.hostEpoch,
    /** 仅供同一 Host 内已核权的消费者重查原版本。回调不携带目录和路由。 */
    watchPublication(profileId: string, wake: () => void) {
      if (stopped) throw new Error('专家目录已关闭')
      const notify = (changed: string) => {
        if (changed === profileId) wake()
      }
      publications.add(notify)
      return () => {
        publications.delete(notify)
      }
    },
    async refresh(
      access: ExpertAccess,
      input: readonly ExpertConfig[],
      signal: AbortSignal,
      // 注册先校验整批候选，再在同一发布资格下持久化。网络 I/O 不占用写事务。
      beforePublish?: (assertCurrent: () => void) => Promise<void>,
    ) {
      const scope = capturedAccess(access)
      const { profileId } = scope.principal
      if (
        stopped ||
        refreshing.has(profileId) ||
        refreshing.size >= maxRefreshes ||
        (!snapshots.has(profileId) &&
          snapshots.size + refreshing.size >= maxProfiles)
      )
        throw new Error('当前无法刷新专家目录')
      signal.throwIfAborted()
      const definitions = captureConfigurations(input)
      const version = snapshots.get(profileId)
      // 授权完整候选后才占用配置版本和发起发现。
      if (
        options.canPublish(scope) !== true ||
        definitions.some(
          (config) => options.discovery.isAllowed(scope, config) !== true,
        )
      )
        throw new Error('专家发现未获授权')
      reserveConfigs(scope, definitions)
      const controller = new AbortController()
      const done = Promise.withResolvers<void>()
      refreshing.set(profileId, { controller, finished: done.promise })
      const deadline = AbortSignal.any([
        signal,
        controller.signal,
        AbortSignal.timeout(12_000),
      ])
      try {
        const entries = new Map<string, Entry>()
        const checks: Array<() => void> = []
        for (const config of definitions) {
          const card = await discoverExpert(
            options.discovery,
            scope,
            config,
            deadline,
          )
          checks.push(card.assertCurrent)
          const fingerprint = createHash('sha256')
            .update(JSON.stringify([config.configRevision, card.fingerprint]))
            .digest('hex')
          const prior = version?.entries.get(config.expertId)
          if (prior?.fingerprint === fingerprint) {
            entries.set(config.expertId, prior)
          } else {
            const reference = Object.freeze({
              expertId: config.expertId,
              expertRevision: crypto.randomUUID(),
            })
            entries.set(config.expertId, {
              reference,
              fingerprint,
              summary: card.summary,
              ...(card.taskRoute
                ? {
                    taskRoute: Object.freeze({
                      ...reference,
                      ...card.taskRoute,
                    }),
                  }
                : {}),
            })
          }
        }
        const assertCurrent = () => {
          if (
            stopped ||
            snapshots.get(profileId) !== version ||
            options.canPublish(scope) !== true
          )
            throw new Error('专家目录发布授权已失效')
          for (const check of checks) check()
          deadline.throwIfAborted()
        }
        assertCurrent()
        if (beforePublish) {
          await beforePublish(assertCurrent)
          assertCurrent()
        }
        return publish(profileId, version, entries)
      } catch {
        throw new Error('专家目录刷新失败')
      } finally {
        refreshing.delete(profileId)
        done.resolve()
      }
    },
    /** 撤下后即使 Card 相同，重新发布也建立新版本。 */
    withdraw(access: ExpertAccess, expertId: string) {
      const scope = capturedAccess(access)
      if (stopped || options.canPublish(scope) !== true)
        throw new Error('专家目录撤回未获授权')
      const { profileId } = scope.principal
      refreshing.get(profileId)?.controller.abort()
      const previous = snapshots.get(profileId)
      if (!previous?.entries.has(expertId)) return
      const entries = new Map(previous.entries)
      entries.delete(expertId)
      publish(profileId, previous, entries)
    },
    /** 仅投影当前 Profile 已发布的可见条目，不发起发现或读取派发路由。 */
    readDirectory(access: ExpertAccess) {
      const scope = capturedAccess(access)
      const { profileId } = scope.principal
      const snapshot = snapshots.get(profileId)
      const entries = snapshot
        ? [...snapshot.entries.values()].filter((entry) =>
            visible(scope, entry),
          )
        : []
      return {
        catalogRevision: snapshot?.revision ?? 0,
        experts: entries.map(({ reference, summary }) => ({
          ...reference,
          name: summary.name,
          description: summary.description,
          skillNames: summary.skills.map(({ name }) => name),
          protocolBinding: summary.protocol.binding,
          streaming: summary.streaming,
        })),
        // 授权变化可以不推进目录版本，排队写出前必须再核实原条目。
        canDeliver: () =>
          !stopped &&
          entries.every((entry) => visible(scope, entry)) &&
          snapshots.get(profileId) === snapshot,
      }
    },
    capture(access: ExpertAccess): TurnExpertBinding | undefined {
      const snapshot = snapshots.get(access.principal.profileId)
      if (!snapshot || stopped) return
      const entries = [...snapshot.entries.values()].filter((entry) =>
        visible(access, entry),
      )
      if (!entries.length) return
      return Object.freeze({
        catalogRevision: snapshot.revision,
        entries: Object.freeze(entries.map(({ reference }) => reference)),
      })
    },
    canRead: (access: ExpertAccess, reference: ExpertVersionReference) =>
      !!current(access, reference),
    resolveTask: (access: ExpertAccess, reference: ExpertVersionReference) =>
      current(access, reference)?.taskRoute,
    describe(
      access: ExpertAccess,
      references: readonly ExpertVersionReference[],
    ) {
      return references.flatMap((reference) => {
        const entry = current(access, reference)
        return entry ? [{ id: entry.reference.expertId, ...entry.summary }] : []
      })
    },
    stop() {
      stopped = true
      for (const { controller } of refreshing.values()) controller.abort()
      publications.clear()
      snapshots.clear()
      configs.clear()
    },
    async drain() {
      await Promise.all(
        [...refreshing.values()].map(({ finished }) => finished),
      )
    },
  })
}
export type ExpertCatalog = ReturnType<typeof createExpertCatalog>
