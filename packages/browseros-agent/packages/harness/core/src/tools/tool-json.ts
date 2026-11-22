/**
 * 工具 JSON 捕获与计量。规范化与预算遍历参考 DeepSeek Harness 的 suite.ts、json.ts 和 output-json.ts。
 *
 * MIT License
 *
 * Copyright (c) 2026 DeepSeek
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { Buffer } from 'node:buffer'
import type { ToolOutput } from '@browseros/harness-core-api/ports/tool-executor'
import type {
  JsonObject,
  JsonPrimitive,
  JsonValue,
} from '@browseros/harness-protocol/rpc/types'

type JsonData = ToolOutput['value']

type CapturedJson =
  | {
      readonly status: 'captured'
      readonly value: JsonValue
      /** 有限上限时返回实际紧凑 JSON 字节数，供模型流累计计量。 */
      readonly bytes: number | null
    }
  | { readonly status: 'invalid' | 'too-large' }

type JsonCopy = { value: JsonObject | JsonValue[]; bytes?: number }
type JsonFrame = {
  copy: JsonCopy
  fields: IterableIterator<readonly [string, unknown]>
  startedAt: number
}

const overBudget = Symbol('工具 JSON 超过字节上限')

/** 逐个读取自有数据属性，容器限制与协议 JSON 一致。 */
function* jsonFields(
  source: object,
  fields: readonly (string | symbol)[],
  arrayLength: number | null,
): Generator<readonly [string, unknown], void> {
  for (const key of fields) {
    if (arrayLength !== null && key === 'length') continue
    if (typeof key !== 'string') throw new Error('工具 JSON 键无效')
    if (arrayLength !== null) {
      const index = Number(key)
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= arrayLength ||
        String(index) !== key
      )
        throw new Error('工具 JSON 数组下标无效')
    }
    const field = Object.getOwnPropertyDescriptor(source, key)
    if (!field?.enumerable || !Object.hasOwn(field, 'value'))
      throw new Error('工具 JSON 需要可枚举数据属性')
    yield [key, field.value]
  }
}

/** 容器先核对原型及形状，超限数组无需枚举元素。 */
function jsonContainer(source: object, availableBytes: number) {
  const prototype: unknown = Object.getPrototypeOf(source)
  let arrayLength: number | null = null
  let target: JsonCopy['value']
  if (Array.isArray(source)) {
    if (prototype !== Array.prototype) throw new Error('工具 JSON 数组原型无效')
    const length: unknown = Object.getOwnPropertyDescriptor(
      source,
      'length',
    )?.value
    if (
      typeof length !== 'number' ||
      !Number.isSafeInteger(length) ||
      length < 0
    )
      throw new Error('工具 JSON 数组长度无效')
    if (length > availableBytes - 2) throw overBudget
    arrayLength = length
    target = []
  } else {
    if (prototype !== Object.prototype && prototype !== null)
      throw new Error('工具 JSON 对象原型无效')
    target = Object.create(prototype)
  }
  const keys = Reflect.ownKeys(source)
  if (arrayLength !== null && keys.length !== arrayLength + 1)
    throw new Error('工具 JSON 数组必须稠密')
  return {
    target,
    fields: jsonFields(source, keys, arrayLength),
    count: arrayLength ?? keys.length,
  }
}

