import { expect, test } from 'bun:test'
import {
  ServiceCatalogChangedNotificationSchema,
  ServiceWatchRequestSchema,
} from '../../src/app/service-catalog'
import {
  SkillListRequestSchema,
  SkillListSuccessResponseSchema,
  SkillReadRequestSchema,
  SkillReadSuccessResponseSchema,
} from '../../src/app/skill'
import { skill } from './fixtures/skill'

test('签名技能目录拒绝身份、路径、越界分页、重复项和带数据的提示', () => {
  const { request, response } = skill.list
  for (const params of [
    { path: 'file' },
    { subjectId: 's' },
    { catalogRevision: 2 },
    { offset: 0, catalogRevision: 2 },
    { offset: 32, catalogRevision: 2 },
  ]) {
    expect(
      SkillListRequestSchema.safeParse({ ...request, params }).success,
    ).toBe(false)
    expect(
      ServiceWatchRequestSchema.safeParse({ ...skill.watch.request, params })
        .success,
    ).toBe(false)
  }
  const [item] = response.result.items
  for (const change of [
    { items: [item, item] },
    { nextOffset: 2 },
    { items: [{ ...item, path: 'private' }] },
  ])
    expect(
      SkillListSuccessResponseSchema.safeParse({
        ...response,
        result: { ...response.result, ...change },
      }).success,
    ).toBe(false)
  expect(
    ServiceCatalogChangedNotificationSchema.safeParse({
      jsonrpc: '2.0',
      method: 'service/catalog/changed',
      params: { status: 'changed', entries: [] },
    }).success,
  ).toBe(false)
})
test('正文严格绑定原引用并核对实际 JSON 容量及有效 Unicode', () => {
  const { request, response } = skill.read
  for (const change of [
    { skillId: '../test' },
    { file: 'local' },
    { revision: undefined },
    { digest: 'abc' },
    { catalogRevision: 0 },
  ])
    expect(
      SkillReadRequestSchema.safeParse({
        ...request,
        params: { ...request.params, ...change },
      }).success,
    ).toBe(false)
  for (const body of ['\u0000'.repeat(950), '📚'.repeat(1400), '\ud800'])
    expect(
      SkillReadSuccessResponseSchema.safeParse({
        ...response,
        result: { ...response.result, body },
      }).success,
    ).toBe(false)
})
