import { describe, expect, test } from 'bun:test'
import type { ToolDescriptor } from '@browseros/harness-core-api/ports/tool-executor'
import { prepareToolSchema } from '../../src/tools/tool-schema'

/** 从真实描述类型准备校验器，测试异常由显式失败结果报告。 */
function prepare(
  schema: ToolDescriptor['inputSchema'],
  target: 'arguments' | 'output' = 'arguments',
) {
  const result = prepareToolSchema(schema, target)
  if (!result.ok) throw new Error(result.issues.join('\n'))
  return result.schema
}

describe('工具 Schema 准备', () => {
  test.each([
    ['未知根关键字', { $ref: '#/$defs/node' }, 'argumentsSchema.$ref'],
    [
      '未知嵌套关键字',
      { type: 'array', items: { type: 'string', minLength: 2 } },
      'argumentsSchema.items.minLength',
    ],
    ['类型数组', { type: ['string', 'null'] }, 'argumentsSchema.type'],
    ['布尔子 Schema', { type: 'array', items: false }, 'argumentsSchema.items'],
    [
      '错误位置',
      { type: 'string', required: ['name'] },
      'argumentsSchema.required',
    ],
    ['缺少类型', { const: 'open' }, 'argumentsSchema.const'],
    ['少于两个分支', { oneOf: [{ type: 'string' }] }, 'argumentsSchema.oneOf'],
    ['type 和 oneOf', { type: 'string', oneOf: [{}, {}] }, 'argumentsSchema'],
    [
      'oneOf 旁边的约束',
      { oneOf: [{}, {}], items: {} },
      'argumentsSchema.items',
    ],
    [
      '无声明的必填字段',
      { type: 'object', required: ['toString'] },
      'argumentsSchema.required',
    ],
    [
      '错误的额外属性类型',
      { type: 'object', additionalProperties: { type: 'string' } },
      'argumentsSchema.additionalProperties',
    ],
    [
      '错误的枚举类型',
      { type: 'number', enum: [1, '2'] },
      'argumentsSchema.enum',
    ],
    ['空枚举', { type: 'integer', enum: [] }, 'argumentsSchema.enum'],
    [
      'const 与枚举冲突',
      { type: 'integer', enum: [1, 2], const: 3 },
      'argumentsSchema.const',
    ],
    ['错误的标注类型', { title: 1 }, 'argumentsSchema.title'],
  ] as const)('拒绝%s', (_label, schema, path) => {
    const result = prepareToolSchema(schema, 'arguments')
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('应拒绝错误 Schema')
    expect(result.issues.some((issue) => issue.startsWith(path))).toBe(true)
  })

  test('准备时固定 Schema，返回的错误带输入或输出位置', () => {
    const source = { type: 'object', properties: { id: { type: 'integer' } } }
    const schema = prepare(source, 'output')
    source.properties.id.type = 'string'

    expect(schema.validate({ id: 2 }).ok).toBe(true)
    expect(schema.validate({ id: '2' })).toEqual({
      ok: false,
      issues: ['output.id 必须是 integer 值'],
    })
    expect(prepareToolSchema(source, 'output').ok).toBe(true)
  })

  test('拒绝 Schema 中的访问器、循环和负零，不读取 getter', () => {
    let reads = 0
    const withGetter = {
      type: 'object',
      get properties() {
        reads++
        return {}
      },
    }
    const cyclic: Record<string, ToolDescriptor['inputSchema'] | string> = {
      type: 'array',
    }
    cyclic.items = cyclic

    for (const schema of [withGetter, cyclic, { default: { n: -0 } }]) {
      expect(prepareToolSchema(schema, 'output')).toEqual({
        ok: false,
        issues: ['output Schema 必须是无损 JSON'],
      })
    }
    expect(reads).toBe(0)
  })
})

