import type {
  AgentExpertConfigCandidate,
  AgentExpertConfigCandidates,
  AgentExpertRegistration,
  AgentExpertRegistrations,
  AgentExpertSetting,
  AgentExpertSettings,
  AgentListResult,
  BuiltinAgent,
  DirectoryExpert,
} from '@browseros/harness-protocol/app/agent'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { PresentationSource } from '../plugins/runtime'
import type {
  ExpertConfigChangeStatus,
  ExpertConfigChangeTarget,
} from './expert-config-change'
import type {
  ExpertTabSelection,
  ReadExpertSkills,
  ReadSelectedSkills,
} from './expert-tabs'
import type {
  ExpertRemovalStatus,
  ExpertRemovalTarget,
} from './expert-unregistration'

type Target =
  | AgentRefreshTarget
  | AgentSettingTarget
  | ExpertRemovalTarget
  | ExpertConfigChangeTarget

/** scope 只用于比较已认证的读取身份，不进入展示文本或持久存储。 */
export interface AgentListSnapshot {
  readonly presentation?: PresentationSource
  readonly scope: string
  readonly directory: AgentListResult
  readonly discovery?: 'discovering' | 'failed'
  /** 仅提供批次观察和显式操作的 Host 返回。 */
  readonly discoveryId?: string
  readonly settings?: AgentExpertSettings
  readonly registrations?: AgentExpertRegistrations
  readonly removal?: ExpertRemovalStatus
  readonly configCandidates?: AgentExpertConfigCandidates
  readonly configChange?: ExpertConfigChangeStatus
  readonly confirmation?:
    | 'completed'
    | 'unconfirmed'
    | 'superseded'
    | 'enabled'
    | 'disabled'
    | 'enable-failed'
    | 'setting-unconfirmed'
}
export type ReadAgentList = (
  signal: AbortSignal,
) => Promise<AgentListSnapshot | null>
/** 报告本批中途的可用入口，结束后交付重新核权的目录。旧 Host 可仅返回一次快照。 */
export type WatchAgentList = (
  signal: AbortSignal,
  report: (update: AgentListSnapshot | 'reconnecting') => void,
) => ReturnType<ReadAgentList>

export interface AgentRefreshTarget {
  readonly scope: string
  readonly afterDiscoveryId: string
}

export interface AgentSettingTarget extends AgentRefreshTarget {
  readonly setting: Readonly<AgentExpertSetting>
}

/** 只有用户的显式操作可以重新发现。其他面板的提示仅触发只读核对。 */
export interface AgentDiscoveryActions {
  readonly readSkills?: ReadExpertSkills
  rediscover(
    target: AgentRefreshTarget,
    signal: AbortSignal,
    report: Parameters<WatchAgentList>[1],
    withSettings?: boolean,
  ): ReturnType<ReadAgentList>
  readonly settings?: {
    read(
      scope: string,
      signal: AbortSignal,
      report: Parameters<WatchAgentList>[1],
    ): ReturnType<ReadAgentList>
    changeConfig?(
      target: ExpertConfigChangeTarget,
      signal: AbortSignal,
      report: Parameters<WatchAgentList>[1],
    ): ReturnType<ReadAgentList>
    remove?(
      target: ExpertRemovalTarget,
      signal: AbortSignal,
      report: Parameters<WatchAgentList>[1],
    ): ReturnType<ReadAgentList>
    change(
      target: AgentSettingTarget,
      signal: AbortSignal,
      report: Parameters<WatchAgentList>[1],
    ): ReturnType<ReadAgentList>
  }
  subscribe(invalidated: (afterDiscoveryId: string) => void): () => void
}

export type AgentChoice =
  | {
      readonly key: string
      readonly kind: 'builtin'
      readonly id: BuiltinAgent
    }
  | {
      readonly key: string
      readonly kind: 'expert'
      readonly expert: DirectoryExpert
    }

