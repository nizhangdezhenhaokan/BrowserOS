import type {
  DiagnosticOperation,
  DiagnosticsReadResult,
} from '@browseros/harness-protocol/app/diagnostics'
import type {
  ContextCategory,
  ContextReadResult,
  InspectionTarget,
} from '@browseros/harness-protocol/app/inspection'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import { createDiagnostics, type InspectionReader } from '../store/diagnostics'
import { ArtifactPanel } from './ArtifactPanel'
import { failures } from './FailureCategory'

const categories: Record<ContextCategory, string> = {
  events: '会话事件',
  'model-response': '模型响应',
  'tool-invocation': '工具记录',
  'platform-instruction': '平台指令',
  'agent-definition': 'Agent 定义',
  skill: '技能',
  resource: '资源',
  'runtime-fact': '运行事实',
  'tool-definition': '工具定义',
  compaction: '压缩检查点',
}
const operations: Record<DiagnosticOperation, string> = {
  'host/start': '主机启动',
  'host/shutdown': '主机停止',
  'turn/admit': '任务接纳',
  'turn/execute': '执行',
  'turn/cancel': '取消',
  'turn/commit': '执行提交',
  'context/assemble': '上下文组装',
  'context/compact': '压缩',
  'model/prepare': '模型准备',
  'model/request': '模型请求',
  'tool/prepare': '工具准备',
  'tool/policy': '工具策略',
  'tool/approval': '工具审批',
  'tool/dispatch': '工具派发',
  'tool/commit': '工具结算',
  'native/request': '原生请求',
  'remote/wait': '远端等待',
  'events/deliver': '事件交付',
  'persistence/read': '持久读取',
  'persistence/write': '持久写入',
  'observer/export': '观测导出',
}
const empty = {
  expired: '原观察记录已过期。',
  'not-retained': '记录未保留或已被移出窗口。',
  'previous-host': '原执行来自上一代 Host，当前没有保留记录。',
}
/** 同一毫秒内可能出现完全相同的记录。仅按相同内容的出现次数区分。 */
function keyed<T>(values: readonly T[]) {
  const seen = new Map<string, number>()
  return values.map((value) => {
    const identity = JSON.stringify(value)
    const ordinal = (seen.get(identity) ?? 0) + 1
    seen.set(identity, ordinal)
    return { key: `${identity}:${ordinal}`, value }
  })
}
function Recent({ result }: { result: DiagnosticsReadResult }) {
  return (
    <section aria-label="诊断保留窗口">
      <strong>当前保留窗口 · {result.entries.length} 条</strong>
      <p>
        窗口内另有 {result.omittedInWindow} 条未显示。观察记录不代表执行终态。
      </p>
      {!result.entries.length && (
        <p>
          {result.unavailable
            ? empty[result.unavailable]
            : '暂无记录，不能据此判断任务是否执行。'}
        </p>
      )}
      <ol>
        {keyed(result.entries).map(({ key, value: entry }) => (
          <li key={key}>
            <b>{operations[entry.operation]}</b> · {entry.state ?? entry.level}
            {entry.failed && (
              <Pill>
                {operations[entry.operation]}异常
                {entry.failure && ` · ${failures[entry.failure]}`}
              </Pill>
            )}
            <small>
              {new Date(entry.observedAt).toLocaleString('zh-CN')} ·{' '}
              {entry.operation}
            </small>
            {entry.turnId && (
              <small>
                执行 <bdi>{entry.turnId}</bdi>
              </small>
            )}
            {entry.event && (
              <small>
                事件 {entry.event.seq} · <bdi>{entry.event.eventId}</bdi>
              </small>
            )}
            {entry.model && (
              <small>
                请求 <bdi>{entry.model.modelRequestId}</bdi> · 尝试{' '}
                {entry.model.attempt}
              </small>
            )}
            {entry.invocationId && (
              <small>
                调用 <bdi>{entry.invocationId}</bdi>
              </small>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
function Context({ value }: { value: ContextReadResult }) {
  const { latestAttempt: a, compactions, checkpoints, hasEarlier } = value
  const facts = a?.evidence
  return (
    <section aria-label="上下文来源">
      <strong>上下文 · 快照 {value.throughSeq}</strong>
      <p>最新持久序号 {value.latestThroughSeq}</p>
      {a ? (
        <>
          <small>
            最近可核对请求 <bdi>{a.modelRequestId}</bdi> · 第 {a.attempt} 次尝试
          </small>
          {facts ? (
            <>
              <p>
                组装水位 {facts.throughSeq} · 投影 v{facts.projectorVersion} ·{' '}
                {facts.inputBytes} 字节
              </p>
              <p>来源引用次数</p>
              <div>
                {facts.sources.map((s) => (
                  <Pill key={s.type}>
                    {categories[s.type]} {s.count}
                  </Pill>
                ))}
              </div>
            </>
          ) : (
            <p>原记录缺少组装证据，来源不可核验。</p>
          )}
          <p>
            输入估算 {facts?.estimatedTokens ?? '未知'} · 上界{' '}
            {a.upperBoundTokens ?? '未知'} Token
          </p>
          <p>
            实际用量 · 输入 {a.usage?.inputTokens ?? '未知'} · 输出{' '}
            {a.usage?.outputTokens ?? '未知'} Token
          </p>
        </>
      ) : (
        <p>此范围没有可核验的模型组装记录。</p>
      )}
      {keyed(checkpoints).map(({ key, value: point }) => (
        <small key={key}>
          内部压缩检查点 · 来源水位 {point.sourceThroughSeq} · 投影 v
          {point.projectorVersion}
        </small>
      ))}
      {compactions.map(
        ({ itemId, fromSeq, throughSeq, projectorVersion, summary }) => (
          <details key={itemId}>
            <summary>
              公开压缩记录 {fromSeq}–{throughSeq} · v{projectorVersion}
            </summary>
            <MessageText text={summary || '暂无可显示的公开说明。'} />
          </details>
        ),
      )}
      {hasEarlier && <small>仅列出最近的压缩记录。</small>}
    </section>
  )
}
type Props = { reader?: InspectionReader | undefined; target: InspectionTarget }
function Inspector({
  reader,
  target,
}: {
  reader: InspectionReader
  target: InspectionTarget
}) {
  const { threadId, throughSeq, execution } = target
  const turnId = execution?.turnId,
    acceptedSeq = execution?.acceptedSeq
  const source = useMemo(
    () =>
      createDiagnostics(reader, {
        threadId,
        ...(throughSeq !== undefined && { throughSeq }),
        ...(turnId && acceptedSeq && { execution: { turnId, acceptedSeq } }),
      }),
    [reader, threadId, throughSeq, turnId, acceptedSeq],
  )
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot)
  useEffect(() => source.close, [source])
  const { grant, transfer } = view
  const label = turnId ? '执行诊断与上下文' : '会话诊断与导出'
  return (
    <DisclosureRow
      title={label}
      className="harness-inspection"
      icon={<span aria-hidden="true">›</span>}
      expandable
      expandOnRowClick
      open={view.state !== 'closed'}
      onToggle={source.toggle}
    >
      <section
        data-inspection={turnId ? 'execution' : 'thread'}
        aria-label={label}
        aria-busy={view.state === 'loading'}
      >
        {view.state === 'loading' && <p role="status">正在核对授权…</p>}
        {view.state === 'offline' && (
          <p role="alert">连接已关闭，请重新展开核对。导出和下载不会重试。</p>
        )}
        {view.message && <p role="alert">{view.message}</p>}
        {grant && (
          <>
            <Pill>
              <StateDot state="done" />
              {turnId ? '原执行' : '原会话'} · 水位 {grant.throughSeq}
            </Pill>
            <small>
              <bdi>{turnId ?? threadId}</bdi>
            </small>
            <ArtifactPanel source={source} />
            {view.context ? (
              <Context value={view.context} />
            ) : (
              <p>未授权查看上下文。</p>
            )}
            {view.diagnostics ? (
              <Recent result={view.diagnostics} />
            ) : (
              <p>未授权查看诊断窗口。</p>
            )}
          </>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={
            view.state === 'loading' ||
            view.state === 'offline' ||
            transfer?.phase === 'creating' ||
            transfer?.phase === 'issued' ||
            transfer?.phase === 'saving'
          }
          onClick={() => void source.refresh()}
        >
          刷新诊断
        </Button>
      </section>
    </DisclosureRow>
  )
}
export function DiagnosticsPanel({ reader, target }: Props) {
  if (!reader) return null
  return (
    <SlotErrorBoundary
      key={JSON.stringify([
        target.threadId,
        target.throughSeq,
        target.execution?.turnId,
        target.execution?.acceptedSeq,
      ])}
      fallback={<span role="alert">诊断视图暂不可用。</span>}
    >
      <Inspector reader={reader} target={target} />
    </SlotErrorBoundary>
  )
}
