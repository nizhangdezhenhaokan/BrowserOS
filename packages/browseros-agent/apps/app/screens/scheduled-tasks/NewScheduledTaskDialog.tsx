import {
  isCalendarSchedule,
  isIntervalSchedule,
  MAX_SCHEDULE_RETRIES,
} from '@browseros/shared/schedules'
import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { ScheduledTaskPromptFields } from './ScheduledTaskPromptFields'
import { ScheduledTaskSkillsSelector } from './ScheduledTaskSkillsSelector'
import { ScheduledTaskTriggerFields } from './ScheduledTaskTriggerFields'
import {
  getScheduledTaskFormValues,
  type ScheduledTaskFormValues,
  scheduledTaskFormSchema,
  scheduledTaskInput,
  scheduledTaskLabel,
} from './scheduled-task-form'
import type { ScheduledJob } from './types'

export interface NewScheduledTaskDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (event: Event) => void
  initialValues?: ScheduledJob | null
  onSave: (
    data: Omit<ScheduledJob, 'id' | 'createdAt' | 'updatedAt'>,
  ) => Promise<void>
}

const taskTypes = [
  {
    value: 'skill',
    label: '技能/浏览器自动化',
    description: '仅支持选择单个技能或浏览器自动化定时运行',
  },
  {
    value: 'prompt',
    label: '提示词',
    description: '支持提示词和技能组合定时运行',
  },
] as const