type View =
  | {
      state:
        | 'closed'
        | 'loading'
        | 'reconnecting'
        | 'unsupported'
        | 'unavailable'
    }
  | {
      state: 'ready'
      choices: readonly AgentChoice[]
      selected: AgentChoice | undefined
      selectedTab?: string | undefined
      overviewOnly?: boolean
      discovery?: AgentListSnapshot['discovery']
      discoveryId?: string | undefined
      settings?: readonly AgentExpertSetting[] | null | undefined
      registrations?: readonly AgentExpertRegistration[] | undefined
      removal?: ExpertRemovalStatus | undefined
      configCandidates?: readonly AgentExpertConfigCandidate[] | undefined
      configChange?: ExpertConfigChangeStatus | undefined
      submitting?: boolean
      notice?: string | undefined
    }

function managementView(
  result: AgentListSnapshot,
  actions?: AgentDiscoveryActions,
) {
  const registrations =
    result.registrations &&
    result.registrations.discoveryId === result.discoveryId
      ? result.registrations.items
      : undefined
  const configCandidates =
    registrations &&
    actions?.settings?.changeConfig &&
    result.configCandidates &&
    result.configCandidates.discoveryId === result.discoveryId &&
    result.configChange?.state !== 'storage-unavailable' &&
    result.configChange?.state !== 'unsupported'
      ? result.configCandidates.items.filter((candidate) =>
          registrations.some(
            (row) =>
              row.registrationId === candidate.registrationId &&
              row.expertId === candidate.expertId &&
              row.configRevision === candidate.configRevision,
          ),
        )
      : undefined
  return {
    settings:
      result.settings && result.settings.discoveryId === result.discoveryId
        ? result.settings.items
        : registrations?.length === 0 && !result.directory.experts.length
          ? []
          : null,
    ...(registrations &&
      actions?.settings?.remove &&
      result.removal?.state !== 'storage-unavailable' &&
      result.removal?.state !== 'unsupported' && { registrations }),
    ...(result.removal && { removal: result.removal }),
    ...(configCandidates && { configCandidates }),
    ...(result.configChange && { configChange: result.configChange }),
  }
}

function choicesOf({ builtins, experts }: AgentListResult): AgentChoice[] {
  return [
    ...builtins.map((id) => ({
      kind: 'builtin' as const,
      id,
      key: `builtin:${id}`,
    })),
    ...experts.map((expert) => ({
      kind: 'expert' as const,
      expert,
      key: `expert:${expert.expertId}:${expert.expertRevision}`,
    })),
  ]
}

