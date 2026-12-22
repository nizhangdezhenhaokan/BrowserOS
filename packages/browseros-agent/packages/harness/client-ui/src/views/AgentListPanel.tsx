/** 提取 DeepSeek PresetMenu 的显式选择和选中态。MIT 来源见 vendor/deepseek-harness。 */
import type { BuiltinAgent } from '@browseros/harness-protocol/app/agent'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { useMemo, useSyncExternalStore } from 'react'
import {
  type AgentChoice,
  type AgentDiscoveryActions,
  createAgentList,
  type WatchAgentList,
} from '../store/agent-list'
import type { ExpertTabSelection } from '../store/expert-tabs'
import type { ExpertTextTarget } from '../store/expert-turn'
import { ExpertSettingsPanel } from './ExpertSettingsPanel'
import { ExpertTabs } from './ExpertTabs'
import { ExpertTextComposer } from './ExpertTextComposer'

const builtin = {
  orchestrator: {
    name: '网页摘要',
    description: '选择网页并授权，主智能体会在你批准后委派浏览器读取页面。',
  },
  'native-workspace-read': {
    name: '工作区读取',
    description: '选择工作区，输入文件相对路径后提交读取。',
  },
} satisfies Record<BuiltinAgent, { name: string; description: string }>

const discoveryText = {
  discovering: '正在发现专家…',
  failed: '本次专家发现失败',
}

function ChoiceGroup({
  kind,
  choices,
  selected,
  select,
}: {
  kind: AgentChoice['kind']
  choices: readonly AgentChoice[]
  selected: AgentChoice | undefined
  select: (choice: AgentChoice) => void
}) {
  const items = choices.filter((choice) => choice.kind === kind)
  if (!items.length) return null
  const label = kind === 'builtin' ? '内置' : 'A2A 专家'
  return (
    <fieldset className="agent-list-choices" aria-label={label}>
      <span>{label}</span>
      {items.map((item) => {
        const name =
          item.kind === 'builtin'
            ? builtin[item.id].name
            : item.expert.name || item.expert.expertId
        return (
          <Pill
            key={item.key}
            active={selected === item}
            title={
              item.kind === 'expert'
                ? `${name}（${item.expert.expertId}）`
                : name
            }
            aria-pressed={selected === item}
            aria-label={
              item.kind === 'expert'
                ? `A2A 专家 ${name}（${item.expert.expertId}）`
                : name
            }
            onClick={() => select(item)}
          >
            <bdi>{name}</bdi>
          </Pill>
        )
      })}
    </fieldset>
  )
}

/** 只在详情挂载时调整可见范围，长说明从开头阅读。键盘焦点仍在原选项。 */
function revealDetail(element: HTMLDivElement | null) {
  const body = element?.parentElement
  if (!body || !element?.scrollIntoView) return
  if (element.offsetHeight <= body.clientHeight) {
    element.scrollIntoView({ block: 'nearest' })
    return
  }
  body.scrollTop +=
    element.getBoundingClientRect().top - body.getBoundingClientRect().top
  const target = element.querySelector('button') ?? body
  target.scrollIntoView({ block: 'nearest' })
}

function Details({
  choice,
  open,
  tabs,
  textTarget,
  close,
}: {
  choice: AgentChoice
  open: () => void
  tabs: ExpertTabSelection | undefined
  textTarget: ExpertTextTarget | undefined
  close: () => void
}) {
  if (choice.kind === 'builtin') {
    const { name, description } = builtin[choice.id]
    return (
      <div className="agent-list-detail" ref={revealDetail}>
        <MessageText text={description} />
        <Button variant="outline" size="sm" onClick={open}>
          打开{name}
        </Button>
      </div>
    )
  }
  const { expert } = choice
  const overview = (
    <div className="expert-overview">
      {textTarget && (
        <ExpertTextComposer target={textTarget} onSubmitted={close} />
      )}
      <MessageText text={expert.description || '暂无能力说明'} />
      {!!expert.skillNames.length && (
        <MessageText text={`技能 · ${expert.skillNames.join('、')}`} />
      )}
      <span>
        {expert.protocolBinding} ·{' '}
        {expert.streaming ? '支持流式响应' : '非流式响应'}
      </span>
    </div>
  )
  return (
    <div className="agent-list-detail" ref={revealDetail}>
      <strong>
        <bdi>{expert.name || expert.expertId}</bdi>
      </strong>
      <span>A2A 专家 ID · {expert.expertId}</span>
      {tabs ? <ExpertTabs {...tabs}>{overview}</ExpertTabs> : overview}
    </div>
  )
}

