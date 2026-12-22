import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useSyncExternalStore } from 'react'
import type { SkillPanelSource } from '../store/skill'

export function SkillPanel({ source }: { source: SkillPanelSource }) {
  const { state, directory, selected, preview, reading } = useSyncExternalStore(
    source.subscribe,
    source.getSnapshot,
  )
  if (state === 'idle') return null
  return (
    <section aria-label="原生技能" aria-busy={state === 'loading'}>
      <header>
        <h3>原生技能</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={state === 'loading'}
          onClick={() => void source.refresh()}
        >
          刷新技能目录
        </Button>
      </header>
      <p>加载仅供阅读，不会执行技能或将内容加入对话。</p>
      {state === 'loading' && (
        <p>
          <StateDot state="ongoing" /> 正在核对技能目录…
        </p>
      )}
      {state === 'unavailable' && (
        <p role="status">技能目录不可用，请核对当前身份和授权。</p>
      )}
      {directory && (
        <small>
          目录 v{directory.catalogRevision} · {directory.items.length} 项
        </small>
      )}
      {directory?.items.map((item) => (
        <article key={item.skillId} data-skill={item.skillId}>
          <header>
            <strong>{item.name}</strong>
            {item.modelDisabled && <Pill>禁止模型调用</Pill>}
            {item.readable ? (
              selected === item && preview !== 'failed' ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={source.closePreview}
                >
                  收起正文
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={reading}
                  onClick={() => void source.load(item)}
                >
                  {selected === item ? '重新加载' : '加载技能'}
                </Button>
              )
            ) : (
              <Pill>仅目录</Pill>
            )}
          </header>
          <small title={item.revision}>
            {item.skillId} · 版本 {item.revision.slice(0, 12)}
          </small>
          {item.description && <p>{item.description}</p>}
          {selected === item &&
            preview &&
            (preview === 'failed' ? (
              <p role="status">无法核对原文件或读取授权。请刷新目录。</p>
            ) : preview === 'loading' ? (
              <p role="status">正在核对原版本…</p>
            ) : (
              <div className="native-skill-text">
                <MessageText text={preview.body || '（正文为空）'} />
                {preview.truncated && <p>正文过长，仅显示部分内容。</p>}
              </div>
            ))}
        </article>
      ))}
    </section>
  )
}
