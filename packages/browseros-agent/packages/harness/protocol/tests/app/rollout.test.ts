import { expect, test } from 'bun:test'
import { DiagnosticsExportResultSchema } from '../../src/app/diagnostics'
import {
  RolloutExportRequestSchema,
  RolloutExportSuccessResponseSchema,
  RolloutManifestSchema,
} from '../../src/app/rollout'
import diagnostics from './fixtures/diagnostics-export.json'
import fixture from './fixtures/rollout.json'

test('公开日志导出接受可选水位，拒绝调用者身份、路径和私有导出字段', () => {
  expect<unknown>(RolloutExportRequestSchema.parse(fixture.request)).toEqual(
    fixture.request,
  )
  expect(
    RolloutExportRequestSchema.safeParse({
      ...fixture.request,
      params: { threadId: 'thr_1' },
    }).success,
  ).toBe(true)
  for (const override of [
    { profileId: 'foreign' },
    { subjectId: 'foreign' },
    { path: '/tmp/data' },
    { throughSeq: -1 },
    { throughSeq: 0.5 },
    { includePrivate: true },
  ]) {
    expect(
      RolloutExportRequestSchema.safeParse({
        ...fixture.request,
        params: { ...fixture.request.params, ...override },
      }).success,
    ).toBe(false)
  }
  expect<unknown>(
    RolloutExportSuccessResponseSchema.parse(fixture.response),
  ).toEqual(fixture.response)
  expect(
    RolloutExportSuccessResponseSchema.safeParse({
      ...fixture.response,
      result: {
        ...fixture.response.result,
        artifact: diagnostics.response.result.artifact,
      },
    }).success,
  ).toBe(false)
  expect(
    DiagnosticsExportResultSchema.safeParse({
      artifact: fixture.response.result.artifact,
    }).success,
  ).toBe(false)
})

test('manifest 只公开所属窗口、配置版本与附件引用状态', () => {
  const { manifest } = fixture
  expect<unknown>(RolloutManifestSchema.parse(manifest)).toEqual(manifest)
  expect(
    RolloutManifestSchema.safeParse({ ...manifest, throughSeq: 1 }).success,
  ).toBe(false)
  expect(
    RolloutManifestSchema.safeParse({
      ...manifest,
      configurationVersions: [
        ...manifest.configurationVersions,
        ...manifest.configurationVersions,
      ],
    }).success,
  ).toBe(false)
  expect(
    RolloutManifestSchema.safeParse({
      ...manifest,
      configurationVersions: [
        { ...manifest.configurationVersions[0], settings: {} },
      ],
    }).success,
  ).toBe(false)
})