/** 内置入口展开页脚。专家输入由 Shell 单独核权，外部 Card 始终作为文本。 */
export function AgentListPanel({
  read,
  actions,
  onOpen,
}: {
  read: WatchAgentList
  actions?: AgentDiscoveryActions
  onOpen: (id: BuiltinAgent) => boolean
}) {
  const source = useMemo(() => createAgentList(read, actions), [read, actions])
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const loading = view.state === 'loading' || view.state === 'reconnecting'
  const discovering = view.state === 'ready' && view.discovery === 'discovering'
  const selected = view.state === 'ready' ? view.selected : undefined
  const selectedId = view.state === 'ready' ? view.selectedTab : undefined
  const tabs = useMemo(
    () => selected && source.expertTabs(selected, selectedId),
    [source, selected, selectedId],
  )
  const textTarget = useMemo(
    () =>
      selected && !selectedId && !discovering
        ? source.expertTextTarget(selected)
        : undefined,
    [selected, selectedId, discovering, source],
  )
  const details = selected && (
    <Details
      key={selected.key}
      choice={selected}
      textTarget={textTarget}
      close={source.close}
      tabs={
        view.state === 'ready' && !view.overviewOnly && !discovering
          ? tabs
          : undefined
      }
      open={() => source.open(selected, onOpen)}
    />
  )
  return (
    <section
      className="harness-agent-list"
      aria-label="智能体与专家目录"
      onKeyDown={(event) => {
        if (
          view.state === 'closed' ||
          event.key !== 'Escape' ||
          !event.currentTarget.contains(event.target as Node) ||
          event.nativeEvent.isComposing
        )
          return
        event.preventDefault()
        event.stopPropagation()
        source.close()
        event.currentTarget
          .querySelector<HTMLElement>('[data-disclosure-row]')
          ?.focus({ preventScroll: true })
      }}
    >
      <DisclosureRow
        icon={<span className="browser-turn-chevron" aria-hidden="true" />}
        title="智能体与专家"
        open={view.state !== 'closed'}
        expandable
        expandOnRowClick
        onToggle={source.toggle}
      >
        <div
          className="agent-list-body"
          aria-busy={loading || (view.state === 'ready' && !!view.submitting)}
        >
          <div className="agent-list-toolbar">
            <span role="status">
              {view.state === 'loading' && '正在读取目录…'}
              {view.state === 'reconnecting' && '正在重新连接目录…'}
              {view.state === 'unavailable' && '暂时无法读取目录'}
              {view.state === 'unsupported' && '当前主机未提供目录'}
              {view.state === 'ready' &&
                (view.notice ??
                  (view.discovery && discoveryText[view.discovery]) ??
                  (view.choices.length
                    ? '选择一项查看能力'
                    : '当前没有可用的智能体或专家'))}
            </span>
            {actions && view.state === 'ready' && view.discoveryId && (
              <Button
                size="sm"
                variant="outline"
                disabled={discovering}
                onClick={() => source.rediscover(view)}
                title="从当前已授权的服务重新读取专家信息"
              >
                {view.discovery === 'failed' ? '重试发现' : '重新发现专家'}
              </Button>
            )}
            {actions?.settings &&
              view.state === 'ready' &&
              view.discoveryId && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="管理专家"
                  aria-expanded={view.settings !== undefined}
                  disabled={view.submitting}
                  onClick={() => source.manage(view)}
                >
                  {view.settings !== undefined ? '收起管理' : '管理专家'}
                </Button>
              )}
            <Button
              size="sm"
              variant="ghost"
              disabled={loading || discovering}
              onClick={source.refresh}
              aria-label="刷新智能体与专家目录"
            >
              {view.state === 'unavailable' ? '重试' : '刷新'}
            </Button>
          </div>
          {view.state === 'ready' && (
            <>
              {view.settings !== undefined && (
                <ExpertSettingsPanel
                  key={view.discoveryId}
                  items={view.settings}
                  choices={view.choices}
                  busy={!!view.submitting}
                  discovering={discovering}
                  registrations={view.registrations}
                  removal={view.removal}
                  configChange={view.configChange}
                  configCandidates={view.configCandidates}
                  changeConfig={(item, candidate) =>
                    source.changeConfig(view, item, candidate)
                  }
                  checkConfigChange={(release) =>
                    source.checkConfigChange(view, release)
                  }
                  remove={(item, registration) =>
                    source.remove(view, item, registration)
                  }
                  check={(release) => source.checkRemoval(view, release)}
                  change={(item) => source.changeSetting(view, item)}
                />
              )}
              <ChoiceGroup
                kind="builtin"
                choices={view.choices}
                selected={selected}
                select={source.select}
              />
              {selected?.kind === 'builtin' && details}
              <ChoiceGroup
                kind="expert"
                choices={view.choices}
                selected={selected}
                select={source.select}
              />
              {selected?.kind === 'expert' && details}
            </>
          )}
        </div>
      </DisclosureRow>
    </section>
  )
}
