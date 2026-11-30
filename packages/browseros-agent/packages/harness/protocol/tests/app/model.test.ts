import { expect, expectTypeOf, test } from 'bun:test'
import {
  CatalogModelSchema,
  MAX_CATALOG_MODELS,
  type ModelListParams,
  ModelListRequestSchema,
  ModelListResultSchema,
} from '../../src/app/model'
import fixture from './fixtures/model.json'

const result = fixture.response.result
const model = CatalogModelSchema.parse(result.models[0])
test('读取需要显式空参数，身份和选择只属于 Host', () => {
  expectTypeOf<{ profileId: string }>().not.toExtend<ModelListParams>()
  for (const params of [
    undefined,
    { profileId: 'guest' },
    { subjectId: 's' },
    { modelId: 'injected' },
  ])
    expect(
      ModelListRequestSchema.safeParse({ ...fixture.request, params }).success,
    ).toBe(false)
})
test('公开 Schema 逐层拒绝私有字段', () => {
  for (const value of [
    { ...result, endpoint: 'private' },
    { ...result, models: [{ ...model, credentialRef: 'private' }] },
    {
      ...result,
      models: [
        {
          ...model,
          capabilities: { ...model.capabilities, secret: 'private' },
        },
      ],
    },
  ])
    expect(ModelListResultSchema.safeParse(value).success).toBe(false)
})
test('拒绝重复引用、过量条目、非法容量及未发布版本的条目', () => {
  for (const value of [
    { ...result, models: [model, model] },
    {
      ...result,
      models: Array.from({ length: MAX_CATALOG_MODELS + 1 }, (_, i) => ({
        ...model,
        modelId: String(i),
      })),
    },
    { ...result, models: [{ ...model, providerRevision: 'r'.repeat(129) }] },
    {
      ...result,
      models: [
        {
          ...model,
          capabilities: { ...model.capabilities, maxOutputTokens: 0 },
        },
      ],
    },
    { ...result, catalogRevision: 0 },
    { ...result, catalogRevision: 1.5 },
  ])
    expect(ModelListResultSchema.safeParse(value).success).toBe(false)
})