describe('工具值校验和快照', () => {
  test('支持严格标量、标注 Schema 和 JSON null，保留原始数据', () => {
    expect(
      prepare({ type: 'null', const: null }, 'output').validate(null),
    ).toEqual({ ok: true, value: null })
    expect(prepare({ type: 'integer' }).validate(1.5).ok).toBe(false)
    expect(prepare({ type: 'number' }).validate('1').ok).toBe(false)
    expect(prepare({ type: 'boolean', enum: [false] }).validate(false).ok).toBe(
      true,
    )
    expect(
      prepare({ title: '可选值', default: 2 }).validate([{}, 'value']),
    ).toEqual({ ok: true, value: [{}, 'value'] })
  })

  test('检查嵌套项、必填和封闭属性，保留路径和无默认填充的语义', () => {
    const schema = prepare({
      type: 'object',
      properties: {
        entries: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              'action.name': { type: 'string', enum: ['add', 'list'] },
            },
            required: ['action.name'],
          },
        },
        count: { type: 'integer', default: 1 },
      },
      required: ['entries'],
      additionalProperties: false,
    })
    const correct = { entries: [{ 'action.name': 'list' }] }
    expect(schema.validate(correct)).toEqual({ ok: true, value: correct })
    expect(
      schema.validate({
        entries: [{ 'action.name': 'delete' }, {}],
        other: true,
      }),
    ).toEqual({
      ok: false,
      issues: [
        'arguments.other 是未声明属性',
        'arguments.entries[0]["action.name"] 不匹配 enum',
        'arguments.entries[1]["action.name"] 是必填属性',
      ],
    })
    expect(schema.validate({}).ok).toBe(false)
    expect(prepare({ type: 'object' }).validate({ extra: true }).ok).toBe(true)
    expect(prepare({ type: 'array' }).validate([null, 2]).ok).toBe(true)
  })

  test('oneOf 只接受一个匹配，零匹配和多匹配都失败', () => {
    const schema = prepare({ oneOf: [{ type: 'number' }, { type: 'integer' }] })
    expect(schema.validate(1.5).ok).toBe(true)
    expect(schema.validate(1)).toEqual({
      ok: false,
      issues: ['arguments 必须恰好匹配一个 oneOf 分支，实际匹配 2 个'],
    })
    expect(schema.validate(null)).toEqual({
      ok: false,
      issues: ['arguments 必须恰好匹配一个 oneOf 分支，实际匹配 0 个'],
    })
  })

  test('通过空 Schema 仍拒绝非无损 JSON，拒绝前不访问 getter', () => {
    const schema = prepare({})
    let reads = 0
    const withGetter = {
      get field() {
        reads++
        return 'x'
      },
    }
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const hidden = Object.defineProperty({}, 'hidden', { value: 1 })
    const sparse = new Array(2)
    const explosive = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('trap')
        },
      },
    )
    for (const invalid of [
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      new Map(),
      { n: -0 },
      withGetter,
      cyclic,
      hidden,
      sparse,
      explosive,
    ]) {
      expect(schema.validate(invalid)).toEqual({
        ok: false,
        issues: ['arguments 必须是无损 JSON'],
      })
    }
    expect(reads).toBe(0)
  })

  test('只匹配自有属性，保留 JSON 的 __proto__ 数据键并冻结独立副本', () => {
    const schema = prepare({
      type: 'object',
      properties: {
        ['__proto__']: { type: 'object' },
        toString: { type: 'array' },
      },
      required: ['__proto__', 'toString'],
      additionalProperties: false,
    })
    const prototypeKeyValue = { marker: 1 }
    const data = { ['__proto__']: prototypeKeyValue, toString: [2] }
    const valid = schema.validate(data)
    if (!valid.ok) throw new Error(valid.issues.join('\n'))
    expect(schema.validate({}).ok).toBe(false)
    expect(Object.hasOwn(valid.value as object, '__proto__')).toBe(true)
    expect(Object.isFrozen(valid.value)).toBe(true)
    const property = Object.getOwnPropertyDescriptor(valid.value, '__proto__')
    expect(Object.isFrozen(property?.value)).toBe(true)
    expect(Object.isFrozen((valid.value as typeof data).toString)).toBe(true)
    prototypeKeyValue.marker = 3
    data.toString.push(4)
    expect(valid.value).toEqual({ ['__proto__']: { marker: 1 }, toString: [2] })
  })

  test('后续节点改变原对象也不会重读已经捕获的属性', () => {
    let reads = 0
    const original = { count: 1, child: {} }
    original.child = new Proxy(
      {},
      {
        ownKeys() {
          Object.defineProperty(original, 'count', {
            enumerable: true,
            get() {
              reads++
              return 9
            },
          })
          return []
        },
      },
    )
    const schema = prepare({
      type: 'object',
      properties: { count: { type: 'integer', const: 1 } },
    })
    expect(schema.validate(original)).toEqual({
      ok: true,
      value: { count: 1, child: {} },
    })
    expect(reads).toBe(0)
  })

  test('准备和校验深层 oneOf 使用迭代遍历', () => {
    let schema: ToolDescriptor['inputSchema'] = { type: 'string' }
    for (let depth = 0; depth < 5_000; depth++)
      schema = { oneOf: [schema, { type: 'null' }] }
    const prepared = prepare(schema)
    expect(prepared.validate('leaf').ok).toBe(true)
    expect(prepared.validate(1).ok).toBe(false)
  })
})