/** 边捕获边计量。共享子树每次都计入字节，已捕获的内容只遍历一次。 */
export function captureToolJson(
  input: unknown,
  maxBytes: number,
): CapturedJson {
  const bounded = maxBytes !== Infinity
  const copies = new Map<object, JsonCopy>()
  const stack: JsonFrame[] = []
  let bytes = 0
  const charge = (cost: number) => {
    if (cost > maxBytes - bytes) throw overBudget
    bytes += cost
  }
  const chargeToken = (value: JsonPrimitive) => {
    if (!bounded) return
    // 字符数是引号内编码的下界，先拒绝超大的字符串再编码。
    if (typeof value === 'string' && value.length > maxBytes - bytes - 2)
      throw overBudget
    charge(Buffer.byteLength(JSON.stringify(value), 'utf8'))
  }
  const copyValue = (value: unknown): JsonValue => {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean'
    ) {
      chargeToken(value)
      return value
    }
    if (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      !Object.is(value, -0)
    ) {
      chargeToken(value)
      return value
    }
    if (typeof value !== 'object') throw new Error('工具 JSON 值无效')
    const seen = copies.get(value)
    if (seen !== undefined) {
      if (seen.bytes === undefined) throw new Error('工具 JSON 含循环引用')
      charge(seen.bytes)
      return seen.value
    }
    const startedAt = bytes
    const { target, fields, count } = jsonContainer(value, maxBytes - bytes)
    if (bounded) charge(2 + Math.max(0, count - 1))
    const copy: JsonCopy = { value: target }
    copies.set(value, copy)
    stack.push({ copy, fields, startedAt })
    return copy.value
  }
  try {
    const value = copyValue(input)
    for (let frame = stack.at(-1); frame; frame = stack.at(-1)) {
      const field = frame.fields.next()
      if (field.done) {
        Object.freeze(frame.copy.value)
        frame.copy.bytes = bytes - frame.startedAt
        stack.pop()
        continue
      }
      const [key, entry] = field.value
      if (bounded && !Array.isArray(frame.copy.value)) {
        chargeToken(key)
        charge(1)
      }
      Object.defineProperty(frame.copy.value, key, {
        value: copyValue(entry),
        enumerable: true,
      })
    }
    return { status: 'captured', value, bytes: bounded ? bytes : null }
  } catch (error) {
    return { status: error === overBudget ? 'too-large' : 'invalid' }
  }
}

/** 复用相同的无损捕获规则，供独立的结构快照使用。 */
export function snapshotToolJson(value: unknown): JsonValue | undefined {
  const captured = captureToolJson(value, Infinity)
  return captured.status === 'captured' ? captured.value : undefined
}

type JsonChunk = string | { readonly value: JsonData }

/** 沿用上游排序对象键、保留数组顺序、用 JSON.stringify 编码叶值的规则。 */
function* jsonChunks(value: JsonData): Generator<JsonChunk, void, undefined> {
  if (Array.isArray(value)) {
    yield '['
    for (const [index, item] of value.entries()) {
      if (index !== 0) yield ','
      yield { value: item }
    }
    yield ']'
  } else if (value !== null && typeof value === 'object') {
    yield '{'
    const entries = Object.entries(value) as [string, JsonData][]
    entries.sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )
    for (const [index, [key, child]] of entries.entries()) {
      if (index !== 0) yield ','
      yield `${JSON.stringify(key)}:`
      yield { value: child }
    }
    yield '}'
  } else {
    yield JSON.stringify(value)
  }
}

/** 逐块交付紧凑 JSON，避免递归和构造完整序列化字符串。 */
export function* compactToolJson(
  value: JsonData,
): Generator<string, void, undefined> {
  const stack = [jsonChunks(value)]
  for (
    let current = stack.at(-1);
    current !== undefined;
    current = stack.at(-1)
  ) {
    const chunk = current.next()
    if (chunk.done) stack.pop()
    else if (typeof chunk.value === 'string') yield chunk.value
    else stack.push(jsonChunks(chunk.value.value))
  }
}

/** 在首个超限块停止；对象键顺序不影响完整 JSON 的 UTF-8 字节数。 */
export function withinToolJsonBytes(
  value: JsonData,
  maxBytes: number,
  consume?: (chunk: string) => void,
): boolean {
  let bytes = 0
  for (const chunk of compactToolJson(value)) {
    const size = Buffer.byteLength(chunk, 'utf8')
    if (size > maxBytes - bytes) return false
    bytes += size
    consume?.(chunk)
  }
  return true
}

/** 对已捕获的数据逐块比较候选 JSON，完整保留数组顺序与所有字段值。 */
export function matchesToolJson(expected: JsonData, actual: unknown): boolean {
  const captured = snapshotToolJson(actual)
  if (captured === undefined) return false
  const actualChunks = compactToolJson(captured)
  for (const chunk of compactToolJson(expected)) {
    if (chunk !== actualChunks.next().value) return false
  }
  return actualChunks.next().done === true
}

export function sameToolData(left: unknown, right: unknown): boolean {
  const expected = snapshotToolJson(left)
  return expected !== undefined && matchesToolJson(expected, right)
}