export function NewScheduledTaskDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  initialValues,
  onSave,
}: NewScheduledTaskDialogProps) {
  const isEditing = Boolean(initialValues?.id)
  const form = useForm<ScheduledTaskFormValues>({
    resolver: zodResolver(scheduledTaskFormSchema),
    defaultValues: getScheduledTaskFormValues(initialValues),
  })
  const taskType = useWatch({
    control: form.control,
    name: 'taskType',
  })
  const submitting = form.formState.isSubmitting

  useEffect(() => {
    if (open) form.reset(getScheduledTaskFormValues(initialValues))
  }, [open, initialValues, form])

  function selectTaskType(type: ScheduledTaskFormValues['taskType']) {
    form.setValue('taskType', type, { shouldDirty: true })
    form.clearErrors(['query', 'skillTarget'])
  }

  const submit = async (values: ScheduledTaskFormValues) => {
    if (!values.scheduleType) return
    try {
      await onSave({
        name: values.name,
        query: values.taskType === 'prompt' ? values.query.trim() : '',
        skillIds:
          values.taskType === 'prompt' ? values.skillIds : values.skillTarget,
        skillMentions:
          values.taskType === 'prompt' && values.skillMentions.length
            ? values.skillMentions.map((mention) => ({
                ...mention,
                start:
                  mention.start -
                  (values.query.length - values.query.trimStart().length),
              }))
            : undefined,
        scheduleType: values.scheduleType,
        scheduleTime: isCalendarSchedule(values.scheduleType)
          ? values.scheduleTime
          : undefined,
        scheduleInterval: isIntervalSchedule(values.scheduleType)
          ? values.scheduleInterval
          : undefined,
        scheduleDay:
          values.scheduleType === 'weekly'
            ? values.scheduleWeekday
            : values.scheduleType === 'monthly'
              ? values.scheduleMonthDay
              : undefined,
        repeatInterval:
          values.repeatEnabled && !isIntervalSchedule(values.scheduleType)
            ? values.repeatInterval
            : undefined,
        maxRetries: values.maxRetries,
        providerId: values.providerId,
        enabled: values.enabled,
      })
      onOpenChange(false)
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : '保存定时任务失败，请重试',
      )
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next)
      }}
    >
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!submitting}
        className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden rounded-xl bg-white p-0 [--primary-foreground:white] [--primary:#2563eb] [--ring:#2563eb] sm:max-w-[600px] dark:bg-slate-900"
      >
        <DialogHeader className="shrink-0 border-slate-200 border-b px-6 py-4 text-left dark:border-slate-800">
          <DialogTitle className="font-bold text-base text-slate-800 dark:text-slate-100">
            {isEditing ? '编辑定时任务' : '新建定时任务'}
          </DialogTitle>
          <DialogDescription className="sr-only">
            设置任务内容和触发条件。
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(submit)}
            className="flex min-h-0 flex-col"
          >
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5 text-xs">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className={scheduledTaskLabel}>
                      定时任务名称{' '}
                      <span className="text-rose-500" aria-hidden="true">
                        *
                      </span>
                    </FormLabel>
                    <FormControl>
                      <Input
                        className={scheduledTaskInput}
                        aria-required="true"
                        placeholder="例如：每日上午9点执行会计处取数审核"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <fieldset className="min-w-0">
                <legend className={`mb-2 ${scheduledTaskLabel}`}>
                  任务类型{' '}
                  <span className="text-rose-500" aria-hidden="true">
                    *
                  </span>
                </legend>
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  {taskTypes.map(({ value, label, description }) => (
                    <div
                      key={value}
                      className="inline-flex items-center gap-1.5"
                    >
                      <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
                        <input
                          name="taskType"
                          type="radio"
                          value={value}
                          checked={taskType === value}
                          onChange={() => selectTaskType(value)}
                          className="size-3.5 accent-blue-600"
                        />
                        {label}
                      </label>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            aria-label={`${label}说明`}
                            className="inline-flex shrink-0 cursor-default items-center rounded-sm text-slate-400 outline-none hover:text-slate-600 focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:text-slate-200"
                          >
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              className="size-3.5"
                              aria-hidden="true"
                            >
                              <circle cx="12" cy="12" r="10" />
                              <path d="M9 9.5a3 2.5 0 016 0c0 2-2 2-3 3.5" />
                              <path d="M12 17h.01" />
                            </svg>
                          </button>
                        </TooltipTrigger>
                        <TooltipContent
                          side="top"
                          sideOffset={6}
                          className="max-w-[calc(100vw-1rem)] text-white shadow-lg [--foreground:#1e293b]"
                        >
                          {description}
                        </TooltipContent>
                      </Tooltip>
                    </div>
                  ))}
                </div>
              </fieldset>

              {taskType === 'skill' ? (
                <FormField
                  control={form.control}
                  name="skillTarget"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className={scheduledTaskLabel}>
                        选择技能 / 自动化任务{' '}
                        <span className="text-rose-500" aria-hidden="true">
                          *
                        </span>
                      </FormLabel>
                      <FormControl>
                        <ScheduledTaskSkillsSelector
                          active={open}
                          value={field.value}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          ref={field.ref}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ) : (
                <ScheduledTaskPromptFields />
              )}

              <ScheduledTaskTriggerFields />

              <FormField
                control={form.control}
                name="maxRetries"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className={scheduledTaskLabel}>
                      执行异常重试设置
                    </FormLabel>
                    <FormControl>
                      <select
                        {...field}
                        value={field.value ?? ''}
                        onChange={(event) =>
                          field.onChange(Number(event.target.value))
                        }
                        className={`${scheduledTaskInput} h-9 border outline-none`}
                      >
                        {field.value === undefined && (
                          <option value="" disabled>
                            未设置
                          </option>
                        )}
                        {Array.from(
                          { length: MAX_SCHEDULE_RETRIES },
                          (_, index) => index + 1,
                        ).map((count) => (
                          <option key={count} value={count}>
                            重试 {count} 次
                          </option>
                        ))}
                      </select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <DialogFooter className="shrink-0 flex-row justify-end gap-2 border-slate-200 border-t px-6 py-3 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={submitting}
                onClick={() => onOpenChange(false)}
              >
                取消
              </Button>
              <Button type="submit" size="sm" disabled={submitting}>
                {submitting ? '保存中…' : isEditing ? '保存修改' : '创建'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
