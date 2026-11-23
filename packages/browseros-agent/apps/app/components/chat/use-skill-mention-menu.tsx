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
import { Puzzle } from 'lucide-react'
import { type KeyboardEvent, useEffect, useId, useState } from 'react'
import { PopoverContent } from '@/components/ui/popover'
import type { Skill } from '@/modules/skills/skills.api'
import { useSkillCatalog } from '@/modules/skills/use-skill-catalog'
import { $createSkillMention } from './SkillMentionNode'

export function inlineSkillName(name: string): string {
  return name.trim().replace(/\s+/gu, ' ')
}

export function useSkillMentionMenu(
  selectedIds: readonly string[],
  enabled = true,
  side: 'top' | 'bottom' = 'bottom',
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
  const options = skills.filter(
    (skill) => skill.enabled && !selectedIds.includes(skill.id),
  )
  const activeId = options[activeIndex]?.id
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

  function insertSkill(skill: Skill) {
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
          skill.id,
          inlineSkillName(skill.name),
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
    const activeSkill = options[activeIndex]
    if (event.key === 'Enter' && activeSkill) {
      event.preventDefault()
      event.stopPropagation()
      insertSkill(activeSkill)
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
        className="flex max-h-[min(16rem,var(--radix-popover-content-available-height))] w-80 max-w-[var(--radix-popover-content-available-width)] flex-col rounded-xl border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center gap-1 px-2.5 py-1.5 font-semibold text-slate-500 text-xs dark:text-slate-400">
          <Puzzle className="size-3 text-blue-500" aria-hidden="true" />
          技能中心
        </div>
        <div
          id={listId}
          role="listbox"
          aria-label="技能中心"
          className="min-h-0 overflow-y-auto"
        >
          {options.map((skill) => (
            <button
              key={skill.id}
              id={`${listId}-${skill.id}`}
              type="button"
              role="option"
              aria-selected={skill.id === activeId}
              tabIndex={-1}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-slate-700 text-xs hover:bg-blue-50 hover:text-blue-700 aria-selected:bg-blue-50 aria-selected:text-blue-700 dark:text-slate-200 dark:aria-selected:bg-blue-950 dark:aria-selected:text-blue-200 dark:hover:bg-blue-950"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => insertSkill(skill)}
            >
              <span className="min-w-0 truncate font-medium">{skill.name}</span>
              <span className="shrink-0 rounded border border-blue-200 bg-blue-50 px-1.5 text-[10px] text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300">
                技能
              </span>
            </button>
          ))}
        </div>
        {!options.length && (
          <p
            role="status"
            className="px-2.5 py-2 text-slate-500 text-xs dark:text-slate-400"
          >
            {isResolvingServer || catalog.isFetching
              ? '正在加载技能…'
              : catalog.isError
                ? '技能暂不可用'
                : '暂无可插入的技能'}
          </p>
        )}
      </PopoverContent>
    ) : null,
  }
}