/** 提取 DeepSeek SeatStore 的按需加载、显式选择和迟到结果隔离。选择只属于本次展开。 */
export function createAgentList(
  read: WatchAgentList,
  actions?: AgentDiscoveryActions,
) {
  const notifier = new Notifier(() => {})
  let view: View = { state: 'closed' }
  let active: AbortController | undefined
  let selection:
    | { scope: string; key: string; tab?: string | undefined }
    | undefined
  let catalogRevision = 0
  let supportsTextTasks = false
  let scope: string | undefined
  let presentation: PresentationSource | undefined
  let settingsScope: string | undefined
  let subscribers = 0
  let detach: (() => void) | undefined
  let generation = 0
  let invalidated: string | null | undefined

  function publish(next: View) {
    view = next
    notifier.markDirty()
  }

  function close() {
    generation++
    detach?.()
    detach = undefined
    detachObservation()
    selection = undefined
    scope = undefined
    settingsScope = undefined
    publish({ state: 'closed' })
  }

  function install(result: AgentListSnapshot | 'reconnecting' | null) {
    scope = undefined
    if (result === 'reconnecting') return publish({ state: 'reconnecting' })
    if (!result) {
      selection = undefined
      settingsScope = undefined
      return publish({ state: 'unsupported' })
    }
    presentation = result.presentation
    scope = result.scope
    catalogRevision = result.directory.catalogRevision
    supportsTextTasks = result.directory.expertTextTasks === true
    // 同一主体在 Host 重启后可按原请求恢复核对。其他身份不沿用打开的管理视图。
    if (settingsScope && settingsScope !== scope)
      settingsScope = result.removal || result.configChange ? scope : undefined
    const choices = choicesOf(result.directory)
    // 原请求在途时也能选择内置入口。收到新快照时按最新选择和精确版本核对。
    const selected =
      selection?.scope === scope
        ? choices.find((item) => item.key === selection?.key)
        : undefined
    const lostSelection = !!selection && !selected
    if (lostSelection) selection = undefined
    const notice = selectionNotice(lostSelection, result)
    publish({
      state: 'ready',
      choices,
      selected,
      selectedTab: selection?.tab,
      discovery: result.discovery,
      discoveryId: result.discoveryId,
      ...(settingsScope && managementView(result, actions)),
      ...(notice && { notice }),
    })
  }

  // 提取 WorkspaceManager 的在途变化保护。通知只标记旧批次，不写入目录。
  function invalidate(afterDiscoveryId: string) {
    if (view.state === 'closed') return
    if (active) {
      // 连续两批可能在初次读取结束前先后发布，保留一次补读即可。
      invalidated =
        invalidated !== undefined && invalidated !== afterDiscoveryId
          ? null
          : afterDiscoveryId
      return
    }
    if (view.state === 'ready' && view.discoveryId === afterDiscoveryId)
      void load()
  }

  function query(
    target: Target | undefined,
    signal: AbortSignal,
    report: Parameters<WatchAgentList>[1],
  ) {
    if (target && actions) {
      if ('configChange' in target) {
        if (!actions.settings?.changeConfig)
          throw new Error('当前目录不支持配置换版')
        return actions.settings.changeConfig(target, signal, report)
      }
      if ('removal' in target) {
        if (!actions.settings?.remove) throw new Error('当前目录不支持移除注册')
        return actions.settings.remove(target, signal, report)
      }
      if ('setting' in target) {
        if (!actions.settings) throw new Error('当前目录不支持专家管理')
        return actions.settings.change(target, signal, report)
      }
      return settingsScope
        ? actions.rediscover(target, signal, report, true)
        : actions.rediscover(target, signal, report)
    }
    return settingsScope && actions?.settings
      ? actions.settings.read(settingsScope, signal, report)
      : read(signal, report)
  }

  // 已取得中途快照时可停止本页等待。已接纳的发现只由 Host 处理。
  function detachObservation() {
    active?.abort()
    active = undefined
    invalidated = undefined
  }

  async function load(target?: Target) {
    if (!subscribers || active) return
    const request = new AbortController()
    active = request
    if (target && view.state === 'ready')
      publish({
        ...view,
        discovery: 'discovering',
        submitting: true,
        notice:
          'configChange' in target
            ? '正在核对配置换版…'
            : 'removal' in target
              ? '正在核对移除请求…'
              : 'setting' in target
                ? '正在核对专家设置…'
                : undefined,
      })
    else publish({ state: 'loading' })
    try {
      const report: Parameters<WatchAgentList>[1] = (update) => {
        if (active === request && !request.signal.aborted) install(update)
      }
      const result = await query(target, request.signal, report)
      if (active !== request || request.signal.aborted) return
      if (
        result?.discoveryId &&
        (invalidated === null ||
          (result.discoveryId === invalidated &&
            invalidated !== target?.afterDiscoveryId))
      ) {
        active = undefined
        invalidated = undefined
        void load()
        return
      }
      install(result)
    } catch {
      if (!request.signal.aborted) {
        selection = undefined
        publish({ state: 'unavailable' })
      }
    } finally {
      if (active === request) {
        active = undefined
        invalidated = undefined
      }
    }
  }

  return {
    getSnapshot: () => view,
    subscribe(listener: () => void) {
      const unsubscribe = notifier.subscribe(() => listener())
      subscribers++
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        unsubscribe()
        if (--subscribers === 0) close()
      }
    },
    toggle() {
      if (view.state !== 'closed') return close()
      if (!subscribers) return
      if (actions) {
        const current = generation
        detach = actions.subscribe((id) => {
          if (current === generation) invalidate(id)
        })
      }
      void load()
    },
    close,
    refresh() {
      if (view.state !== 'closed') void load()
    },
    manage(rendered: View) {
      if (
        view !== rendered ||
        view.state !== 'ready' ||
        view.submitting ||
        !view.discoveryId ||
        !actions?.settings ||
        !scope
      )
        return
      if (settingsScope) {
        settingsScope = undefined
        publish({
          ...view,
          settings: undefined,
          registrations: undefined,
          removal: undefined,
          configCandidates: undefined,
          configChange: undefined,
        })
        return
      }
      settingsScope = scope
      detachObservation()
      void load()
    },
    changeConfig(
      rendered: View,
      setting: AgentExpertSetting,
      registration: AgentExpertConfigCandidate,
    ) {
      if (
        rendered !== view ||
        view.state !== 'ready' ||
        view.submitting ||
        view.discovery === 'discovering' ||
        !scope ||
        scope !== settingsScope ||
        !view.discoveryId ||
        !actions?.settings?.changeConfig ||
        view.configChange?.state === 'pending' ||
        view.removal?.state === 'pending' ||
        !view.settings?.includes(setting) ||
        !view.configCandidates?.includes(registration) ||
        !setting.enabled ||
        setting.expertId !== registration.expertId ||
        setting.configRevision !== registration.configRevision
      )
        return
      detachObservation()
      void load({
        scope,
        afterDiscoveryId: view.discoveryId,
        configChange: {
          kind: 'change',
          registration,
          expectedRevision: setting.revision,
        },
      })
    },
    checkConfigChange(rendered: View, release = false) {
      if (
        rendered !== view ||
        view.state !== 'ready' ||
        view.submitting ||
        !scope ||
        scope !== settingsScope ||
        !view.discoveryId ||
        !actions?.settings?.changeConfig ||
        view.configChange?.state !== 'pending' ||
        (release && !view.configChange.missing)
      )
        return
      detachObservation()
      void load({
        scope,
        afterDiscoveryId: view.discoveryId,
        configChange: {
          kind: release ? 'release' : 'check',
          original: view.configChange.original,
        },
      })
    },
    remove(
      rendered: View,
      setting: AgentExpertSetting,
      registration: AgentExpertRegistration,
    ) {
      if (
        rendered !== view ||
        view.state !== 'ready' ||
        view.submitting ||
        !scope ||
        scope !== settingsScope ||
        !view.discoveryId ||
        !actions?.settings?.remove ||
        view.removal?.state === 'pending' ||
        view.configChange?.state === 'pending' ||
        !view.settings?.includes(setting) ||
        !view.registrations?.includes(registration) ||
        setting.expertId !== registration.expertId ||
        setting.configRevision !== registration.configRevision
      )
        return
      detachObservation()
      void load({
        scope,
        afterDiscoveryId: view.discoveryId,
        removal: {
          kind: 'remove',
          registration,
          expectedRevision: setting.revision,
        },
      })
    },
    checkRemoval(rendered: View, release = false) {
      if (
        rendered !== view ||
        view.state !== 'ready' ||
        view.submitting ||
        !scope ||
        scope !== settingsScope ||
        !view.discoveryId ||
        !actions?.settings?.remove ||
        view.removal?.state !== 'pending' ||
        (release && !view.removal.missing)
      )
        return
      detachObservation()
      void load({
        scope,
        afterDiscoveryId: view.discoveryId,
        removal: {
          kind: release ? 'release' : 'check',
          original: view.removal.original,
        },
      })
    },
    changeSetting(rendered: View, setting: AgentExpertSetting) {
      if (
        rendered !== view ||
        view.state !== 'ready' ||
        view.submitting ||
        !scope ||
        scope !== settingsScope ||
        !view.discoveryId ||
        !view.settings?.includes(setting) ||
        !actions?.settings ||
        (!setting.enabled && view.discovery === 'discovering')
      )
        return
      detachObservation()
      void load({ scope, afterDiscoveryId: view.discoveryId, setting })
    },
    rediscover(rendered: View) {
      // 旧按钮的回调不能替用户请求刚刚发布的下一批。
      if (
        rendered !== view ||
        !actions ||
        !scope ||
        view.state !== 'ready' ||
        !view.discoveryId ||
        view.discovery === 'discovering'
      )
        return
      void load({ scope, afterDiscoveryId: view.discoveryId })
    },
    expertTextTarget(choice: AgentChoice) {
      const original = selection
      if (
        !original ||
        original.tab ||
        !scope ||
        !supportsTextTasks ||
        choice.kind !== 'expert' ||
        choice.expert.protocolBinding !== 'JSONRPC'
      )
        return
      const { expertId, expertRevision } = choice.expert
      const isCurrent = () =>
        view.state === 'ready' &&
        view.selected === choice &&
        !view.submitting &&
        view.discovery !== 'discovering' &&
        selection === original &&
        original.scope === scope &&
        original.key === choice.key
      if (!isCurrent()) return
      return { expertId, expertRevision, scope, isCurrent }
    },
    // 每次安装目录都会生成全新的 choice。同一专家重选也不能接收旧组件的回调。
    expertTabs(
      choice: AgentChoice,
      selectedId: string | undefined,
    ): ExpertTabSelection | undefined {
      const read = actions?.readSkills
      const original = selection
      if (
        !read ||
        !original ||
        original.tab !== selectedId ||
        choice.kind !== 'expert' ||
        !choice.expert.skillNames.length ||
        !scope
      )
        return
      const { expertId, expertRevision, skillNames } = choice.expert
      const target = {
        expertId,
        expertRevision,
        skillNames,
        scope,
        catalogRevision,
      }
      const current = () =>
        view.state === 'ready' &&
        view.selected === choice &&
        !view.submitting &&
        view.discovery !== 'discovering' &&
        !view.overviewOnly &&
        selection === original &&
        original.scope === target.scope &&
        original.key === choice.key
      const readSkills: ReadSelectedSkills = async (signal, reconnecting) => {
        signal.throwIfAborted()
        if (!current() || !selectedId) throw new Error('专家选择已改变')
        const result = await read(target, signal, reconnecting)
        signal.throwIfAborted()
        if (!current() || view.state !== 'ready')
          throw new Error('专家选择已改变')
        if (result === 'unsupported') {
          selection = { ...original, tab: undefined }
          publish({
            ...view,
            selectedTab: undefined,
            overviewOnly: true,
            notice: '当前主机仅提供专家概览。',
          })
        } else if (result === 'stale') {
          // 换版或撤权立即撤下原内容，只核对目录，不自动选中替代版本。
          selection = undefined
          void load()
        } else return result
        throw new Error('原专家技能不可用')
      }
      return {
        expertId,
        expertRevision,
        selectedId,
        ...(presentation && { presentation }),
        readSkills,
        select(id: string | undefined) {
          if (!current() || view.state !== 'ready' || original.tab === id)
            return
          selection = { ...original, tab: id }
          publish({ ...view, selectedTab: id })
        },
      }
    },
    select(choice: AgentChoice) {
      if (view.state !== 'ready' || !scope || !view.choices.includes(choice))
        return
      if (view.selected === choice) return
      selection = { scope, key: choice.key }
      publish({
        ...view,
        selected: choice,
        selectedTab: undefined,
        notice: undefined,
      })
    },
    open(choice: AgentChoice, show: (id: BuiltinAgent) => boolean) {
      if (
        view.state !== 'ready' ||
        view.selected !== choice ||
        choice.kind !== 'builtin'
      )
        return
      if (show(choice.id)) close()
      else publish({ ...view, notice: '当前侧栏无法打开此入口。' })
    },
  }
}

const confirmationText = {
  enabled: '专家已启用，目录已核对。',
  disabled: '专家已禁用。',
  'enable-failed': '已允许发现，但专家暂不可用。请重试发现。',
  'setting-unconfirmed': '未确认专家设置，请刷新核对。',
  completed: '专家目录已核对',
  unconfirmed: '未确认重新发现，请刷新核对。',
  superseded: '发现批次已变更，已读取当前目录。',
}

function selectionNotice(lostSelection: boolean, result: AgentListSnapshot) {
  // 禁用当前所选专家必然使选择失效，仍须展示按原设置核对过的回执。
  if (result.confirmation === 'disabled') return confirmationText.disabled
  if (lostSelection) return '目录或身份已变更，请重新选择。'
  if (result.confirmation) return confirmationText[result.confirmation]
  if (result.discovery === 'failed' && result.directory.catalogRevision > 0)
    return '本次专家发现失败，仍显示上次验证的目录。'
}
