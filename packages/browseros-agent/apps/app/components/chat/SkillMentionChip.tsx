import type { SkillMention } from '@browseros/shared/skill-mentions'
import { Bot, Puzzle, X } from 'lucide-react'
import { Fragment } from 'react'
import { cn } from '@/lib/utils'

export function SkillMentionChip({
  name,
  automation = false,
  onRemove,
}: {
  name: string
  automation?: boolean
  onRemove?: () => void
}) {
  const Icon = automation ? Bot : Puzzle
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 align-baseline text-xs',
        automation
          ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
          : 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-200',
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate" title={name}>
        {name}
      </span>
      {onRemove && (
        <button
          type="button"
          className="shrink-0 cursor-pointer rounded-sm text-slate-500 hover:text-blue-700 focus-visible:outline-blue-500 dark:text-slate-300"
          aria-label={`移除${automation ? '自动化任务' : '技能'} ${name}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onRemove}
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      )}
    </span>
  )
}

export function SkillMentionText({
  text,
  mentions,
}: {
  text: string
  mentions: readonly SkillMention[]
}) {
  let cursor = 0
  return (
    <span className="wrap-anywhere whitespace-pre-wrap">
      {mentions.map(({ name, start, automationSessionId }) => {
        const before = text.slice(cursor, start)
        cursor = start + name.length
        return (
          <Fragment key={start}>
            {before}
            <SkillMentionChip name={name} automation={!!automationSessionId} />
          </Fragment>
        )
      })}
      {text.slice(cursor)}
    </span>
  )
}
