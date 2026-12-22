import { expect, test } from 'bun:test'
import { jobsParams, jobsResults } from '../../src/app/jobs'
import {
  HarnessRequestSchema,
  HarnessServerNotificationSchema,
} from '../../src/app/schema'
import { jobFixtures, jobTarget } from './fixtures/jobs'

test('任务中心拒绝任意主体、输入、目标替换和私有字段', () => {
  for (const { request } of Object.values(jobFixtures))
    for (const key of [
      'budget',
      'principal',
      'claimToken',
      'tool',
      'agentDefinitionId',
      'profileId',
      'input',
      'request',
      'maintain',
    ]) {
      expect(
        HarnessRequestSchema.safeParse({
          ...request,
          params: { ...(request.params as object), [key]: 'secret' },
        }).success,
      ).toBe(false)
    }
  expect(
    jobsParams['jobs/submit'].safeParse({
      ...(jobFixtures['jobs/submit'].request.params as object),
      text: '   ',
    }).success,
  ).toBe(false)
  expect(
    jobsParams['jobs/events/read'].safeParse({ ...jobTarget, afterSeq: -1 })
      .success,
  ).toBe(false)
  expect(jobsParams['jobs/list'].safeParse({ limit: 7 }).success).toBe(false)
})
test('任务事件必须连续，通知不携带目标', () => {
  const result = jobsResults['jobs/events/read'].parse(
    jobFixtures['jobs/events/read'].response.result,
  )
  expect(
    jobsResults['jobs/events/read'].safeParse({
      ...result,
      afterSeq: 1,
      throughSeq: 2,
    }).success,
  ).toBe(false)
  const notice = {
    jsonrpc: '2.0',
    method: 'jobs/changed',
    params: { status: 'changed' },
  } as const
  expect(HarnessServerNotificationSchema.parse(notice)).toEqual(notice)
  expect(
    HarnessServerNotificationSchema.safeParse({
      ...notice,
      params: { ...notice.params, ...jobTarget },
    }).success,
  ).toBe(false)
})
