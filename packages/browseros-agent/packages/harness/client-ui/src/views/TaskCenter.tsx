import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { useState } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import type { TaskLink } from '../store/task-directory'
import type { TaskCenterWatch } from '../store/workflow-run'
import { JobListPanel } from './JobListPanel'
import { WorkflowRunPanel } from './WorkflowRunPanel'

export function TaskCenter({ watch }: { watch: TaskCenterWatch }) {
  const [{ tab, link }, show] = useState<{
    tab: 'jobs' | 'workflow'
    link?: TaskLink
  }>({ tab: 'jobs' })
  return (
    <>
      <nav className="task-tabs" aria-label="任务中心">
        <Button
          size="sm"
          variant="outline"
          aria-pressed={tab === 'jobs'}
          onClick={() => {
            if (tab !== 'jobs') show({ tab: 'jobs' })
          }}
        >
          后台任务
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={tab === 'workflow'}
          onClick={() => {
            if (tab !== 'workflow') show({ tab: 'workflow' })
          }}
        >
          工作流
        </Button>
      </nav>
      <SlotErrorBoundary key={tab} fallback={<p>当前任务目录暂时无法显示。</p>}>
        {tab === 'jobs' ? (
          <JobListPanel
            watch={watch.jobs}
            link={link}
            open={(target) => show({ tab: 'workflow', link: target })}
          />
        ) : (
          <WorkflowRunPanel
            watch={watch.workflow}
            link={link}
            open={(target) => show({ tab: 'jobs', link: target })}
          />
        )}
      </SlotErrorBoundary>
    </>
  )
}
