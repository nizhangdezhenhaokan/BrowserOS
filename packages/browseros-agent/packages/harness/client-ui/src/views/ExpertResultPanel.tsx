/** 提取 DeepSeek ToolCallTree 的单项分发与 ToolRow 展开交互，来源见 vendor/deepseek-harness。 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import type { SlotComponent } from '@deepseek-ai/dsh-client-ui-slots'
import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { SlotRegistry } from '../slots/registry'
import { SlotErrorBoundary, SlotOutlet } from '../slots/SlotOutlet'
import type { SlotProps } from '../slots/slot-map'
import {
  EXPERT_RESULT_SCHEMA_VERSION,
  type ExpertResult,
  resultPresentation,
} from '../store/expert-result'
import { remoteStatus } from '../store/expert-task'
import type { ExpertResultSource } from '../store/expert-turn'

const name = 'sidebar.expert-result'

/** 仅由随包构建的 Client 模块提供。未固定目录版本时，在每次挂载时绑定已核验的原版本。 */
export interface ExpertRendererBinding {
  readonly pluginId: string
  readonly expertId: string
  readonly expertRevision?: string
  readonly key: string
  readonly schemaVersion: number
  readonly component: SlotComponent<SlotProps<typeof name>>
}
export interface ExpertResultRenderers {
  readonly registry: SlotRegistry
  readonly bindings: readonly ExpertRendererBinding[]
  readonly onConflict: (error: unknown) => void
}

function GenericResult({ result }: SlotProps<typeof name>) {
  return (
    <div className="expert-result-generic">
      <MessageText text={result.text} />
    </div>
  )
}

function BoundResult({
  result,
  binding,
  registry,
  onConflict,
}: {
  result: ExpertResult
  binding: ExpertRendererBinding
} & Pick<ExpertResultRenderers, 'registry' | 'onConflict'>) {
  // 本次挂载独占绑定对象。即使其他插件预先占用了相同的 key、版本和专家，也无法接收数据。
  const bound = useMemo(
    () =>
      Object.freeze({
        ...result,
        target: Object.freeze({ ...result.target }),
      }),
    [result],
  )
  useLayoutEffect(() => {
    try {
      return registry.activate(binding.pluginId, (slots) => {
        slots.inject(
          {
            name,
            key: binding.key,
            schemaVersion: binding.schemaVersion,
            target: bound.target,
            component: binding.component,
          },
          onConflict,
        )
      })
    } catch (error) {
      onConflict(error)
    }
  }, [binding, bound, registry, onConflict])
  return (
    <SlotOutlet
      name={name}
      entryKey={binding.key}
      schemaVersion={bound.schemaVersion}
      registry={registry}
      ownerProps={{ result: bound }}
      fallback={<GenericResult result={result} />}
    />
  )
}

const idleSubscribe = () => () => {}
const unmanaged = () => undefined
function RenderResult({
  result,
  renderers,
}: {
  result: ExpertResult
  renderers: ExpertResultRenderers | undefined
}) {
  const presentation = resultPresentation(result)
  const dynamic = useSyncExternalStore(
    presentation?.subscribe ?? idleSubscribe,
    presentation?.getSnapshot ?? unmanaged,
  )
  if (!result.text) return <small>本次回执未附正文。</small>
  const generic = <GenericResult result={result} />
  if (!renderers || result.schemaVersion !== EXPERT_RESULT_SCHEMA_VERSION)
    return generic
  const bindings = dynamic?.renderers ?? renderers.bindings
  const { expertId, expertRevision } = result.target
  const candidates = bindings.filter(
    (item) =>
      item.expertId === expertId &&
      (item.expertRevision === undefined ||
        item.expertRevision === expertRevision),
  )
  const binding = candidates[0]
  if (
    !binding ||
    candidates.length !== 1 ||
    binding.schemaVersion !== result.schemaVersion ||
    bindings.some((item) => item !== binding && item.key === binding.key)
  )
    return generic
  return (
    <SlotErrorBoundary fallback={generic}>
      <BoundResult {...renderers} binding={binding} result={result} />
    </SlotErrorBoundary>
  )
}

const labels = { first: '首次回执', query: '远端查询', cancel: '取消回执' }

/** 最新核验值优先。切换历史回执仅替换当前正文，其他组件没有收到这条结果。 */
function Receipts({
  latest,
  results,
  renderers,
}: {
  latest: ExpertResult
  results: readonly ExpertResult[]
  renderers: ExpertResultRenderers | undefined
}) {
  const [open, setOpen] = useState(true)
  const [selected, select] = useState(latest.target.origin)
  const result =
    results.find((item) => item.target.origin === selected) ?? latest
  const { origin, version } = result.target
  const title =
    result.kind === 'message'
      ? '即时回复'
      : `${result === latest ? '远端任务' : '回执当时'} · ${remoteStatus[result.state][1]}`
  return (
    <section
      className="expert-result"
      aria-label="外部专家结果"
      data-result-origin={origin}
      data-result-version={version}
    >
      <DisclosureRow
        icon={
          <StateDot
            state={
              result.kind === 'message' ? 'done' : remoteStatus[result.state][0]
            }
          />
        }
        title={title}
        open={open}
        expandable
        expandOnRowClick
        keepContentWhenOpen
        collapsedContent={<Pill>外部专家</Pill>}
        onToggle={() => setOpen((v) => !v)}
      >
        {results.length > 1 && (
          <fieldset className="expert-result-choices" aria-label="切换回执">
            {results.map((item) => (
              <Button
                key={item.target.origin}
                variant="outline"
                size="sm"
                aria-pressed={item === result}
                onClick={() => select(item.target.origin)}
              >
                {labels[item.target.origin]}
              </Button>
            ))}
          </fieldset>
        )}
        <small>
          {result === latest && results.length > 1 ? '最新 · ' : ''}
          {labels[origin]} · 版本 {version}
        </small>
        <section
          key={origin}
          className="expert-task-result"
          aria-label="专家结果正文"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 纯文本正文可用键盘滚动。
          tabIndex={0}
        >
          <RenderResult result={result} renderers={renderers} />
        </section>
      </DisclosureRow>
    </section>
  )
}

export function ExpertResultPanel({
  source,
  renderers,
}: {
  source: ExpertResultSource
  renderers?: ExpertResultRenderers | undefined
}) {
  const results = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const latest = results?.[0]
  if (!results || !latest) return null
  // Task 的外层 key 由 Shell 绑定原会话和请求，这里只跟随专家与结果版本。
  return (
    <Receipts
      key={JSON.stringify(latest.target)}
      latest={latest}
      results={results}
      renderers={renderers}
    />
  )
}
