import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  AgentDiscoveryActions,
  AgentListSnapshot,
  ExpertConfigChangeTarget,
  ExpertRemovalTarget,
  WatchAgentList,
} from '@browseros/harness-client-ui/agent-list'
import type {
  AgentDiscoveryState,
  AgentListWatchResult,
} from '@browseros/harness-protocol/app/agent'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { createAgentBatch, subscribeAgentBatch } from './harness-agent-batch'
import { readSignedAgentList } from './harness-agent-list'
import {
  createAgentRefresh,
  subscribeAgentRefresh,
} from './harness-agent-refresh'
import {
  createAgentSettingChange,
  readAgentSettings,
} from './harness-agent-settings'
import { createBrowserOSHarnessClient } from './harness-connection'
import {
  createExpertConfigChange,
  readExpertConfigCandidates,
} from './harness-expert-config-change'
import { RegistrationSnapshotChanged } from './harness-expert-mutation'
import { readHarnessExpertSkills } from './harness-expert-skills'
import {
  createExpertRemoval,
  readExpertRegistrations,
} from './harness-expert-unregistration'
import { isRegularHarnessWindow } from './harness-sidebar-progress'
import { waitForHarnessReconnect } from './harness-subscription'

type Report = Parameters<WatchAgentList>[1]
type Client = ReturnType<typeof createBrowserOSHarnessClient>
type Refresh = ReturnType<typeof createAgentRefresh>
type Status = AgentDiscoveryState | AgentListWatchResult
type Read = () => Promise<AgentListSnapshot | null>
type Management = {
  scope: string
  removal: ReturnType<typeof createExpertRemoval>
  config: ReturnType<typeof createExpertConfigChange>
}

function matchesManagement(snapshot: AgentListSnapshot, status: Status) {
  return (
    (!snapshot.settings ||
      ('discoveryId' in status &&
        snapshot.settings.discoveryId === status.discoveryId)) &&
    (!snapshot.configCandidates ||
      ('discoveryId' in status &&
        snapshot.configCandidates.discoveryId === status.discoveryId)) &&
    (!snapshot.registrations ||
      ('discoveryId' in status &&
        snapshot.registrations.discoveryId === status.discoveryId))
  )
}

function requestSignal(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(10_000)])
}

async function resolveDiscovery(
  batch: ReturnType<typeof createAgentBatch>,
  status: Status | undefined,
  read: Read,
  report: Report,
  signal: AbortSignal,
) {
  if (status?.status !== 'discovering') return status
  if (!batch.finished) {
    const initial = await readUnlessStale(read)
    if (initial === null) return null
    if (
      !batch.finished &&
      initial?.directory.catalogRevision === status.catalogRevision &&
      matchesManagement(initial, status)
    )
      report({
        ...initial,
        discovery: 'discovering',
        ...('discoveryId' in status && { discoveryId: status.discoveryId }),
      })
  }
  return batch.wait(status, signal)
}

async function readUnlessStale(read: Read) {
  try {
    return await read()
  } catch (error) {
    // 发布可能使排队中的旧快照失效。不能把冲突当成空目录。
    if (error instanceof RegistrationSnapshotChanged) return undefined
    if (
      !(error instanceof JsonRpcResponseError) ||
      HarnessErrorDataSchema.safeParse(error.data).data?.code !==
        HARNESS_ERROR_CODES.STALE_RESOURCE
    )
      throw error
  }
}

function verified(
  snapshot: NonNullable<Awaited<ReturnType<Read>>>,
  final: Status | undefined,
  refresh?: Refresh,
): AgentListSnapshot {
  if (final && snapshot.directory.catalogRevision !== final.catalogRevision)
    throw new Error('专家目录版本与发现状态不符')
  const state = final && 'discoveryId' in final ? final : undefined
  const confirmation = refresh?.confirm(state, snapshot)
  return {
    ...snapshot,
    ...(state && { discoveryId: state.discoveryId }),
    ...(final?.status === 'failed' && { discovery: 'failed' }),
    ...(confirmation && { confirmation }),
  }
}

async function readManagement(
  snapshot: AgentListSnapshot,
  client: Client,
  connection: Awaited<ReturnType<Client['connect']>>,
  signal: AbortSignal,
  discoveryId: string,
  { removal, config }: Management,
): Promise<AgentListSnapshot> {
  const settings = await readAgentSettings(client, requestSignal(signal))
  const registrations = await readExpertRegistrations(
    client,
    requestSignal(signal),
  )
  signal.throwIfAborted()
  const current = {
    ...snapshot,
    ...(settings && { settings }),
    ...(registrations && { registrations }),
  }
  if (
    (settings && settings.discoveryId !== discoveryId) ||
    (registrations && registrations.discoveryId !== discoveryId)
  )
    return current
  if (
    settings &&
    snapshot.directory.experts.some(
      (expert) =>
        !settings.items.some(
          (item) => item.expertId === expert.expertId && item.enabled,
        ),
    )
  )
    throw new Error('专家目录与启停设置不符')
  if (!registrations) return current
  if (
    registrations.items.some(
      (row) =>
        !settings?.items.some(
          (item) =>
            item.expertId === row.expertId &&
            item.configRevision === row.configRevision,
        ),
    )
  )
    throw new Error('专家注册与启停设置不符')
  const configCandidates = registrations.items.length
    ? await readExpertConfigCandidates(client, requestSignal(signal))
    : undefined
  signal.throwIfAborted()
  // 换版入口只接受同批、同一原注册的直接后继。旧快照冲突时整组重读。
  if (
    configCandidates &&
    (configCandidates.discoveryId !== discoveryId ||
      configCandidates.items.some(
        (candidate) =>
          !registrations.items.some(
            (row) =>
              row.expertId === candidate.expertId &&
              row.configRevision === candidate.configRevision &&
              row.registrationId === candidate.registrationId,
          ),
      ))
  )
    throw new RegistrationSnapshotChanged('可信后继与当前注册不符')
  const status = await removal.reconcile(
    client,
    connection,
    registrations,
    requestSignal(signal),
  )
  const configChange = await config.reconcile(
    client,
    connection,
    registrations,
    requestSignal(signal),
  )
  return {
    ...current,
    ...(status && { removal: status }),
    ...(configCandidates && { configCandidates }),
    ...(configChange && { configChange }),
  }
}

