import {
  type AutomationRecordingResult,
  automationRecordingResultSchema,
} from '@browseros/shared/schemas/recorded-replay'
import { useSyncExternalStore } from 'react'
import { z } from 'zod'

export const AUDIT_AGENT = '财务智能审核智能体'
export const departments = ['会计处', '预算处', '资金集约中心'] as const

const taskSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(2000),
  url: z.url({ protocol: /^https?$/ }).optional(),
  agent: z.enum(['none', 'audit']),
  department: z.enum(departments),
  directedQuery: z.boolean(),
  skillId: z.string().optional(),
  recording: automationRecordingResultSchema.optional(),
  pendingRecording: automationRecordingResultSchema.optional(),
})

export type AutomationTask = z.infer<typeof taskSchema>
export type TaskFields = Omit<
  AutomationTask,
  'id' | 'skillId' | 'recording' | 'pendingRecording'
>

const fieldsSchema = taskSchema
  .omit({ id: true, skillId: true, recording: true, pendingRecording: true })
  .required({ url: true })
const tasksSchema = z.array(taskSchema)
const storageKey = 'browseros.automation-center.tasks'
const taskChanges = new EventTarget()

export function readTaskForm(form: HTMLFormElement): TaskFields {
  const fields = new FormData(form)
  const agent = fields.get('agent')
  const url = String(fields.get('url') ?? '').trim()
  if (!url) throw new Error('请填写初始 URL。')

  const result = fieldsSchema.safeParse({
    name: String(fields.get('name') ?? '').trim(),
    description: String(fields.get('description') ?? '').trim(),
    url,
    agent,
    department: fields.get('department') ?? departments[0],
    directedQuery: agent === 'audit' && fields.has('directedQuery'),
  })
  if (!result.success) {
    if (result.error.issues.some(({ path }) => path[0] === 'url')) {
      throw new Error('初始 URL 须为有效的 HTTP 或 HTTPS 地址。')
    }
    throw new Error('请填写有效的任务名称和描述。')
  }
  return result.data
}

function snapshot() {
  try {
    return localStorage.getItem(storageKey) ?? '[]'
  } catch {
    return ''
  }
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) onChange()
  }
  window.addEventListener('storage', onStorage)
  taskChanges.addEventListener('change', onChange)
  return () => {
    window.removeEventListener('storage', onStorage)
    taskChanges.removeEventListener('change', onChange)
  }
}

export function useAutomationTasks() {
  const stored = useSyncExternalStore(subscribe, snapshot)
  try {
    // 新任务保存在数组开头，各个任务列表统一按创建先后显示。
    const tasks = tasksSchema.parse(JSON.parse(stored)).reverse()
    return { tasks, error: null }
  } catch {
    return { tasks: [], error: '无法读取本地自动化任务。' }
  }
}

export function useRecordedAutomationTasks() {
  const { tasks } = useAutomationTasks()
  return tasks.flatMap(({ id, name, recording }) =>
    recording ? [{ id, name, automationSessionId: recording.sessionId }] : [],
  )
}

export async function updateAutomationTasks(
  update: (tasks: AutomationTask[]) => AutomationTask[],
) {
  await navigator.locks.request(storageKey, () => {
    const tasks = tasksSchema.parse(JSON.parse(snapshot()))
    localStorage.setItem(storageKey, JSON.stringify(update(tasks)))
    taskChanges.dispatchEvent(new Event('change'))
  })
}

export function editAutomationTask(
  id: string,
  update: Partial<Omit<AutomationTask, 'id'>>,
) {
  return updateAutomationTasks((tasks) => {
    if (!tasks.some((task) => task.id === id)) {
      throw new Error('此任务已删除，请返回任务列表。')
    }
    return tasks.map((task) => (task.id === id ? { ...task, ...update } : task))
  })
}

export function saveAutomationTaskRecording(
  id: string,
  recording: AutomationRecordingResult,
) {
  return updateAutomationTasks((tasks) => {
    const task = tasks.find((item) => item.id === id)
    if (!task) throw new Error('此任务已删除，请返回任务列表。')
    const latest = task.pendingRecording ?? task.recording
    if (latest?.sessionId === recording.sessionId) return tasks
    if (latest && latest.recordedAt > recording.recordedAt)
      throw new Error('该任务已有更新的录制结果。')
    return tasks.map((item) =>
      item.id === id ? { ...item, pendingRecording: recording } : item,
    )
  })
}

export function publishAutomationTaskRecording(id: string, sessionId: string) {
  return updateAutomationTasks((tasks) => {
    const task = tasks.find((item) => item.id === id)
    if (task?.pendingRecording?.sessionId !== sessionId) return tasks
    const { pendingRecording, ...current } = task
    return tasks.map((item) =>
      item.id === id ? { ...current, recording: pendingRecording } : item,
    )
  })
}
