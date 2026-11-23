import type { SkillMention } from '@browseros/shared/skill-mentions'
import { Puzzle, X } from 'lucide-react'
import { Fragment } from 'react'

export function SkillMentionChip({
  name,
  onRemove,
}: {
  name: string
  onRemove?: () => void
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 align-baseline text-blue-700 text-xs dark:border-blue-900 dark:bg-blue-950 dark:text-blue-200">
      <Puzzle className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate" title={name}>
        {name}
      </span>
      {onRemove && (
        <button
          type="button"
          className="shrink-0 cursor-pointer rounded-sm text-slate-500 hover:text-blue-700 focus-visible:outline-blue-500 dark:text-slate-300"
          aria-label={`移除技能 ${name}`}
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
      {mentions.map(({ name, start }) => {
        const before = text.slice(cursor, start)
        cursor = start + name.length
        return (
          <Fragment key={start}>
            {before}
            <SkillMentionChip name={name} />
          </Fragment>
        )
      })}
      {text.slice(cursor)}
    </span>
  )
}
