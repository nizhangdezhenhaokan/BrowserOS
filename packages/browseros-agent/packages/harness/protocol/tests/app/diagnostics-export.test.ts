import { expect, test } from 'bun:test'
import {
  DiagnosticsExportPackageSchema,
  DiagnosticsExportRequestSchema,
  DiagnosticsExportSuccessResponseSchema,
} from '../../src/app/diagnostics'
import readFixture from './fixtures/diagnostics.json'
import fixture from './fixtures/diagnostics-export.json'

test('导出 RPC 只接收 Thread 与条数，引用只公开下载元数据', () => {
  expect<unknown>(
    DiagnosticsExportRequestSchema.parse(fixture.request),
  ).toEqual(fixture.request)
  expect<unknown>(
    DiagnosticsExportSuccessResponseSchema.parse(fixture.response),
  ).toEqual(fixture.response)
  for (const override of [
    { profileId: 'other-profile' },
    { subjectId: 'other-subject' },
    { path: 'local/file' },
    { limit: 65 },
    { limit: 0 },
  ]) {
    expect(
      DiagnosticsExportRequestSchema.safeParse({
        ...fixture.request,
        params: { ...fixture.request.params, ...override },
      }).success,
    ).toBe(false)
  }
  for (const override of [
    { artifactId: '../secret' },
    { path: 'local/file' },
    { downloadUrl: 'https://invalid.test' },
    { mediaType: 'text/html' },
    { byteLength: 0 },
    { expiresAt: -1 },
  ]) {
    expect(
      DiagnosticsExportSuccessResponseSchema.safeParse({
        ...fixture.response,
        result: {
          artifact: { ...fixture.response.result.artifact, ...override },
        },
      }).success,
    ).toBe(false)
  }
})

test('诊断包使用独立格式版本和已有脱敏快照契约', () => {
  const manifest = { version: 1, kind: 'thread-diagnostics', createdAt: 123 }
  const diagnostics = readFixture.response.result
  const payload = { manifest, diagnostics }
  expect<unknown>(DiagnosticsExportPackageSchema.parse(payload)).toEqual(
    payload,
  )
  expect(
    DiagnosticsExportPackageSchema.safeParse({
      ...payload,
      manifest: { ...manifest, version: 2 },
    }).success,
  ).toBe(false)
  expect(
    DiagnosticsExportPackageSchema.safeParse({
      ...payload,
      diagnostics: {
        ...diagnostics,
        entries: [{ ...diagnostics.entries[0], message: 'secret' }],
      },
    }).success,
  ).toBe(false)
})
