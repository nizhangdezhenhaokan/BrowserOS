import { expect, test } from 'bun:test'
import {
  DiagnosticsReadRequestSchema,
  DiagnosticsReadResultSchema,
  DiagnosticsReadSuccessResponseSchema,
  MAX_DIAGNOSTIC_ENTRIES,
} from '../../src/app/diagnostics'
import fixture from './fixtures/diagnostics.json'

test('diagnostics/read 只接受 Thread 和有界条数', () => {
  const { request } = fixture
  expect<unknown>(DiagnosticsReadRequestSchema.parse(request)).toEqual(request)
  expect(
    DiagnosticsReadRequestSchema.safeParse({
      ...request,
      params: { threadId: 'thread-1' },
    }).success,
  ).toBe(true)
  for (const override of [
    { profileId: 'untrusted' },
    { subjectId: 'untrusted' },
    { hostEpoch: 'untrusted' },
    { threadId: '' },
    { limit: MAX_DIAGNOSTIC_ENTRIES + 1 },
    { limit: 0 },
    { limit: 2.5 },
  ]) {
    expect(
      DiagnosticsReadRequestSchema.safeParse({
        ...request,
        params: { ...request.params, ...override },
      }).success,
    ).toBe(false)
  }
})

test('诊断响应拒绝额外内部字段、自由文本与超量记录', () => {
  expect<unknown>(
    DiagnosticsReadSuccessResponseSchema.parse(fixture.response),
  ).toEqual(fixture.response)
  const { result } = fixture.response
  const first = result.entries[0]
  for (const override of [
    { message: 'secret' },
    { principal: { profileId: 'hidden' } },
    { state: 'arbitrary' },
    { event: { eventId: 'event-1', seq: 8, profileId: 'hidden' } },
    { model: { modelRequestId: 'm', attempt: 1, request: 'secret' } },
  ]) {
    expect(
      DiagnosticsReadResultSchema.safeParse({
        ...result,
        entries: [{ ...first, ...override }],
      }).success,
    ).toBe(false)
  }
  for (const override of [
    { entries: Array(MAX_DIAGNOSTIC_ENTRIES + 1).fill(first) },
    { entries: [] },
    { coverage: 'complete' },
    { droppedRecords: 1 },
  ]) {
    expect(
      DiagnosticsReadResultSchema.safeParse({ ...result, ...override }).success,
    ).toBe(false)
  }
})
