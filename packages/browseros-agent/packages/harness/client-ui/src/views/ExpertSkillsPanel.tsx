import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { useMemo, useState, useSyncExternalStore } from 'react'
import type { SlotProps } from '../slots/slot-map'
import { createExpertSkills, type ExpertSkills } from '../store/expert-tabs'

const messages = {
  loading: '正在读取技能…',
  reconnecting: '正在重新连接专家目录…',
  unavailable: '暂时无法读取技能。',
}

// 同版 Card 允许同名技能和重复标签，远端 ID 不进入展示层。
function keyed<T>(items: readonly T[], label: (item: T) => string) {
  const counts = new Map<string, number>()
  return items.map((item) => {
    const text = label(item)
    const count = counts.get(text) ?? 0
    counts.set(text, count + 1)
    return { key: `${count}/${text}`, item }
  })
}

// Agent Card 只提供纯文本。技能和标签都没有调用或跳转行为。
function Skills({ items }: { items: ExpertSkills }) {
  if (!items.length) return <MessageText text="当前专家暂无技能说明。" />
  return (
    <ul className="expert-skills">
      {keyed(items, (skill) => skill.name).map(
        ({ key, item: { name, description, tags } }) => (
          <li key={key}>
            <strong>
              <bdi>{name || '未命名技能'}</bdi>
            </strong>
            <MessageText text={description || '暂无说明'} />
            {tags.length > 0 && (
              <div className="expert-skill-tags">
                {keyed(tags, (tag) => tag).map(({ key: tagKey, item: tag }) => (
                  <Pill key={tagKey}>
                    <bdi>{tag}</bdi>
                  </Pill>
                ))}
              </div>
            )}
          </li>
        ),
      )}
    </ul>
  )
}

export function ExpertSkillsPanel({
  readSkills,
  expertRevision,
}: SlotProps<'sidebar.expert-tabs'>) {
  const source = useMemo(() => createExpertSkills(readSkills), [readSkills])
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const [showVersion, toggle] = useState(false)
  const busy = view === 'loading' || view === 'reconnecting'
  return (
    <div className="expert-skills-panel" aria-busy={busy}>
      <div className="expert-skills-toolbar">
        <span role="status">
          {typeof view === 'string'
            ? messages[view]
            : `共 ${view.length} 项技能`}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          aria-label="刷新专家技能"
          onClick={source.refresh}
        >
          {view === 'unavailable' ? '重试' : '刷新'}
        </Button>
      </div>
      {typeof view !== 'string' && (
        <>
          <Skills items={view} />
          <DisclosureRow
            icon={<span className="browser-turn-chevron" aria-hidden="true" />}
            title="专家版本"
            open={showVersion}
            expandable
            expandOnRowClick
            onToggle={() => toggle((value) => !value)}
          >
            <MessageText text={expertRevision} />
          </DisclosureRow>
        </>
      )}
    </div>
  )
}
