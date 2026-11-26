import { isIntervalSchedule } from '@browseros/shared/schedules'
import { getAgentServerUrl } from '@/lib/browseros/helpers'
import { onScheduleMessage } from '@/lib/messaging/schedules/scheduleMessages'
import { buildScheduledTaskMessage } from '@/lib/schedules/buildScheduledTaskMessage'
import {
  createAlarmFromJob,
  createRepeatAlarmFromJob,
  getNextCalendarTrigger,
  getScheduledAlarmJobId,
  getScheduledAlarmName,
  getScheduledRepeatAlarmName,
} from '@/lib/schedules/createAlarmFromJob'
import { getChatServerResponse } from '@/lib/schedules/getChatServerResponse'
import type {
  ScheduledJob,
  ScheduledJobRun,
} from '@/lib/schedules/scheduleTypes'
import { synchronizeScheduledAlarms } from '@/lib/schedules/synchronizeScheduledAlarms'
import {
  listScheduledJobRunsOrNull,
  listScheduledJobsOrNull,
  putScheduledJob,
  putScheduledJobRun,
} from '@/modules/schedules/schedules.api'
import { applyLastRunAt } from '@/modules/schedules/schedules.helpers'
import { requestSkills, type SkillCatalog } from '@/modules/skills/skills.api'

const STALE_TIMEOUT_MS = 10 * 60 * 1000 // 10 minutes
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000
const STARTUP_RETRY_ALARM = 'scheduled-startup-retry'

const runAbortControllers = new Map<string, AbortController>()
const activeJobs = new Set<string>()

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function runAgentWithRetries(
  job: ScheduledJob,
  message: string,
  signal: AbortSignal,
  retryLog: string[],
) {
  const maxRetries = job.maxRetries ?? 0
  const taskMentions = job.skillMentions?.filter(
    ({ automationSessionId }) => !!automationSessionId,
  )
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted()
    try {
      return await getChatServerResponse({
        message,
        ...(taskMentions?.length ? { skillMentions: taskMentions } : {}),
        signal,
        providerId: job.providerId,
      })
    } catch (error) {
      if (signal.aborted || attempt > maxRetries) throw error
      retryLog.push(`第 ${attempt} 次执行异常：${errorText(error)}`)
    }
  }
}

function missedTrigger(job: ScheduledJob, now: number): number | undefined {
  const today = new Date(now).setHours(0, 0, 0, 0)
  const calendar = getNextCalendarTrigger(job, today - 1)
  if (
    calendar !== undefined &&
    calendar <= now &&
    Date.parse(job.createdAt) <= calendar
  ) {
    return calendar
  }
  if (isIntervalSchedule(job.scheduleType) && job.scheduleInterval) {
    const interval =
      job.scheduleInterval * (job.scheduleType === 'hourly' ? 60 : 1) * 60_000
    if (Date.parse(job.createdAt) + interval <= now)
      return now - TWENTY_FOUR_HOURS_MS
  }
}

