import { zodResolver } from '@hookform/resolvers/zod'
import { ChevronDown, Loader2, Sparkles, Undo2 } from 'lucide-react'
import type { FC } from 'react'
import { useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod/v3'
import { ChatProviderSelector } from '@/components/chat/ChatProviderSelector'
import type { Provider } from '@/components/chat/chatComponentTypes'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { SCHEDULED_TASK_PROMPT_REFINED_EVENT } from '@/lib/constants/analyticsEvents'
import { resolveChatProvider } from '@/lib/llm-providers/provider-runtime'
import { BrowserOSIcon, ProviderIcon } from '@/lib/llm-providers/providerIcons'
import type { ProviderType } from '@/lib/llm-providers/types'
import { track } from '@/lib/metrics/track'
import { refinePrompt } from '@/lib/schedules/refine-prompt'
import { useAcpAgents } from '@/modules/agents/agents.hooks'
import { toProviderOption } from '@/modules/chat/chat-session-request'
import { buildSidepanelChatTargets } from '@/modules/chat/sidepanel-chat-targets'
import { useLlmProviders } from '@/modules/llm-providers/llm-providers.hooks'
import { ScheduledTaskSkillsSelector } from './ScheduledTaskSkillsSelector'
import type { ScheduledJob } from './types'

const formSchema = z
  .object({
    name: z
      .string()
      .min(1, '请输入任务名称')
      .max(100, '任务名称不能超过 100 个字符'),
    query: z.string().min(1, '请输入任务指令'),
    skillIds: z.array(z.string()),
    scheduleType: z.enum(['daily', 'hourly', 'minutes']),
    scheduleTime: z.string().optional(),
    scheduleInterval: z.number().int().min(1).max(60).optional(),
    providerId: z.string().optional(),
    enabled: z.boolean(),
  })
  .superRefine((data, ctx) => {
    if (data.scheduleType === 'daily' && !data.scheduleTime) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '每日计划需要设置执行时间',
        path: ['scheduleTime'],
      })
    }
    if (
      (data.scheduleType === 'hourly' || data.scheduleType === 'minutes') &&
      (!data.scheduleInterval || data.scheduleInterval < 1)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '执行间隔至少为 1',
        path: ['scheduleInterval'],
      })
    }
  })

type FormValues = z.infer<typeof formSchema>

export interface NewScheduledTaskDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialValues?: ScheduledJob | null
  onSave: (
    data: Omit<ScheduledJob, 'id' | 'createdAt' | 'updatedAt'>,
  ) => Promise<void>
}

