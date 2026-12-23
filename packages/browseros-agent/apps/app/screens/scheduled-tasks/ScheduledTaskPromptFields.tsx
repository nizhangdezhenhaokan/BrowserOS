import type { ScheduledSkillMention } from '@browseros/shared/schedules'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin'
import { PlainTextPlugin } from '@lexical/react/LexicalPlainTextPlugin'
import { useEffect, useId } from 'react'
import { useFormContext, useWatch } from 'react-hook-form'
import {
  $loadSkillPrompt,
  $readSkillPrompt,
  SkillMentionNode,
} from '@/components/chat/SkillMentionNode'
import {
  inlineSkillName,
  useSkillMentionMenu,
} from '@/components/chat/use-skill-mention-menu'
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import type { Skill } from '@/modules/skills/skills.api'
import { useSkillCatalog } from '@/modules/skills/use-skill-catalog'
import { useRecordedAutomationTasks } from '@/screens/skill-recorder/automation-tasks'
import {
  type ScheduledTaskFormValues,
  scheduledTaskLabel,
} from './scheduled-task-form'

const placeholder = '请输入提示词内容，输入 / 可快速插入技能或自动化任务'
const loadPromptTag = 'load-scheduled-prompt'

function placeExistingSkills(
  query: string,
  ids: string[],
  savedMentions: ScheduledSkillMention[],
  skills: Skill[],
) {
  const mentions = savedMentions.filter(
    ({ skillId, name, start, automationSessionId }) =>
      (automationSessionId || ids.includes(skillId)) &&
      query.startsWith(name, start),
  )
  for (const skillId of ids) {
    if (
      mentions.some(
        (mention) =>
          !mention.automationSessionId && mention.skillId === skillId,
      )
    )
      continue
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
        nodes: [SkillMentionNode],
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
  const labelId = useId()
  const automationTasks = useRecordedAutomationTasks()
  const menu = useSkillMentionMenu(skillIds, true, 'bottom', {
    options: automationTasks,
    selectedIds: skillMentions.flatMap(({ skillId, automationSessionId }) =>
      automationSessionId ? [skillId] : [],
    ),
  })
  const { catalog } = useSkillCatalog(skillIds.length > 0)

  useEffect(
    () =>
      editor.registerUpdateListener(
        ({ editorState, dirtyElements, dirtyLeaves, tags }) => {
          if (
            tags.has(loadPromptTag) ||
            (!dirtyElements.size && !dirtyLeaves.size)
          )
            return
          const next = editorState.read($readSkillPrompt)
          const placed = new Set(
            getValues('skillMentions').flatMap(
              ({ skillId, automationSessionId }) =>
                automationSessionId ? [] : [skillId],
            ),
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
                ...next.mentions.flatMap(({ skillId, automationSessionId }) =>
                  automationSessionId ? [] : [skillId],
                ),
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
    const current = editor.getEditorState().read($readSkillPrompt)
    if (
      draft.query !== current.query ||
      JSON.stringify(draft.mentions) !== JSON.stringify(current.mentions)
    ) {
      editor.update(() => $loadSkillPrompt(draft.query, draft.mentions), {
        tag: loadPromptTag,
      })
    }
    if (draft.query !== query) setValue('query', draft.query)
    if (JSON.stringify(draft.mentions) !== JSON.stringify(skillMentions))
      setValue('skillMentions', draft.mentions)
  }, [catalog.data, editor, query, setValue, skillIds, skillMentions])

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
          <Popover
            open={menu.open}
            onOpenChange={(next) => !next && menu.close()}
          >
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
                        {...menu.editorAria}
                        aria-placeholder={placeholder}
                        placeholder={
                          <span className="pointer-events-none absolute top-2 right-3 left-3 text-slate-400 text-xs leading-relaxed">
                            {placeholder}
                          </span>
                        }
                        className="max-h-36 min-h-[92px] overflow-y-auto whitespace-pre-wrap px-3 py-2 text-xs leading-relaxed outline-none"
                        onBlur={field.onBlur}
                        onInput={menu.close}
                        onKeyDownCapture={menu.onKeyDownCapture}
                        onPointerDown={menu.close}
                      />
                    </FormControl>
                  }
                  ErrorBoundary={LexicalErrorBoundary}
                />
                <HistoryPlugin />
              </div>
            </PopoverAnchor>
            {menu.content}
          </Popover>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}
