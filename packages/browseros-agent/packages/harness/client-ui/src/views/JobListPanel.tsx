import { isFinalJob, type JobRow } from '@browseros/harness-protocol/app/jobs'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createJobDirectory, type JobsWatch, jobKey } from '../store/jobs'
import { sameTask, type TaskLink } from '../store/task-directory'
import { JobDetailPanel, JobState, TaskTime } from './JobDetailPanel'
import {
  isTaskEscape,
  TaskCommand,
  TaskConnection,
  useTaskDirectory,
} from './TaskControls'

/** 提取 DeepSeek JobListAction 的相邻两档时长显示。以持久入队和结算时间计算。 */
export function jobDuration(row: JobRow, now: number) {
  const elapsedMs =
    (isFinalJob(row.status) ? Date.parse(row.updatedAt) : now) -
    Date.parse(row.createdAt)
  const total = Math.max(0, Math.floor(elapsedMs / 1000))
  const seconds = total % 60
  const minutes = Math.floor(total / 60) % 60
  const hours = Math.floor(total / 3600)
  if (hours > 0) return `${hours}小时${minutes}分`
  if (minutes > 0) return `${minutes}分${seconds}秒`
  return `${seconds}秒`
}
export function JobListPanel({
  watch,
  link,
  open,
}: {
  watch: JobsWatch
  link?: TaskLink | undefined
  open?: (link: TaskLink) => void
}) {
  const source = useMemo(createJobDirectory, [])
  const { view, offline, reconnect } = useTaskDirectory(source, watch, link)
  const [now, setNow] = useState(() => Date.now())
  const trigger = useRef<HTMLButtonElement | null>(null)
  const live = view.items.some((row) => !isFinalJob(row.status))
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  const revision = view.config?.submitRevision
  const detail = view.detail
  return (
    <section
      aria-label="原生后台任务"
      className="native-services task-directory"
      onKeyDown={(e) => {
        if (view.selected && isTaskEscape(e)) {
          e.preventDefault()
          void source.select(null)
          trigger.current?.focus()
        }
      }}
    >
      <header>
        <h2>后台任务</h2>
        <TaskConnection
          state={view.state}
          offline={offline}
          watching={view.watching}
          reconnect={reconnect}
          refresh={() => void source.refresh()}
        />
      </header>
      {view.config && (
        <TaskCommand
          source={source}
          key={view.identity}
          label="提交后台任务"
          form={revision ? { revision, choice: 'new-root' } : null}
        >
          {revision && (
            <p>每次提交都会新建独立的后台会话，只处理本次文本，不使用工具。</p>
          )}
        </TaskCommand>
      )}
      {view.state === 'ready' && !view.items.length && (
        <p>还没有可见的后台任务。</p>
      )}
      <div className="task-columns">
        <div className="task-rows">
          {view.items.map((row) => (
            <Button
              variant="outline"
              key={row.jobId}
              data-job={row.jobId}
              data-status={row.status}
              aria-pressed={sameTask(view.selected, jobKey(row))}
              onClick={(e) => {
                trigger.current = e.currentTarget
                void source.select(
                  sameTask(view.selected, jobKey(row)) ? null : jobKey(row),
                )
              }}
            >
              <span>
                {row.kind === 'agent' ? '文本' : '工作流'} ·{' '}
                {row.jobId.slice(0, 8)}
              </span>
              <JobState status={row.status} />
              <small>
                <TaskTime at={row.createdAt} /> · {jobDuration(row, now)}
              </small>
            </Button>
          ))}
          {view.more && (
            <Button
              disabled={view.state === 'loading'}
              variant="outline"
              onClick={() => void source.more()}
            >
              加载更多任务
            </Button>
          )}
        </div>
        {view.selected && (
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void source.select(null)
                trigger.current?.focus()
              }}
            >
              收起详情
            </Button>
            {detail ? (
              <JobDetailPanel
                key={detail.job.jobId}
                detail={detail}
                inspection={source.inspection()}
                {...(open &&
                  detail.job.workflowRunId && {
                    open: () => {
                      if (detail.job.workflowRunId)
                        open({
                          identity: view.identity,
                          target: {
                            threadId: detail.job.threadId,
                            id: detail.job.workflowRunId,
                          },
                        })
                    },
                  })}
                disabled={view.busy || !!view.pending}
                cancel={() => void source.cancel(jobKey(detail.job))}
              />
            ) : view.detailFailed ? (
              <p role="status">原任务详情不可用，请刷新核对。</p>
            ) : (
              <p>正在核对原任务…</p>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
