import type { ScheduledSkillMention } from '@browseros/shared/schedules'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin'
import { PlainTextPlugin } from '@lexical/react/LexicalPlainTextPlugin'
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
import { useFormContext, useWatch } from 'react-hook-form'
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import type { Skill } from '@/modules/skills/skills.api'
import {
  $createScheduledSkillMention,
  $loadScheduledPrompt,
  $readScheduledPrompt,
  ScheduledSkillMentionNode,
} from './ScheduledSkillMentionNode'
import {
  type ScheduledTaskFormValues,
  scheduledTaskLabel,
} from './scheduled-task-form'
import { useScheduledTaskSkills } from './scheduled-task-skills'

function inlineSkillName(name: string): string {
  return name.trim().replace(/\s+/gu, ' ')
}

const placeholder = '请输入提示词内容，输入/可快速插入技能...'
const loadPromptTag = 'load-scheduled-prompt'

function placeExistingSkills(
  query: string,
  ids: string[],
  savedMentions: ScheduledSkillMention[],
  skills: Skill[],
) {
  const mentions = savedMentions.filter(
    ({ skillId, name, start }) =>
      ids.includes(skillId) && query.startsWith(name, start),
  )
  for (const skillId of ids) {
    if (mentions.some((mention) => mention.skillId === skillId)) continue
    const name = inlineSkillName(
      skills.find((skill) => skill.id === skillId)?.name ?? skillId,
    )
    let start = query.indexOf(name)
    while (
      start >= 0 &&
      mentions.some(
        (mention) =>
          start < mention.start + mention.name.length &&
          start + name.length > mention.start,
      )
    ) {
      start = query.indexOf(name, start + name.length)
    }
    if (start < 0) {
      if (query && !/\s$/u.test(query)) query += ' '
      start = query.length
      query += name
    }
    mentions.push({ skillId, name, start })
  }
  return { query, mentions: mentions.sort((a, b) => a.start - b.start) }
}

export function ScheduledTaskPromptFields() {
  return (
    <LexicalComposer
      initialConfig={{
        namespace: 'scheduled-task-prompt',
        nodes: [ScheduledSkillMentionNode],
        onError: (error) => {
          throw error
        },
      }}
    >
      <ScheduledTaskPromptEditor />
    </LexicalComposer>
  )
}

function ScheduledTaskPromptEditor() {
  const [editor] = useLexicalComposerContext()
  const { control, getValues, setValue } =
    useFormContext<ScheduledTaskFormValues>()
  const [query, skillIds, skillMentions] = useWatch({
    control,
    name: ['query', 'skillIds', 'skillMentions'],
  })
  const [slash, setSlash] = useState<{ key: NodeKey; offset: number } | null>(
    null,
  )
  const [activeIndex, setActiveIndex] = useState(0)
  const listId = useId()
  const labelId = useId()
  const open = slash !== null
  const { catalog, isResolvingServer } = useScheduledTaskSkills(
    open || skillIds.length > 0,
  )
  const skills = catalog.data?.skills ?? []
  const options = skills.filter(
    (skill) => skill.enabled && !skillIds.includes(skill.id),
  )
  const activeId = options[activeIndex]?.id
  const activeOptionId = open && activeId ? `${listId}-${activeId}` : undefined

  useEffect(() => {
    if (activeOptionId) {
      document
        .getElementById(activeOptionId)
        ?.scrollIntoView({ block: 'nearest' })
    }
  }, [activeOptionId])

  useEffect(
    () =>
      editor.registerUpdateListener(
        ({ editorState, dirtyElements, dirtyLeaves, tags }) => {
          if (
            tags.has(loadPromptTag) ||
            (!dirtyElements.size && !dirtyLeaves.size)
          )
            return
          const next = editorState.read($readScheduledPrompt)
          const placed = new Set(
            getValues('skillMentions').map(({ skillId }) => skillId),
          )
          const legacy = getValues('skillIds').filter((id) => !placed.has(id))
          setValue('query', next.query, {
            shouldDirty: true,
            shouldValidate: true,
          })
          setValue('skillMentions', next.mentions, { shouldDirty: true })
          setValue(
            'skillIds',
            [
              ...new Set([
                ...legacy,
                ...next.mentions.map(({ skillId }) => skillId),
              ]),
            ],
            { shouldDirty: true },
          )
        },
      ),
    [editor, getValues, setValue],
  )

  useEffect(() => {
    const draft = catalog.data
      ? placeExistingSkills(query, skillIds, skillMentions, catalog.data.skills)
      : { query, mentions: skillMentions }
    const current = editor.getEditorState().read($readScheduledPrompt)
    if (
      draft.query !== current.query ||
      JSON.stringify(draft.mentions) !== JSON.stringify(current.mentions)
    ) {
      editor.update(() => $loadScheduledPrompt(draft.query, draft.mentions), {
        tag: loadPromptTag,
      })
    }
    if (draft.query !== query) setValue('query', draft.query)
    if (JSON.stringify(draft.mentions) !== JSON.stringify(skillMentions))
      setValue('skillMentions', draft.mentions)
  }, [catalog.data, editor, query, setValue, skillIds, skillMentions])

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
        const mention = $createScheduledSkillMention(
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
    if (event.nativeEvent.isComposing || editor.isComposing()) return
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
    if (event.key !== 'Escape') setSlash(null)
  }

  return (
    <FormField
      control={control}
      name="query"
      render={({ field }) => (
        <FormItem>
          <FormLabel className={scheduledTaskLabel} id={labelId}>
            编写提示词{' '}
            <span className="text-rose-500" aria-hidden="true">
              *
            </span>
          </FormLabel>
          <Popover open={open} onOpenChange={(next) => !next && setSlash(null)}>
            <PopoverAnchor asChild>
              <div className="relative rounded-lg border border-slate-200 bg-slate-50 focus-within:border-blue-500 focus-within:bg-white has-[[aria-invalid=true]]:border-destructive dark:border-slate-700 dark:bg-slate-950 dark:focus-within:bg-slate-950">
                <PlainTextPlugin
                  contentEditable={
                    <FormControl>
                      <ContentEditable
                        ref={field.ref}
                        aria-labelledby={labelId}
                        aria-required="true"
                        aria-multiline="true"
                        aria-controls={open ? listId : undefined}
                        aria-activedescendant={activeOptionId}
                        aria-haspopup="listbox"
                        aria-placeholder={placeholder}
                        placeholder={
                          <span className="pointer-events-none absolute top-2 right-3 left-3 text-slate-400 text-xs leading-relaxed">
                            {placeholder}
                          </span>
                        }
                        className="max-h-36 min-h-[92px] overflow-y-auto whitespace-pre-wrap px-3 py-2 text-xs leading-relaxed outline-none"
                        onBlur={field.onBlur}
                        onInput={() => setSlash(null)}
                        onKeyDownCapture={handleMenuKey}
                        onPointerDown={() => setSlash(null)}
                      />
                    </FormControl>
                  }
                  ErrorBoundary={LexicalErrorBoundary}
                />
                <HistoryPlugin />
              </div>
            </PopoverAnchor>
            {open && (
              <PopoverContent
                align="start"
                side="bottom"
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
                      <span className="min-w-0 truncate font-medium">
                        {skill.name}
                      </span>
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
            )}
          </Popover>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}
