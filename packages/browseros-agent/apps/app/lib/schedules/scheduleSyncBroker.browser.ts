import { getAgentServerUrl } from '@/lib/browseros/helpers'
import {
  type ScheduledJobRow,
  toScheduledJob,
} from '@/modules/schedules/schedules.helpers'
import { bumpScheduleRevision } from '@/modules/schedules/schedules.revision'
import { ScheduleSyncBroker } from './scheduleSyncBroker'
import { synchronizeScheduledAlarms } from './synchronizeScheduledAlarms'

export function createScheduleSyncBroker(
  reportError: (error: unknown) => void,
): ScheduleSyncBroker {
  let previousJobs: string | undefined
  return new ScheduleSyncBroker({
    resolveServerUrl: getAgentServerUrl,
    fetch: (input, init) => fetch(input, init),
    reportError,
    synchronize: async (serverUrl, signal) => {
      const response = await fetch(`${serverUrl}/scheduled-jobs`, { signal })
      if (!response.ok) throw new Error(`读取定时任务失败 (${response.status})`)
      const { jobs } = (await response.json()) as { jobs: ScheduledJobRow[] }
      signal.throwIfAborted()
      if (!Array.isArray(jobs)) throw new Error('定时任务列表响应无效')
      await synchronizeScheduledAlarms(jobs.map(toScheduledJob), {
        getAll: () => chrome.alarms.getAll(),
        get: (name) => chrome.alarms.get(name),
        clear: (name) => chrome.alarms.clear(name),
        create: (name, info) => chrome.alarms.create(name, info),
      })
      signal.throwIfAborted()
      const nextJobs = JSON.stringify(jobs)
      if (nextJobs !== previousJobs) {
        await bumpScheduleRevision()
        previousJobs = nextJobs
      }
    },
  })
}
