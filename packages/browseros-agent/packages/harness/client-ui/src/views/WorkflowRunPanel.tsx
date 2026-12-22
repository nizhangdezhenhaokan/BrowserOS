import type {
  WorkflowChoice,
  WorkflowDetail,
} from '@browseros/harness-protocol/app/workflow'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { useMemo, useRef, useState } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import type { InspectionReader } from '../store/diagnostics'
import { sameTask, type TaskLink } from '../store/task-directory'
import {
  createWorkflowDirectory,
  type WorkflowWatch,
  workflowKey,
} from '../store/workflow-run'
import { JobState, TaskTime } from './JobDetailPanel'
import {
  isTaskEscape,
  TaskCommand,
  TaskConnection,
  TaskRiskButton,
  useTaskDirectory,
} from './TaskControls'
import { WorkflowNodeRow } from './WorkflowNodeRow'

const names: Record<WorkflowChoice, string> = {
  summary: '提炼摘要',
  measure: '统计文本长度',
  review: '摘要与复核',
  'summary-measure': '摘要后统计',
  'measure-report': '统计后解读',
  conditional: '按判断统计',
  'queued-summary': '排队提炼摘要',
  'queued-review': '排队摘要与复核',
}
const steps: Record<WorkflowChoice, string> = {
  summary: 'Agent 直接概括输入文本。',
  measure: '本地统计字符数，不调用模型。',
  review: '第二个 Agent 读取首个节点已保存的摘要并复核。',
  'summary-measure': '统计首个 Agent 已保存的摘要长度。',
  'measure-report': '先在本地统计长度，再由 Agent 解读统计结果。',
  conditional: '仅当 Agent 输出“处理”时，统计该输出的字符数。',
  'queued-summary': '先创建父任务，出队后启动单个 Agent。',
  'queued-review': '先创建父任务，出队后依次进行摘要与复核。',
}
function Detail({
  inspection,
  detail,
  open,
  cancel,
  disabled,
}: {
  inspection?: InspectionReader | undefined
  detail: WorkflowDetail
  open: () => void
  cancel: () => void
  disabled: boolean
}) {
  const { run, nodes, canCancel, cancelRequested } = detail
  return (
    <article
      data-workflow-detail={run.workflowRunId}
      data-status={run.status}
      aria-label="工作流详情"
    >
      <header>
        <strong>{names[run.workflowId]}</strong>
        <JobState status={run.status} />
        {canCancel && (
          <TaskRiskButton
            kind="工作流"
            disabled={disabled}
            onConfirm={cancel}
          />
        )}
      </header>
      <p>运行 {run.workflowRunId}</p>
      <p>
        定义 {run.workflowId} · 版本 {run.revision}
      </p>
      {run.parentJobId ? (
        <Button size="sm" variant="outline" onClick={open}>
          查看父任务
        </Button>
      ) : (
        <p>直接运行</p>
      )}
      {cancelRequested && <p>已记录取消请求，运行及各节点分别结算。</p>}
      <SlotErrorBoundary fallback={<p>节点详情暂时无法显示。</p>}>
        <ol>
          {nodes.map((node, index) => (
            <WorkflowNodeRow
              inspection={inspection}
              key={node.nodeId}
              node={node}
              order={index + 1}
            />
          ))}
        </ol>
      </SlotErrorBoundary>
    </article>
  )
}
export function WorkflowRunPanel({
  watch,
  link,
  open,
}: {
  watch: WorkflowWatch
  link?: TaskLink | undefined
  open: (link: TaskLink) => void
}) {
  const source = useMemo(createWorkflowDirectory, [])
  const { view, offline, reconnect } = useTaskDirectory(source, watch, link)
  const [selection, pick] = useState<{
    identity: string
    revision: string
    choice: WorkflowChoice
  }>()
  const trigger = useRef<HTMLButtonElement | null>(null)
  const { config, detail, parent } = view
  const revision = config?.submitRevision
  const choices = config?.choices ?? []
  const choice =
    selection &&
    selection.identity === view.identity &&
    selection.revision === revision &&
    choices.includes(selection.choice)
      ? selection.choice
      : choices[0]
  function collapse() {
    void source.select(null)
    trigger.current?.focus()
  }
  function go(threadId: string, id: string) {
    open({ identity: view.identity, target: { threadId, id } })
  }
  return (
    <section
      aria-label="原生工作流"
      className="native-services task-directory"
      onKeyDown={(e) => {
        if (view.selected && isTaskEscape(e)) {
          e.preventDefault()
          collapse()
        }
      }}
    >
      <header>
        <h2>工作流</h2>
        <TaskConnection
          state={view.state}
          offline={offline}
          watching={view.watching}
          reconnect={reconnect}
          refresh={() => void source.refresh()}
        />
      </header>
      {config && (
        <TaskCommand
          key={view.identity}
          source={source}
          label="启动工作流"
          form={revision && choice ? { revision, choice } : null}
        >
          {choice && revision && (
            <>
              <label>
                选择定义
                <select
                  value={choice}
                  aria-label="选择工作流定义"
                  disabled={view.busy || !!view.pending}
                  onChange={(e) => {
                    const next = choices.find(
                      (v) => v === e.currentTarget.value,
                    )
                    if (next)
                      pick({ identity: view.identity, revision, choice: next })
                  }}
                >
                  {choices.map((id) => (
                    <option key={id} value={id}>
                      {names[id]}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                {steps[choice]} · 版本 {revision.slice(0, 10)}
              </p>
            </>
          )}
        </TaskCommand>
      )}
      {parent && (
        <Button
          variant="outline"
          onClick={() => go(parent.threadId, parent.id)}
        >
          查看新建父任务
        </Button>
      )}
      {view.state === 'ready' && !view.items.length && (
        <p>还没有可见的工作流。</p>
      )}
      <div className="task-columns">
        <div className="task-rows">
          {view.items.map((row) => (
            <Button
              key={row.workflowRunId}
              variant="outline"
              data-workflow={row.workflowRunId}
              data-status={row.status}
              aria-pressed={sameTask(view.selected, workflowKey(row))}
              onClick={(e) => {
                trigger.current = e.currentTarget
                void source.select(
                  sameTask(view.selected, workflowKey(row))
                    ? null
                    : workflowKey(row),
                )
              }}
            >
              <span>
                {names[row.workflowId]} · {row.workflowRunId.slice(0, 8)}
              </span>
              <JobState status={row.status} />
              <small>
                <TaskTime at={row.createdAt} /> ·{' '}
                {row.parentJobId ? '父任务' : '直接运行'}
              </small>
            </Button>
          ))}
          {view.more && (
            <Button
              variant="outline"
              disabled={view.state === 'loading'}
              onClick={() => void source.more()}
            >
              加载更多工作流
            </Button>
          )}
        </div>
        {view.selected && (
          <div>
            <Button size="sm" variant="outline" onClick={collapse}>
              收起详情
            </Button>
            {detail ? (
              <Detail
                key={detail.run.workflowRunId}
                detail={detail}
                inspection={source.inspection()}
                open={() => {
                  if (detail.run.parentJobId)
                    go(detail.run.threadId, detail.run.parentJobId)
                }}
                cancel={() => void source.cancel(workflowKey(detail.run))}
                disabled={view.busy || !!view.pending}
              />
            ) : view.detailFailed ? (
              <p role="status">原运行或节点不可用，请刷新核对。</p>
            ) : (
              <p>正在核对原运行…</p>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
