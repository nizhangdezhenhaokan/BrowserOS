import { CircleAlert, X } from 'lucide-react'
import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input, taskFormInputClass } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  AUDIT_AGENT,
  departments,
  readTaskForm,
  type TaskFields,
} from './automation-tasks'

const inputClass = `${taskFormInputClass} h-8 md:text-xs`
const selectClass = `${inputClass} block border outline-none focus:border-blue-500 dark:focus:border-blue-500`

export const primaryButtonClass =
  'h-[30px] rounded-lg bg-blue-600 px-3 text-white text-xs [--ring:#2563eb] hover:bg-blue-700'

export function AutomationTaskFields({ task }: { task?: TaskFields }) {
  const id = useId()
  const [agent, setAgent] = useState(task?.agent ?? 'none')
  const [agentNoticeOpen, setAgentNoticeOpen] = useState(false)
  const agentSelect = useRef<HTMLSelectElement>(null)
  const requireUrl = task !== undefined

  return (
    <div className="space-y-3.5 font-medium text-slate-700 text-xs dark:text-slate-200">
      <label htmlFor={`${id}-name`} className="grid gap-2">
        <span>
          任务名称{' '}
          <span aria-hidden="true" className="text-rose-600">
            *
          </span>
        </span>
        <Input
          id={`${id}-name`}
          name="name"
          defaultValue={task?.name}
          placeholder="请输入自动化任务名称"
          maxLength={120}
          required
          className={inputClass}
        />
      </label>
      <label htmlFor={`${id}-description`} className="grid gap-2">
        <span>
          任务描述{' '}
          <span aria-hidden="true" className="text-rose-600">
            *
          </span>
        </span>
        <Textarea
          id={`${id}-description`}
          name="description"
          defaultValue={task?.description}
          placeholder="简要描述任务的执行逻辑和用途"
          maxLength={2000}
          required
          rows={3}
          className={`${inputClass} h-auto min-h-16 resize-y py-2`}
        />
      </label>
      <label htmlFor={`${id}-url`} className="grid gap-2">
        <span>
          初始 URL
          {requireUrl && (
            <span aria-hidden="true" className="ml-1 text-rose-600">
              *
            </span>
          )}
        </span>
        <Input
          id={`${id}-url`}
          name="url"
          type="url"
          spellCheck={false}
          defaultValue={task?.url}
          placeholder="https://..."
          required={requireUrl}
          className={`${inputClass} font-mono`}
        />
      </label>
      <label className="grid gap-2">
        <span>关联智能体</span>
        <select
          ref={agentSelect}
          name="agent"
          value={agent}
          onChange={(event) => {
            const nextAgent = event.target.value === 'audit' ? 'audit' : 'none'
            setAgent(nextAgent)
            if (nextAgent === 'audit') setAgentNoticeOpen(true)
          }}
          className={selectClass}
        >
          <option value="none">不关联</option>
          <option value="audit">{AUDIT_AGENT}</option>
        </select>
      </label>
      <div
        hidden={agent !== 'audit'}
        className="space-y-3 rounded-xl border border-blue-100 bg-blue-50/70 p-3 dark:border-blue-900 dark:bg-blue-950/40"
      >
        <label className="grid gap-2">
          <span>所属专业</span>
          <select
            name="department"
            defaultValue={task?.department ?? departments[0]}
            className={selectClass}
          >
            {departments.map((department) => (
              <option key={department}>{department}</option>
            ))}
          </select>
        </label>
        <div>
          <label className="flex items-center gap-2">
            <input
              name="directedQuery"
              type="checkbox"
              aria-describedby={`${id}-directed-query-description`}
              defaultChecked={task?.directedQuery ?? false}
              className="size-4 accent-blue-600"
            />
            支持定向查询
          </label>
          <p
            id={`${id}-directed-query-description`}
            className="mt-0.5 ml-5 break-words font-normal text-[10px] text-slate-400"
          >
            勾选后该任务将开放给财务智能审核智能体进行穿透检索与对账核验。
          </p>
        </div>
      </div>
      <Dialog open={agentNoticeOpen} onOpenChange={setAgentNoticeOpen}>
        <DialogContent
          data-automation-task-dialog=""
          showCloseButton={false}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            agentSelect.current?.focus()
          }}
          className="gap-4 rounded-2xl border-slate-200 bg-white p-5 shadow-2xl sm:max-w-md dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center gap-2.5 border-slate-100 border-b pr-8 pb-2 dark:border-slate-800">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-950 dark:text-amber-400">
              <CircleAlert aria-hidden="true" className="size-4" />
            </span>
            <DialogTitle className="font-bold text-slate-800 text-sm dark:text-slate-100">
              关联智能体提示
            </DialogTitle>
          </div>
          <DialogDescription asChild>
            <div className="space-y-2 rounded-xl border border-amber-200/80 bg-amber-50/60 p-3.5 text-slate-600 text-xs leading-relaxed dark:border-amber-800 dark:bg-amber-950/40 dark:text-slate-200">
              <p>
                该任务会将获取的数据
                <strong className="font-bold text-amber-900 dark:text-amber-200">
                  上传至服务端【
                  <span className="text-blue-700 dark:text-blue-300">
                    {AUDIT_AGENT}
                  </span>
                  】进行专业处理
                </strong>
                。
              </p>
              <p className="pt-0.5 text-slate-500 dark:text-slate-300">
                若仅为常规操作，建议选择{' '}
                <strong className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-bold text-slate-800 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
                  不关联智能体
                </strong>
                。
              </p>
            </div>
          </DialogDescription>
          <div className="flex justify-end pt-1">
            <DialogClose asChild>
              <Button type="button" size="sm" className={primaryButtonClass}>
                已知晓
              </Button>
            </DialogClose>
          </div>
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="关闭"
              className="absolute top-6 right-5 size-6 rounded-lg text-slate-400 [--ring:#2563eb] hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function CreateAutomationTaskDialog({
  canRecord,
  onClose,
  onCreate,
}: {
  canRecord: boolean
  onClose: () => void
  onCreate: (fields: TaskFields, record: boolean) => Promise<void>
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [usingPointer, setUsingPointer] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    setSaving(true)
    setError('')
    try {
      await onCreate(readTaskForm(form), new FormData(form).has('record'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法创建自动化任务。')
      setSaving(false)
    }
  }

  return (
    <DialogContent
      data-automation-task-dialog=""
      data-pointer-input={usingPointer ? '' : undefined}
      onPointerDownCapture={() => setUsingPointer(true)}
      onKeyDownCapture={() => setUsingPointer(false)}
      className="max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto rounded-2xl border-slate-200 bg-white p-0 sm:max-w-lg dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="border-slate-200 border-b px-5 py-3.5 dark:border-slate-800">
        <DialogTitle className="pr-8 font-bold text-slate-800 text-sm dark:text-slate-100">
          创建自动化任务
        </DialogTitle>
        <DialogDescription className="sr-only">
          填写任务基本信息，选择是否同步开启录制。
        </DialogDescription>
      </div>
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={saving} className="space-y-3 px-5 py-4">
          <AutomationTaskFields />
          {error && (
            <p role="alert" className="wrap-anywhere text-destructive text-xs">
              {error}
            </p>
          )}
        </fieldset>
        <div className="flex flex-wrap items-center justify-between gap-3 border-slate-200 border-t px-5 py-3 dark:border-slate-800">
          <label className="flex items-center gap-2 text-slate-700 text-xs dark:text-slate-200">
            <input
              name="record"
              type="checkbox"
              defaultChecked={canRecord}
              disabled={!canRecord || saving}
              className="size-4 accent-blue-600"
            />
            同步开启录制
          </label>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={onClose}
              className="h-[30px] rounded-lg text-xs"
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              className={primaryButtonClass}
              disabled={saving}
            >
              {saving ? '创建中…' : '创建'}
            </Button>
          </div>
        </div>
      </form>
    </DialogContent>
  )
}