/** 每代先观察再读，WorkspaceManager 的在途变更由一次结束提示合并到串行补读。 */
async function observe(
  lifetime: AbortSignal,
  report: Report,
  refresh?: Refresh,
  management?: Management,
) {
  lifetime.throwIfAborted()
  if (!(await isRegularHarnessWindow()))
    throw new Error('当前窗口不可读取智能体目录')
  lifetime.throwIfAborted()
  const completion = createAgentBatch()
  const client = createBrowserOSHarnessClient(completion.receive)
  let connected: AbortSignal | undefined
  lifetime.addEventListener('abort', client.close, { once: true })
  try {
    const connection = await client.connect()
    lifetime.throwIfAborted()
    connected = client.connectionSignal
    if (!connected || connected.aborted) return 'disconnected'
    const signal = AbortSignal.any([lifetime, connected])
    if (refresh) await refresh.submit(client, connection, requestSignal(signal))
    if (management) {
      await management.removal.submit(client, connection, requestSignal(signal))
      await management.config.submit(client, connection, requestSignal(signal))
    }
    signal.throwIfAborted()
    const status = connection.capabilities.transport.subscriptions
      ? await subscribeAgentBatch(client, signal)
      : undefined
    signal.throwIfAborted()
    const read: Read = async () => {
      const snapshot = await readSignedAgentList(
        client,
        requestSignal(signal),
        connection,
      )
      if (
        !snapshot ||
        !management ||
        (snapshot.scope !== management.scope &&
          !management.removal.resumes(connection) &&
          !management.config.resumes(connection)) ||
        !status ||
        !('discoveryId' in status) ||
        typeof status.discoveryId !== 'string'
      )
        return snapshot
      return readManagement(
        snapshot,
        client,
        connection,
        signal,
        status.discoveryId,
        management,
      )
    }
    const final = await resolveDiscovery(
      completion,
      status,
      read,
      report,
      signal,
    )
    if (final === null) return null
    const modern = final && 'discoveryId' in final
    const snapshot = modern ? await readUnlessStale(read) : await read()
    if (
      snapshot === undefined ||
      (modern &&
        snapshot &&
        (snapshot.directory.catalogRevision > final.catalogRevision ||
          !matchesManagement(snapshot, final)))
    )
      return 'advanced'
    return snapshot && verified(snapshot, final, refresh)
  } catch (error) {
    lifetime.throwIfAborted()
    if (connected?.aborted && !(error instanceof JsonRpcResponseError))
      return 'disconnected'
    throw error
  } finally {
    lifetime.removeEventListener('abort', client.close)
    if (!lifetime.aborted) client.close()
  }
}

/** 只恢复已握手后断开的连接，不重试授权或容量错误。 */
async function follow(
  lifetime: AbortSignal,
  report: Report,
  refresh?: Refresh,
  settingsScope?: string,
  mutation?: ExpertRemovalTarget | ExpertConfigChangeTarget,
) {
  const management = settingsScope
    ? {
        scope: settingsScope,
        removal: createExpertRemoval(
          mutation && 'removal' in mutation ? mutation : undefined,
        ),
        config: createExpertConfigChange(
          mutation && 'configChange' in mutation ? mutation : undefined,
        ),
      }
    : undefined
  let advanced = false
  let attempt = 0
  for (;;) {
    const result = await observe(lifetime, report, refresh, management)
    lifetime.throwIfAborted()
    if (result === 'advanced') {
      if (advanced) throw new Error('专家目录已再次换版，请刷新核对')
      advanced = true
      continue
    }
    if (result !== 'disconnected') return result
    if (attempt >= 3) throw new Error('专家目录连接已断开')
    report('reconnecting')
    await waitForHarnessReconnect(++attempt, lifetime)
  }
}

export const watchHarnessAgentList: WatchAgentList = (lifetime, report) =>
  follow(lifetime, report)

export const harnessAgentDiscovery: AgentDiscoveryActions = {
  subscribe: subscribeAgentRefresh,
  readSkills: readHarnessExpertSkills,
  rediscover: (target, lifetime, report, withSettings) =>
    follow(
      lifetime,
      report,
      createAgentRefresh(target),
      withSettings ? target.scope : undefined,
    ),
  settings: {
    read: (scope, lifetime, report) =>
      follow(lifetime, report, undefined, scope),
    changeConfig: (target, lifetime, report) =>
      follow(lifetime, report, undefined, target.scope, target),
    remove: (target, lifetime, report) =>
      follow(lifetime, report, undefined, target.scope, target),
    change: (target, lifetime, report) =>
      follow(lifetime, report, createAgentSettingChange(target), target.scope),
  },
}