export const NewScheduledTaskDialog: FC<NewScheduledTaskDialogProps> = ({
  open,
  onOpenChange,
  initialValues,
  onSave,
}) => {
  const isEditing = Boolean(initialValues?.id)
  const { providers, defaultProviderId } = useLlmProviders()
  const { agents } = useAcpAgents()
  // A scheduled job can target a coding agent as readily as an llm provider
  // now that both are rows of one table, so the picker offers both. While they
  // were separate tables the job's provider reference could only ever name an
  // llm one, which is why this dialog listed those alone.
  const chatTargets = buildSidepanelChatTargets({ providers, agents })

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: '',
      query: '',
      skillIds: [],
      scheduleType: 'daily',
      scheduleTime: '09:00',
      scheduleInterval: 1,
      providerId: undefined,
      enabled: true,
    },
  })

  const scheduleType = form.watch('scheduleType')
  const selectedProviderId = form.watch('providerId')
  const queryValue = form.watch('query')
  const [isRefining, setIsRefining] = useState(false)
  const originalPromptRef = useRef<string | null>(null)
  const refineRequestIdRef = useRef(0)
  const isProgrammaticChange = useRef(false)

  useEffect(() => {
    if (open) {
      refineRequestIdRef.current++
      originalPromptRef.current = null
      setIsRefining(false)
      if (initialValues) {
        form.reset({
          name: initialValues.name,
          query: initialValues.query,
          skillIds: initialValues.skillIds ?? [],
          scheduleType: initialValues.scheduleType,
          scheduleTime: initialValues.scheduleTime || '09:00',
          scheduleInterval: initialValues.scheduleInterval || 1,
          providerId: initialValues.providerId,
          enabled: initialValues.enabled,
        })
      } else {
        form.reset({
          name: '',
          query: '',
          skillIds: [],
          scheduleType: 'daily',
          scheduleTime: '09:00',
          scheduleInterval: 1,
          providerId: undefined,
          enabled: true,
        })
      }
    }
  }, [open, initialValues, form])

  const resolvedProvider: Provider | null = (() => {
    const chosen = chatTargets.find(
      (target) => target.id === selectedProviderId,
    )
    if (chosen) return toProviderOption(chosen)

    const found = resolveChatProvider(providers, defaultProviderId)
    if (found) {
      return {
        kind: 'llm' as const,
        id: found.id,
        name: found.name,
        type: found.type,
      }
    }
    const fallback = resolveChatProvider(providers)
    if (fallback)
      return {
        kind: 'llm' as const,
        id: fallback.id,
        name: fallback.name,
        type: fallback.type,
      }
    return null
  })()

  const providerOptions: Provider[] = chatTargets.map(toProviderOption)

  // Replace textarea content via execCommand so the browser's native undo
  // stack (Cmd+Z / Ctrl+Z) records the change. Falls back to form.setValue
  // if the textarea element can't be found.
  const setQueryWithUndo = (value: string) => {
    const textarea = document.querySelector(
      'textarea[name="query"]',
    ) as HTMLTextAreaElement
    if (textarea) {
      isProgrammaticChange.current = true
      textarea.focus()
      textarea.select()
      document.execCommand('insertText', false, value)
      isProgrammaticChange.current = false
    } else {
      form.setValue('query', value)
    }
  }

  const handleRefinePrompt = async () => {
    const currentQuery = form.getValues('query').trim()
    const currentName = form.getValues('name').trim()
    if (!currentQuery) return

    const requestId = ++refineRequestIdRef.current
    setIsRefining(true)
    originalPromptRef.current = currentQuery

    try {
      const refined = await refinePrompt({
        prompt: currentQuery,
        name: currentName || '未命名任务',
        providerId: form.getValues('providerId'),
      })
      if (requestId !== refineRequestIdRef.current) return
      setQueryWithUndo(refined)
      track(SCHEDULED_TASK_PROMPT_REFINED_EVENT)
    } catch {
      if (requestId !== refineRequestIdRef.current) return
      toast.error('改写任务指令失败，请重试。')
      originalPromptRef.current = null
    } finally {
      if (requestId === refineRequestIdRef.current) {
        setIsRefining(false)
      }
    }
  }

  const handleUndoRefine = () => {
    if (originalPromptRef.current !== null) {
      setQueryWithUndo(originalPromptRef.current)
      originalPromptRef.current = null
    }
  }

  const onSubmit = async (values: FormValues) => {
    // Either kind, so an id that names an agent is stored as readily as one
    // that names a provider.
    const provider = chatTargets.find(
      (target) => target.id === values.providerId,
    )
    try {
      await onSave({
        name: values.name.trim(),
        query: values.query.trim(),
        skillIds: [...new Set(values.skillIds)],
        scheduleType: values.scheduleType,
        scheduleTime:
          values.scheduleType === 'daily' ? values.scheduleTime : undefined,
        scheduleInterval:
          values.scheduleType !== 'daily' ? values.scheduleInterval : undefined,
        providerId: provider?.id,
        enabled: values.enabled,
      })
      form.reset()
      originalPromptRef.current = null
      onOpenChange(false)
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : '保存定时任务失败，请重试',
      )
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isEditing ? '编辑定时任务' : '新建定时任务'}
          </DialogTitle>
          <DialogDescription>
            {isEditing
              ? '修改此定时任务的配置。'
              : '创建一个按计划自动运行的任务。'}
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>任务名称</FormLabel>
                  <FormControl>
                    <Input placeholder="例如：每日早报" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="query"
              render={({ field }) => (
                <FormItem>
                  <div className="flex items-center justify-between">
                    <FormLabel>任务指令</FormLabel>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-auto gap-1 px-2 py-1 text-muted-foreground text-xs"
                      disabled={!queryValue?.trim() || isRefining}
                      onClick={handleRefinePrompt}
                    >
                      {isRefining ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                      {isRefining ? '正在改写……' : '使用 AI 改写'}
                    </Button>
                  </div>
                  <FormControl>
                    <Textarea
                      placeholder="希望智能体做什么？例如：检查邮件并总结重要消息"
                      className="min-h-[100px] resize-none"
                      {...field}
                      onChange={(e) => {
                        field.onChange(e)
                        if (
                          !isProgrammaticChange.current &&
                          originalPromptRef.current !== null
                        ) {
                          originalPromptRef.current = null
                        }
                      }}
                    />
                  </FormControl>
                  {!isRefining && originalPromptRef.current !== null ? (
                    <button
                      type="button"
                      className="flex items-center gap-1 text-muted-foreground text-xs hover:text-foreground"
                      onClick={handleUndoRefine}
                    >
                      <Undo2 className="h-3 w-3" />
                      撤销改写
                    </button>
                  ) : (
                    <FormDescription>将发送给智能体的任务指令</FormDescription>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="skillIds"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>使用技能（可选）</FormLabel>
                  <FormControl>
                    <ScheduledTaskSkillsSelector
                      active={open}
                      value={field.value}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      ref={field.ref}
                    />
                  </FormControl>
                  <FormDescription>
                    可选择一个或多个技能，不选时由智能体自行判断。
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            {providers.length > 0 && resolvedProvider && (
              <FormItem>
                <FormLabel>AI 服务提供方</FormLabel>
                <ChatProviderSelector
                  providers={providerOptions}
                  selectedProvider={resolvedProvider}
                  onSelectProvider={(provider) =>
                    form.setValue('providerId', provider.id)
                  }
                >
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full justify-between"
                  >
                    <span className="flex items-center gap-2">
                      <span className="text-muted-foreground">
                        {resolvedProvider.type === 'browseros' ? (
                          <BrowserOSIcon size={16} />
                        ) : (
                          <ProviderIcon
                            type={resolvedProvider.type as ProviderType}
                            size={16}
                          />
                        )}
                      </span>
                      {resolvedProvider.name}
                    </span>
                    <ChevronDown className="h-4 w-4 opacity-50" />
                  </Button>
                </ChatProviderSelector>
                <FormDescription>
                  用于执行该任务的 AI 服务提供方
                </FormDescription>
              </FormItem>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="scheduleType"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>执行计划</FormLabel>
                    <Select
                      onValueChange={field.onChange}
                      defaultValue={field.value}
                      value={field.value}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="选择执行计划" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="daily">每天指定时间</SelectItem>
                        <SelectItem value="hourly">每 N 小时</SelectItem>
                        <SelectItem value="minutes">每 N 分钟</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {scheduleType === 'daily' ? (
                <FormField
                  control={form.control}
                  name="scheduleTime"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>执行时间</FormLabel>
                      <FormControl>
                        <Input type="time" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ) : (
                <FormField
                  control={form.control}
                  name="scheduleInterval"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        执行间隔（
                        {scheduleType === 'hourly' ? '小时' : '分钟'}）
                      </FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          min={1}
                          max={scheduleType === 'hourly' ? 24 : 60}
                          value={field.value ?? ''}
                          onChange={(e) =>
                            field.onChange(
                              e.target.value
                                ? Number(e.target.value)
                                : undefined,
                            )
                          }
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
            </div>

            <FormField
              control={form.control}
              name="enabled"
              render={({ field }) => (
                <FormItem className="flex flex-row items-center gap-3 space-y-0">
                  <FormControl>
                    <Checkbox
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                  <FormLabel className="font-normal">启用此任务</FormLabel>
                </FormItem>
              )}
            />

            <DialogFooter className="gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting
                  ? '保存中…'
                  : isEditing
                    ? '更新'
                    : '创建'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
