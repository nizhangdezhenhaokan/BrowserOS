import { ChevronDown, Puzzle, Workflow } from 'lucide-react'
import type { ComponentProps } from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { Skill } from '@/modules/skills/skills.api'
import { scheduledTaskInput } from './scheduled-task-form'
import { useScheduledTaskSkills } from './scheduled-task-skills'

const skillBadge =
  'shrink-0 rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300'

function SingleSkillOptions({
  skills,
  selectedId,
  emptyMessage,
  onSelect,
}: {
  skills: Skill[]
  selectedId: string
  emptyMessage: string
  onSelect: (id: string) => void
}) {
  return (
    <>
      <DropdownMenuLabel className="flex items-center gap-1 px-2 py-1 font-bold text-[10px] text-slate-400 tracking-wider">
        <Puzzle aria-hidden="true" className="size-3 text-blue-500" />
        技能中心
      </DropdownMenuLabel>
      {skills.length > 0 ? (
        <DropdownMenuRadioGroup
          aria-label="技能中心"
          value={selectedId}
          onValueChange={onSelect}
          className="mt-0.5 space-y-0.5"
        >
          {skills.map((skill) => (
            <DropdownMenuRadioItem
              key={skill.id}
              value={skill.id}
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
        </DropdownMenuRadioGroup>
      ) : (
        <div
          role="status"
          className="px-2.5 py-2 text-slate-500 text-xs dark:text-slate-400"
        >
          {emptyMessage}
        </div>
      )}
    </>
  )
}

type Props = Pick<
  ComponentProps<typeof Button>,
  'id' | 'aria-describedby' | 'aria-invalid' | 'onBlur' | 'ref'
> & {
  active: boolean
  value: string[]
  onChange: (ids: string[]) => void
}

export function ScheduledTaskSkillsSelector({
  active,
  value,
  onChange,
  ...buttonProps
}: Props) {
  const [open, setOpen] = useState(false)
  const { catalog, isResolvingServer } = useScheduledTaskSkills(active)
  const skills = catalog.data?.skills ?? []
  const loading = isResolvingServer || (!catalog.data && catalog.isFetching)
  const error = catalog.error instanceof Error ? catalog.error.message : null
  const hasSelectedSkill = value.length > 0
  const TriggerIcon = hasSelectedSkill ? Puzzle : Workflow
  const selectedSkill = skills.find((skill) => skill.id === value[0])
  const emptyMessage = loading
    ? '正在加载技能…'
    : error
      ? '技能暂不可用'
      : '暂无技能'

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
          className="size-4 shrink-0 text-blue-500"
        />
        <span className="truncate">
          {selectedSkill?.name ?? value[0] ?? '请选择'}
          {hasSelectedSkill &&
            catalog.data &&
            !selectedSkill?.enabled &&
            '（不可用）'}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {hasSelectedSkill && <span className={skillBadge}>技能</span>}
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
          <SingleSkillOptions
            skills={skills}
            selectedId={value[0] ?? ''}
            emptyMessage={emptyMessage}
            onSelect={(id) => onChange([id])}
          />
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
