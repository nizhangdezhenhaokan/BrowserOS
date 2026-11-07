import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import {
  createPaginationResultSchema,
  PaginationCursorSchema,
  PaginationLimitSchema,
  PaginationParamsSchema,
  PaginationResultSchema,
} from '../../src/app/common'
import fixtures from './fixtures/pagination.json'

/** 分页参数只有数据格式约束，默认值和业务上限由服务端决定。 */
describe('分页参数', () => {
  test.each([{}, { limit: 1 }, { cursor: 'page:2' }, fixtures.params])(
    '有效参数 %# 不会被填充或转换',
    (params) => {
      expect<unknown>(PaginationParamsSchema.parse(params)).toEqual(params)
    },
  )

  test('支持安全整数范围，具体页大小上限由服务端限制', () => {
    expect(PaginationLimitSchema.parse(Number.MAX_SAFE_INTEGER)).toBe(
      Number.MAX_SAFE_INTEGER,
    )
  })

  test.each([
    0,
    -1,
    0.5,
    Number.MAX_SAFE_INTEGER + 1,
    NaN,
    Infinity,
    '20',
    null,
  ])('拒绝无效 limit %s', (limit) =>
    expect(PaginationParamsSchema.safeParse({ limit }).success).toBe(false),
  )

  test.each([
    { limit: undefined },
    { cursor: '' },
    { cursor: 12 },
    { cursor: null },
    { cursor: undefined },
    { afterSeq: 12 },
    { profileId: 'other-profile' },
  ])('拒绝错误字段、事件序号和身份选择 %#', (params) => {
    expect(PaginationParamsSchema.safeParse(params).success).toBe(false)
  })

  test('拒绝数组形式的分页参数', () => {
    expect(PaginationParamsSchema.safeParse([]).success).toBe(false)
  })

  test('游标按不透明字符串原样保留', () => {
    const cursor = '  Page/ABC+=  '
    expect(PaginationCursorSchema.parse(cursor)).toBe(cursor)
    expect(PaginationParamsSchema.parse({ cursor }).cursor).toBe(cursor)
  })
})

/** nextCursor 明确表示分页是否结束，空数据页也可能有后续页。 */
describe('通用分页结果', () => {
  test.each([fixtures.page, fixtures.lastPage, fixtures.emptyContinuedPage])(
    '有效结果 %# 可通过 JSON 往返',
    (page) => {
      const parsed = PaginationResultSchema.parse(page)
      expect<unknown>(parsed).toEqual(page)
      expect<unknown>(
        PaginationResultSchema.parse(JSON.parse(JSON.stringify(parsed))),
      ).toEqual(page)
    },
  )

  test.each([
    {},
    { items: [] },
    { nextCursor: null },
    { items: [], nextCursor: undefined },
    { items: [], nextCursor: '' },
    { items: [], nextCursor: 12 },
    { items: {}, nextCursor: null },
    { items: [Infinity], nextCursor: null },
    { items: [], nextCursor: null, total: 0 },
  ])('拒绝缺失字段和不合法的分页结果 %#', (page) => {
    expect(PaginationResultSchema.safeParse(page).success).toBe(false)
  })

  test('通用结果可以承载不同合法 JSON 项目', () => {
    const page = {
      items: [null, 0, false, 'text', { nested: [1, 2] }],
      nextCursor: null,
    }
    expect<unknown>(PaginationResultSchema.parse(page)).toEqual(page)
  })
})

/** 业务 Schema 决定项目字段，分页工厂保留项目类型及 JSON 边界。 */
describe('业务分页工厂', () => {
  const ItemSchema = z.strictObject({
    id: z.string().min(1),
    title: z.string(),
  })
  const PageSchema = createPaginationResultSchema(ItemSchema)

  test('细化项目类型，并保持原输入数据', () => {
    const input = structuredClone(fixtures.page)
    const before = structuredClone(input)
    const page = PageSchema.parse(input)
    expect(page.items[0].title).toBe('第一页')
    expect(input).toEqual(before)
  })

  test.each(
    [
      [{ id: 'item-1' }],
      [{ id: 'item-1', title: 123 }],
      [{ id: 'item-1', title: 'text', extra: true }],
    ].map((items) => ({ items })),
  )('拒绝不满足业务字段要求的项目 %#', ({ items }) => {
    const result = PageSchema.safeParse({ items, nextCursor: null })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) => issue.path[0] === 'items' && issue.path[1] === 0,
        ),
      ).toBe(true)
    }
  })

  test('支持字符串项目 Schema', () => {
    const page = createPaginationResultSchema(z.string()).parse({
      items: ['a', 'b'],
      nextCursor: null,
    })
    expect(page.items.join(',')).toBe('a,b')
  })

  test('业务转换后仍须为合法 JSON，拒绝数字溢出', () => {
    const schema = createPaginationResultSchema(
      z.number().transform((number) => number * 2),
    )
    expect(
      schema.safeParse({ items: [Number.MAX_VALUE], nextCursor: null }).success,
    ).toBe(false)
  })
})
