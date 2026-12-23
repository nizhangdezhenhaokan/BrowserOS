import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import {
  $createRangeSelectionFromDom,
  $createTextNode,
  $getNodeByKey,
  $isTextNode,
  $setSelection,
  HISTORY_PUSH_TAG,
  type NodeKey,
} from 'lexical'
import { Bot, Check, Puzzle } from 'lucide-react'
import { type KeyboardEvent, useEffect, useId, useState } from 'react'
import { PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { useSkillCatalog } from '@/modules/skills/use-skill-catalog'
import { $createSkillMention } from './SkillMentionNode'

export type AutomationMentionOption = {
  id: string
  name: string
  automationSessionId: string
}

type MentionOption = { id: string; name: string; automationSessionId?: string }

function optionKey(option: MentionOption) {
  return `${option.automationSessionId ? 'automation' : 'skill'}-${option.id}`
}

export function inlineSkillName(name: string): string {
  return name.trim().replace(/\s+/gu, ' ')
}

export function useSkillMentionMenu(
  selectedIds: readonly string[],
  enabled = true,
  side: 'top' | 'bottom' = 'bottom',
  automation?: {
    options: readonly AutomationMentionOption[]
    selectedIds: readonly string[]
  },
) {
  const [editor] = useLexicalComposerContext()
  const [slash, setSlash] = useState<{ key: NodeKey; offset: number } | null>(
    null,
  )
  const [activeIndex, setActiveIndex] = useState(0)
  const listId = useId()
  const open = enabled && slash !== null
  const { catalog, isResolvingServer } = useSkillCatalog(open)
  const skills = catalog.data?.skills ?? []
  const skillOptions = skills.filter(
    (skill) => skill.enabled && !selectedIds.includes(skill.id),
  )
  const automationOptions =
    automation?.options.filter(
      (task) => !automation.selectedIds.includes(task.id),
    ) ?? []
  const options: MentionOption[] = [...skillOptions, ...automationOptions]
  const activeOption = options[activeIndex] ?? options[0]
  const activeId = activeOption && optionKey(activeOption)
  const activeOptionId = open && activeId ? `${listId}-${activeId}` : undefined

  useEffect(() => {
    if (activeOptionId)
      document
        .getElementById(activeOptionId)
        ?.scrollIntoView({ block: 'nearest' })
  }, [activeOptionId])

  function close() {
    setSlash(null)
  }

  function insertOption(option: MentionOption) {
    if (!slash) return
    editor.update(
      () => {
        const node = $getNodeByKey(slash.key)
        if (!$isTextNode(node)) return
        const text = node.getTextContent()
        if (text[slash.offset] !== '/') return
        const before = text.slice(0, slash.offset)
        const after = text.slice(slash.offset + 1)
        const leadingSpace = /[\p{L}\p{N}_]$/u.test(before) ? ' ' : ''
        const trailingSpace = /^[\p{L}\p{N}_]/u.test(after) ? ' ' : ''
        const mention = $createSkillMention(
          option.id,
          inlineSkillName(option.name),
          option.automationSessionId,
        )
        if (before) {
          node.setTextContent(before + leadingSpace)
          node.insertAfter(mention)
        } else {
          node.replace(mention)
        }
        if (after) {
          const tail = $createTextNode(trailingSpace + after)
          mention.insertAfter(tail)
          tail.select(trailingSpace.length, trailingSpace.length)
        } else {
          mention.selectNext(0, 0)
        }
      },
      { tag: HISTORY_PUSH_TAG },
    )
    setSlash(null)
    editor.focus()
  }

  function handleMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!enabled || event.nativeEvent.isComposing || editor.isComposing())
      return
    if (
      event.key === '/' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      setSlash(null)
      editor.update(
        () => {
          const selection = $createRangeSelectionFromDom(
            window.getSelection(),
            editor,
          )
          if (!selection) return
          const point = selection.isBackward()
            ? selection.focus
            : selection.anchor
          const before =
            point.type === 'text'
              ? point.getNode().getTextContent()[point.offset - 1]
              : undefined
          if (before && /[a-z0-9:./\\_-]/iu.test(before)) return
          event.preventDefault()
          event.stopPropagation()
          $setSelection(selection)
          selection.insertText('/')
          const { anchor } = selection
          setSlash({ key: anchor.key, offset: anchor.offset - 1 })
          setActiveIndex(0)
        },
        { discrete: true },
      )
      return
    }
    if (!open) return
    if (
      event.key === 'Tab' ||
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight'
    ) {
      setSlash(null)
      return
    }
    if (event.key === 'Enter' && activeOption) {
      event.preventDefault()
      event.stopPropagation()
      insertOption(activeOption)
      return
    }
    if (
      options.length &&
      (event.key === 'ArrowDown' || event.key === 'ArrowUp')
    ) {
      event.preventDefault()
      event.stopPropagation()
      const offset = event.key === 'ArrowDown' ? 1 : -1
      setActiveIndex(
        (index) => (index + offset + options.length) % options.length,
      )
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
    }
    close()
  }

  const skillGroup = {
    label: '技能中心',
    badge: '技能',
    icon: Puzzle,
    isAutomation: false,
    options: skillOptions,
    empty:
      isResolvingServer || catalog.isFetching
        ? '正在加载技能…'
        : catalog.isError
          ? '技能暂不可用'
          : '暂无可插入的技能',
  }
  const groups = automation
    ? [
        skillGroup,
        {
          label: '浏览器自动化中心',
          badge: '自动化',
          icon: Bot,
          isAutomation: true,
          options: automationOptions,
          empty: '暂无可插入的已录制任务',
        },
      ]
    : [skillGroup]

  return {
    open,
    close,
    onKeyDownCapture: handleMenuKey,
    editorAria: {
      'aria-controls': open ? listId : undefined,
      'aria-activedescendant': activeOptionId,
      'aria-haspopup': 'listbox' as const,
    },
    content: open ? (
      <PopoverContent
        align="start"
        side={side}
        sideOffset={6}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        className="flex max-h-[min(20rem,var(--radix-popover-content-available-height))] w-80 max-w-[var(--radix-popover-content-available-width)] flex-col rounded-xl border-slate-200 bg-white p-0 shadow-xl dark:border-slate-800 dark:bg-slate-900"
      >
        <div
          id={listId}
          role="listbox"
          aria-label={automation ? '插入技能或自动化任务' : '技能中心'}
          className="min-h-0 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800"
        >
          {groups.map(
            ({ label, badge, icon: Icon, options, empty, isAutomation }) => {
              return (
                <fieldset
                  key={label}
                  aria-label={label}
                  className="min-w-0 space-y-0.5 p-1.5"
                >
                  <div className="flex items-center gap-1 px-2 py-1 font-bold text-[10px] text-slate-500 tracking-wide dark:text-slate-400">
                    <Icon
                      className={cn(
                        'size-3',
                        isAutomation ? 'text-emerald-500' : 'text-blue-500',
                      )}
                      aria-hidden="true"
                    />
                    {label}
                  </div>
                  {options.map((option) => {
                    const key = optionKey(option)
                    const active = key === activeId
                    return (
                      <button
                        key={key}
                        id={`${listId}-${key}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        tabIndex={-1}
                        className={cn(
                          'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-slate-700 text-xs transition-colors dark:text-slate-200',
                          isAutomation
                            ? 'hover:bg-emerald-50 hover:text-emerald-700 aria-selected:bg-emerald-50 aria-selected:text-emerald-700 dark:aria-selected:bg-emerald-950 dark:aria-selected:text-emerald-200 dark:hover:bg-emerald-950'
                            : 'hover:bg-blue-50 hover:text-blue-700 aria-selected:bg-blue-50 aria-selected:text-blue-700 dark:aria-selected:bg-blue-950 dark:aria-selected:text-blue-200 dark:hover:bg-blue-950',
                        )}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => insertOption(option)}
                      >
                        <span className="flex min-w-0 items-center gap-1">
                          {active && (
                            <Check
                              className="size-3 shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <span
                            className="truncate font-medium"
                            title={option.name}
                          >
                            {option.name}
                          </span>
                        </span>
                        <span
                          className={cn(
                            'shrink-0 rounded border px-1.5 text-[10px]',
                            isAutomation
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300'
                              : 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300',
                          )}
                        >
                          {badge}
                        </span>
                      </button>
                    )
                  })}
                  {!options.length && (
                    <p
                      role="status"
                      className="px-2.5 py-2 text-slate-500 text-xs dark:text-slate-400"
                    >
                      {empty}
                    </p>
                  )}
                </fieldset>
              )
            },
          )}
        </div>
      </PopoverContent>
    ) : null,
  }
}
