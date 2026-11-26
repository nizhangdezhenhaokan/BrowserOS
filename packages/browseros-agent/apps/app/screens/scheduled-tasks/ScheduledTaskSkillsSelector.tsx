import { Bot, ChevronDown, Puzzle, Workflow } from 'lucide-react'
import type { ComponentProps } from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { Skill } from '@/modules/skills/skills.api'
import { useSkillCatalog } from '@/modules/skills/use-skill-catalog'
import { useRecordedAutomationTasks } from '@/screens/skill-recorder/automation-tasks'
import {
  type ScheduledTaskTarget,
  scheduledTaskInput,
} from './scheduled-task-form'

const skillBadge =
  'shrink-0 rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300'

const automationBadge =
  'shrink-0 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300'

function automationOptionValue(task: {
  id: string
  automationSessionId: string
}) {
  return `automation:${task.id}:${task.automationSessionId}`
}

function SkillOptions({
  skills,
  emptyMessage,
}: {
  skills: Skill[]
  emptyMessage: string
}) {
  return (
    <DropdownMenuGroup aria-label="技能中心">
      <DropdownMenuLabel className="flex items-center gap-1 px-2 py-1 font-bold text-[10px] text-slate-400 tracking-wider">
        <Puzzle aria-hidden="true" className="size-3 text-blue-500" />
        技能中心
      </DropdownMenuLabel>
      {skills.length > 0 ? (
        <div className="mt-0.5 space-y-0.5">
          {skills.map((skill) => (
            <DropdownMenuRadioItem
              key={skill.id}
              value={`skill:${skill.id}`}
              disabled={!skill.enabled}
              className="cursor-pointer justify-between gap-2 rounded-lg px-2.5 py-1.5 text-slate-700 text-xs focus:bg-blue-50 focus:text-blue-700 dark:text-slate-200 dark:focus:bg-blue-950 dark:focus:text-blue-200 [&>span:first-child]:hidden"
            >
              <span className="min-w-0 break-words font-medium">
                {skill.name}
                {!skill.enabled && '（已停用）'}
              </span>
              <span className={skillBadge}>技能</span>
            </DropdownMenuRadioItem>
          ))}
        </div>
      ) : (
        <div
          role="status"
          className="px-2.5 py-2 text-slate-500 text-xs dark:text-slate-400"
        >
          {emptyMessage}
        </div>
      )}
    </DropdownMenuGroup>
  )
}

type Props = Pick<
  ComponentProps<typeof Button>,
  'id' | 'aria-describedby' | 'aria-invalid' | 'onBlur' | 'ref'
> & {
  active: boolean
  value: ScheduledTaskTarget | null
  onChange: (target: ScheduledTaskTarget) => void
}

export function ScheduledTaskSkillsSelector({
  active,
  value,
  onChange,
  ...buttonProps
}: Props) {
  const [open, setOpen] = useState(false)
  const { catalog, isResolvingServer } = useSkillCatalog(active)
  const automationTasks = useRecordedAutomationTasks()
  const skills = catalog.data?.skills ?? []
  const loading = isResolvingServer || (!catalog.data && catalog.isFetching)
  const error = catalog.error instanceof Error ? catalog.error.message : null
  const selectedSkillId = value?.kind === 'skill' ? value.id : undefined
  const selectedTask = value?.kind === 'automation' ? value.task : undefined
  const TriggerIcon = selectedTask ? Bot : selectedSkillId ? Puzzle : Workflow
  const selectedSkill = skills.find((skill) => skill.id === selectedSkillId)
  const selectedKey = selectedTask
    ? automationOptionValue(selectedTask)
    : selectedSkillId
      ? `skill:${selectedSkillId}`
      : ''
  const emptyMessage = loading
    ? '正在加载技能…'
    : error
      ? '技能暂不可用'
      : '暂无技能'

  function select(key: string) {
    if (key.startsWith('skill:')) {
      onChange({ kind: 'skill', id: key.slice('skill:'.length) })
      return
    }
    const task = automationTasks.find(
      (entry) => key === automationOptionValue(entry),
    )
    if (task) onChange({ kind: 'automation', task })
  }

  const trigger = (
    <Button
      {...buttonProps}
      type="button"
      variant="outline"
      className={`${scheduledTaskInput} justify-between`}
      aria-label="选择技能 / 自动化任务"
    >
      <span className="flex min-w-0 items-center gap-2 text-slate-700 dark:text-slate-200">
        <TriggerIcon
          aria-hidden="true"
          className={
            selectedTask
              ? 'size-4 shrink-0 text-emerald-500'
              : 'size-4 shrink-0 text-blue-500'
          }
        />
        <span className="truncate">
          {selectedTask?.name ??
            selectedSkill?.name ??
            selectedSkillId ??
            '请选择'}
          {selectedSkillId &&
            catalog.data &&
            !selectedSkill?.enabled &&
            '（不可用）'}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {selectedSkillId && <span className={skillBadge}>技能</span>}
        {selectedTask && <span className={automationBadge}>自动化</span>}
        <ChevronDown aria-hidden="true" className="size-3.5 text-slate-400" />
      </span>
    </Button>
  )

  return (
    <div className="space-y-2">
      <DropdownMenu open={open && active} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label="选择技能 / 自动化任务"
          className="max-h-[min(16rem,var(--radix-dropdown-menu-content-available-height))] w-[var(--radix-dropdown-menu-trigger-width)] rounded-xl border-slate-200 bg-white p-1.5 dark:border-slate-800 dark:bg-slate-900"
        >
          <DropdownMenuRadioGroup value={selectedKey} onValueChange={select}>
            <SkillOptions skills={skills} emptyMessage={emptyMessage} />
            <DropdownMenuSeparator className="mx-2 bg-slate-100 dark:bg-slate-800" />
            <DropdownMenuGroup aria-label="浏览器自动化中心">
              <DropdownMenuLabel className="flex items-center gap-1 px-2 py-1 font-bold text-[10px] text-slate-400 tracking-wider">
                <Bot aria-hidden="true" className="size-3 text-emerald-500" />
                浏览器自动化中心
              </DropdownMenuLabel>
              {automationTasks.map((task) => (
                <DropdownMenuRadioItem
                  key={task.id}
                  value={automationOptionValue(task)}
                  className="cursor-pointer justify-between gap-2 rounded-lg px-2.5 py-1.5 text-slate-700 text-xs focus:bg-emerald-50 focus:text-emerald-700 dark:text-slate-200 dark:focus:bg-emerald-950 dark:focus:text-emerald-200 [&>span:first-child]:hidden"
                >
                  <span
                    className="min-w-0 truncate font-medium"
                    title={task.name}
                  >
                    {task.name}
                  </span>
                  <span className={automationBadge}>自动化</span>
                </DropdownMenuRadioItem>
              ))}
              {!automationTasks.length && (
                <div
                  role="status"
                  className="px-2.5 py-2 text-slate-500 text-xs dark:text-slate-400"
                >
                  暂无已完成录制的任务
                </div>
              )}
            </DropdownMenuGroup>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {error && (
        <div
          className="flex items-center justify-between gap-2 text-destructive text-xs"
          role="alert"
        >
          <span>{error}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={catalog.isFetching}
            onClick={() => void catalog.refetch()}
          >
            重试
          </Button>
        </div>
      )}
    </div>
  )
}
