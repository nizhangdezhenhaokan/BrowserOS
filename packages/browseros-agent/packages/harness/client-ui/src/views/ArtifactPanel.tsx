import type { ArtifactRef } from '@browseros/harness-protocol/artifacts/reference'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { useState, useSyncExternalStore } from 'react'
import type { DiagnosticsSource } from '../store/diagnostics'
import { ExpertRiskConfirmation } from './ExpertRiskButton'

type Action = { trigger: HTMLButtonElement; kind: ArtifactRef['kind'] }
const messages = {
  creating: '正在生成完整导出…',
  expired: '产物已过期。需要时请重新确认导出。',
  unconfirmed: '导出结果未确认，不会自动重试。',
  failed: '未能验证完整文件，未交付下载。',
  saved: '已交给浏览器保存。已保存的文件由你管理。',
  aborted: '已停止交付，未保存部分文件。',
  full: '导出超出容量，未生成部分文件。',
}
export function ArtifactPanel({ source }: { source: DiagnosticsSource }) {
  const { grant, transfer } = useSyncExternalStore(
    source.subscribe,
    source.getSnapshot,
  )
  const [action, setAction] = useState<Action>()
  if (!grant || (!grant.diagnosticsExport && !grant.rolloutExport)) return null
  if (!grant.download) return <p>当前未获产物下载授权。</p>
  if (transfer?.phase === 'issued' || transfer?.phase === 'saving') {
    const { ref, received, phase } = transfer
    return (
      <section aria-label="下载受管产物">
        <p>
          {ref.kind === 'thread-rollout' ? '会话日志 JSONL' : '诊断 JSON'} ·{' '}
          {ref.byteLength} 字节 ·{' '}
          {new Date(ref.expiresAt).toLocaleTimeString('zh-CN')} 到期
        </p>
        {phase === 'issued' ? (
          <Button size="sm" onClick={() => void source.download()}>
            下载文件
          </Button>
        ) : (
          <progress
            aria-label="正在校验文件"
            value={received}
            max={ref.byteLength}
          />
        )}
        <Button variant="outline" size="sm" onClick={source.abort}>
          {phase === 'saving' ? '停止下载' : '放弃下载'}
        </Button>
      </section>
    )
  }
  const diagnostic = action?.kind === 'thread-diagnostics'
  return (
    <section aria-label="导出选项">
      {grant.diagnosticsExport && (
        <Button
          size="sm"
          variant="outline"
          disabled={transfer?.phase === 'creating'}
          onClick={(e) =>
            setAction({ kind: 'thread-diagnostics', trigger: e.currentTarget })
          }
        >
          导出诊断 JSON
        </Button>
      )}
      {grant.rolloutExport && (
        <Button
          size="sm"
          variant="outline"
          disabled={transfer?.phase === 'creating'}
          onClick={(e) =>
            setAction({ kind: 'thread-rollout', trigger: e.currentTarget })
          }
        >
          导出会话 JSONL
        </Button>
      )}
      {transfer && transfer.phase in messages && (
        <p role="status">{messages[transfer.phase as keyof typeof messages]}</p>
      )}
      {action && (
        <ExpertRiskConfirmation
          trigger={action.trigger}
          copy={{
            title: diagnostic ? '导出诊断' : '导出会话日志',
            description: diagnostic
              ? `将导出${grant.execution ? '本次执行' : '此会话'}当前保留窗口内的操作、状态、时间及关联标识，可能包含敏感信息。`
              : `将导出此会话从开始到序号 ${grant.throughSeq} 的公开事件，包括用户与助手正文。附件只保留引用，敏感内容也可能写入文件。`,
            acknowledgeLabel: '我了解导出范围，保存后由我管理本地文件',
            confirmLabel: '确认导出',
          }}
          cancel={() => setAction(undefined)}
          confirm={() => {
            setAction(undefined)
            void source.create(action.kind)
          }}
        />
      )}
    </section>
  )
}