export const scheduledJobRuns = async () => {
  // Every read below distinguishes an unreachable server from an empty list.
  // Treating the two alike would look like "nothing is scheduled": alarms would
  // not be rebuilt on startup and schedules would quietly stop firing, with no
  // failed run to show for it. Skipping the pass instead leaves the next
  // startup to retry.
  const cleanupStaleJobRuns = async () => {
    const current = await listScheduledJobRunsOrNull()
    if (current === null) return
    const now = Date.now()

    const stale = current.filter(
      (run) =>
        run.status === 'running' &&
        now - new Date(run.startedAt).getTime() > STALE_TIMEOUT_MS,
    )

    for (const run of stale) {
      await putScheduledJobRun({
        ...run,
        status: 'failed',
        completedAt: new Date().toISOString(),
        result: 'Job timed out!',
      })
    }
  }

  const createJobRun = async (
    jobId: string,
    status: ScheduledJobRun['status'],
  ): Promise<ScheduledJobRun> => {
    // Trimming to the per-job cap happens on the server now, so creating a run
    // no longer has to rewrite the job's whole history to stay bounded.
    const jobRun: ScheduledJobRun = {
      id: crypto.randomUUID(),
      jobId,
      startedAt: new Date().toISOString(),
      status,
    }

    await putScheduledJobRun(jobRun)
    return jobRun
  }

  // Takes the run rather than its id: the caller already holds it, and merging
  // locally avoids re-reading a list to update one row.
  const updateJobRun = async (
    run: ScheduledJobRun,
    updates: Partial<Omit<ScheduledJobRun, 'id' | 'jobId' | 'startedAt'>>,
  ) => {
    await putScheduledJobRun({ ...run, ...updates })
  }

  // Takes an id, not the job: a snapshot captured before the run would be
  // minutes stale by the time this writes, and putting it back would revert any
  // edit made while the run was going.
  const updateJobLastRunAt = async (jobId: string) => {
    const jobs = await listScheduledJobsOrNull()
    if (jobs === null) return

    const updated = applyLastRunAt(jobs, jobId, new Date().toISOString())
    if (updated) await putScheduledJob(updated)
  }

  const runScheduledJob = async (job: ScheduledJob): Promise<void> => {
    const jobRun = await createJobRun(job.id, 'running')
    const abortController = new AbortController()
    const { signal } = abortController
    runAbortControllers.set(jobRun.id, abortController)

    const retryLog: string[] = []
    let outcome: Partial<ScheduledJobRun>
    try {
      let message = job.query
      if (job.skillIds?.length) {
        let catalog: SkillCatalog
        try {
          catalog = await requestSkills<SkillCatalog>(
            await getAgentServerUrl(),
            '',
            'GET',
            undefined,
            signal,
          )
        } catch (error) {
          throw new Error(`无法读取任务指定的技能：${errorText(error)}`)
        }
        message = buildScheduledTaskMessage(
          job.query,
          job.skillIds,
          catalog.skills,
        )
      }
      const response = await runAgentWithRetries(job, message, signal, retryLog)
      signal.throwIfAborted()

      // A model can report a tool failure as a normal final message. Preserve
      // the execution log but mark an unrecovered credential error as failed.
      const credentialError = response.toolCalls
        .filter((call) => call.name === 'request_credentials')
        .at(-1)?.error

      outcome = {
        status: credentialError ? 'failed' : 'completed',
        result: response.text || credentialError,
        finalResult: response.finalResult,
        executionLog: [...retryLog, response.executionLog]
          .filter(Boolean)
          .join('\n\n'),
        toolCalls: response.toolCalls,
        error: credentialError,
      }
    } catch (error) {
      const failure = signal.aborted ? 'Cancelled by user' : errorText(error)
      outcome = {
        status: 'failed',
        result: failure,
        error: failure,
        executionLog: retryLog.length
          ? [...retryLog, failure].join('\n\n')
          : undefined,
      }
    }

    try {
      await updateJobRun(jobRun, {
        ...outcome,
        completedAt: new Date().toISOString(),
      })
    } finally {
      runAbortControllers.delete(jobRun.id)
      await updateJobLastRunAt(job.id)
    }
  }

  async function executeScheduledJob(job: ScheduledJob) {
    if (activeJobs.has(job.id)) return
    activeJobs.add(job.id)
    try {
      await runScheduledJob(job)
    } finally {
      activeJobs.delete(job.id)
    }
  }

  async function runCalendarOrStartupTrigger(
    job: ScheduledJob,
    triggeredAt: number,
  ) {
    await createRepeatAlarmFromJob(job, triggeredAt)
    await executeScheduledJob(job)
  }

  let restoringSchedules = false
  async function restoreSavedSchedules() {
    if (restoringSchedules) return
    restoringSchedules = true
    try {
      await cleanupStaleJobRuns()
      const jobs = await listScheduledJobsOrNull()
      if (jobs === null) return
      await synchronizeScheduledAlarms(jobs, chrome.alarms)
      const runs = await listScheduledJobRunsOrNull()
      if (runs === null) return

      const now = Date.now()
      for (const job of jobs) {
        if (!job.enabled || job.scheduleType === 'startup') continue
        const due = missedTrigger(job, now)
        if (due === undefined) continue
        const alreadyRun = runs.some(
          (run) =>
            run.jobId === job.id &&
            (run.status === 'running' || Date.parse(run.startedAt) >= due),
        )
        if (!alreadyRun) await runCalendarOrStartupTrigger(job, due)
      }
    } finally {
      restoringSchedules = false
    }
  }

  let startupInProgress = false
  let startupHandled = false

  async function runStartupJobs() {
    if (startupInProgress || startupHandled) return
    startupInProgress = true
    try {
      const jobs = await listScheduledJobsOrNull()
      if (jobs === null) {
        await chrome.alarms.create(STARTUP_RETRY_ALARM, {
          delayInMinutes: 1,
          persistAcrossSessions: false,
        })
        return
      }
      startupHandled = true
      await chrome.alarms.clear(STARTUP_RETRY_ALARM)
      const triggeredAt = Date.now()
      for (const job of jobs) {
        if (job.enabled && job.scheduleType === 'startup') {
          await runCalendarOrStartupTrigger(job, triggeredAt)
        }
      }
    } finally {
      startupInProgress = false
    }
  }

  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === STARTUP_RETRY_ALARM) return runStartupJobs()
    const jobId = getScheduledAlarmJobId(alarm.name)
    if (!jobId) return
    const jobs = await listScheduledJobsOrNull()
    if (jobs === null) return
    const job = jobs.find((item) => item.id === jobId)
    if (!job?.enabled) return

    const calendarTrigger = getNextCalendarTrigger(job, alarm.scheduledTime - 1)
    if (alarm.name === getScheduledRepeatAlarmName(job)) {
      // A calendar trigger takes precedence if both alarms are due at the same time.
      if (calendarTrigger !== alarm.scheduledTime)
        await executeScheduledJob(job)
    } else if (alarm.name === getScheduledAlarmName(jobId)) {
      if (isIntervalSchedule(job.scheduleType)) {
        await executeScheduledJob(job)
      } else if (job.scheduleType !== 'startup') {
        // Rearm the one-shot calendar alarm before starting a potentially long run.
        await createAlarmFromJob(job)
        if (calendarTrigger === alarm.scheduledTime) {
          await runCalendarOrStartupTrigger(job, alarm.scheduledTime)
        }
      }
    }
  })

  onScheduleMessage('runScheduledJob', async ({ data }) => {
    try {
      const jobs = await listScheduledJobsOrNull()
      if (jobs === null)
        throw new Error('无法连接智能体服务，暂时无法读取定时任务')
      const job = jobs.find((item) => item.id === data.jobId)
      if (!job) throw new Error('该定时任务不存在或已被删除')
      if (!job.enabled) throw new Error('该定时任务已暂停，请先启用')
      await executeScheduledJob(job)
      return { success: true }
    } catch (e) {
      return {
        success: false,
        error: e instanceof Error ? e.message : String(e),
      }
    }
  })

  onScheduleMessage('cancelScheduledJobRun', async ({ data }) => {
    const controller = runAbortControllers.get(data.runId)
    if (!controller) {
      return { success: false, error: 'Run not found or already completed' }
    }
    controller.abort()
    return { success: true }
  })

  chrome.runtime.onStartup.addListener(async () => {
    await Promise.all([restoreSavedSchedules(), runStartupJobs()])
  })

  chrome.runtime.onInstalled.addListener(restoreSavedSchedules)
}
