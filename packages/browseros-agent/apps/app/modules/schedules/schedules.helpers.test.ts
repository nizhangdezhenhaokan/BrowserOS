import { describe, expect, it } from 'bun:test'
import { buildScheduledAutomationTask } from '@/lib/schedules/buildScheduledTaskMessage'
import type {
  ScheduledJob,
  ScheduledJobRun,
} from '@/lib/schedules/scheduleTypes'
import {
  getScheduledTaskContent,
  getScheduledTaskFormValues,
  scheduledTaskFormSchema,
} from '@/screens/scheduled-tasks/scheduled-task-form'
import {
  applyLastRunAt,
  getScheduledJobRunResult,
  type ScheduledJobRow,
  type ScheduledJobRunRow,
  toScheduledJob,
  toScheduledJobPayload,
  toScheduledJobRun,
  toScheduledJobRunPayload,
} from './schedules.helpers'

const ISO = '2026-01-02T03:04:05.000Z'
const EPOCH = Date.parse(ISO)

function jobRow(overrides: Partial<ScheduledJobRow> = {}): ScheduledJobRow {
  return {
    id: 'job-1',
    name: 'Morning digest',
    query: 'summarise my inbox',
    scheduleType: 'daily',
    scheduleTime: '09:00',
    scheduleInterval: null,
    enabled: true,
    providerId: null,
    lastRunAt: null,
    createdAt: EPOCH,
    updatedAt: EPOCH,
    ...overrides,
  }
}

function runRow(
  overrides: Partial<ScheduledJobRunRow> = {},
): ScheduledJobRunRow {
  return {
    id: 'run-1',
    jobId: 'job-1',
    status: 'completed',
    startedAt: EPOCH,
    completedAt: null,
    result: null,
    finalResult: null,
    executionLog: null,
    toolCalls: null,
    error: null,
    ...overrides,
  }
}

describe('getScheduledJobRunResult', () => {
  it('prefers the final result over intermediate execution text', () => {
    const run = toScheduledJobRun(
      runRow({ result: '正在读取数据', finalResult: '已生成报告' }),
    )

    expect(getScheduledJobRunResult(run)).toBe('已生成报告')
  })

  it('shows the failure reason and supports older records without a final result', () => {
    const failed = toScheduledJobRun(
      runRow({ status: 'failed', result: '正在读取数据', error: '连接失败' }),
    )
    const olderRun = toScheduledJobRun(runRow({ result: '已生成报告' }))

    expect(getScheduledJobRunResult(failed)).toBe('连接失败')
    expect(getScheduledJobRunResult(olderRun)).toBe('已生成报告')
  })
})

describe('toScheduledJob', () => {
  // The database holds epoch integers; the extension has always held ISO
  // strings and every consumer parses them that way.
  it('converts epoch times back to ISO strings', () => {
    const job = toScheduledJob(jobRow({ lastRunAt: EPOCH }))

    expect(job.createdAt).toBe(ISO)
    expect(job.lastRunAt).toBe(ISO)
  })

  it('turns absent columns into undefined rather than null', () => {
    const job = toScheduledJob(jobRow())

    expect(job.lastRunAt).toBeUndefined()
    expect(job.providerId).toBeUndefined()
    expect(job.scheduleInterval).toBeUndefined()
  })

  it('defaults old jobs to no selected skills and round-trips selections', () => {
    expect(toScheduledJob(jobRow()).skillIds).toEqual([])
    const job = toScheduledJob(jobRow({ skillIds: ['finance', 'summary'] }))
    expect(toScheduledJobPayload(job).skillIds).toEqual(['finance', 'summary'])
    expect(toScheduledJobPayload({ ...job, skillIds: [] }).skillIds).toEqual([])
  })

  it('keeps a recorded task selected when editing and re-saving a returned job', () => {
    const task = {
      id: '32db7548-b731-4b62-b376-3494d08d5013',
      name: '已录制的账单查询',
      automationSessionId: 'ready-capture',
    }
    const content = buildScheduledAutomationTask(task)
    const job = toScheduledJob(jobRow({ ...content, skillIds: [] }))
    const values = getScheduledTaskFormValues(job)
    expect(values.taskType).toBe('skill')
    expect(values.skillTarget).toEqual({ kind: 'automation', task })
    expect(getScheduledTaskContent(values)).toEqual({
      ...content,
      skillIds: [],
    })
  })

  it('keeps both inline reference types when validating and saving a prompt', () => {
    const query = '  用已录制的账单查询取数，再用财务取数核对。'
    const automation = {
      skillId: '32db7548-b731-4b62-b376-3494d08d5013',
      name: '已录制的账单查询',
      start: query.indexOf('已录制的账单查询'),
      automationSessionId: 'ready-capture',
    }
    const skill = {
      skillId: 'finance',
      name: '财务取数',
      start: query.indexOf('财务取数'),
    }
    const job = toScheduledJob(
      jobRow({
        query,
        skillIds: [skill.skillId],
        skillMentions: [automation, skill],
      }),
    )
    const values = scheduledTaskFormSchema.parse(
      getScheduledTaskFormValues(job),
    )
    expect(values.taskType).toBe('prompt')
    const content = getScheduledTaskContent(values)
    expect(content.skillIds).toEqual([skill.skillId])
    expect(content.query).toBe(query.trim())
    expect(content.skillMentions).toEqual([
      { ...automation, start: automation.start - 2 },
      { ...skill, start: skill.start - 2 },
    ])
  })
})

describe('toScheduledJobPayload', () => {
  it('leaves the id out of the body', () => {
    const job = toScheduledJob(jobRow())
    expect('id' in toScheduledJobPayload(job)).toBe(false)
  })

  it('converts ISO times to epoch', () => {
    const job = toScheduledJob(jobRow({ lastRunAt: EPOCH }))
    const payload = toScheduledJobPayload(job)

    expect(payload.lastRunAt).toBe(EPOCH)
    expect(payload.createdAt).toBe(EPOCH)
  })

  it('drops an unparseable time rather than sending NaN', () => {
    const job = { ...toScheduledJob(jobRow()), createdAt: 'whenever' }
    expect(toScheduledJobPayload(job as ScheduledJob).createdAt).toBeUndefined()
  })
})

describe('toScheduledJobRun', () => {
  it('keeps the tool call log intact', () => {
    const toolCalls = [
      {
        id: 'call-1',
        name: 'browser_navigate',
        input: { url: 'https://example.com' },
        timestamp: ISO,
      },
    ]

    expect(toScheduledJobRun(runRow({ toolCalls })).toolCalls).toEqual(
      toolCalls,
    )
  })

  it('converts start and completion times to ISO', () => {
    const run = toScheduledJobRun(runRow({ completedAt: EPOCH }))

    expect(run.startedAt).toBe(ISO)
    expect(run.completedAt).toBe(ISO)
  })

  it('leaves an unfinished run without a completion time', () => {
    expect(toScheduledJobRun(runRow()).completedAt).toBeUndefined()
  })
})

describe('toScheduledJobRunPayload', () => {
  // startedAt is required by the server, so it cannot be dropped the way an
  // optional field can when it fails to parse.
  it('falls back to now when the start time is unusable', () => {
    const run = { ...toScheduledJobRun(runRow()), startedAt: 'whenever' }
    const payload = toScheduledJobRunPayload(run as ScheduledJobRun)

    expect(typeof payload.startedAt).toBe('number')
    expect(Number.isNaN(payload.startedAt)).toBe(false)
  })

  it('round-trips a run through both conversions', () => {
    const run = toScheduledJobRun(runRow({ completedAt: EPOCH }))
    const payload = toScheduledJobRunPayload(run)

    expect(payload.startedAt).toBe(EPOCH)
    expect(payload.completedAt).toBe(EPOCH)
    expect(payload.jobId).toBe('job-1')
  })
})

describe('applyLastRunAt', () => {
  const AT = '2026-02-03T00:00:00.000Z'

  // A run can last minutes, and the job is editable throughout. Recording that
  // it finished must not carry back the copy read before it started.
  it('applies to the current copy, not an earlier one', () => {
    const before = toScheduledJob(jobRow({ name: 'Old name' }))
    const current = [toScheduledJob(jobRow({ name: 'Renamed mid-run' }))]

    const updated = applyLastRunAt(current, before.id, AT)

    expect(updated).toMatchObject({ name: 'Renamed mid-run', lastRunAt: AT })
  })

  it('keeps an edit made to any field while the run was going', () => {
    const current = [
      toScheduledJob(
        jobRow({
          enabled: false,
          query: 'changed',
          providerId: 'other',
          skillIds: ['new-skill'],
        }),
      ),
    ]

    expect(applyLastRunAt(current, 'job-1', AT)).toMatchObject({
      enabled: false,
      query: 'changed',
      providerId: 'other',
      skillIds: ['new-skill'],
    })
  })

  it('returns null when the job was deleted during the run', () => {
    expect(applyLastRunAt([], 'job-1', AT)).toBeNull()
  })
})
