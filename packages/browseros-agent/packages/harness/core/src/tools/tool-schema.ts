/**
 * 工具 JSON Schema 子集的检查和匹配，改自 DeepSeek Harness 的 tools/src/json-schema.ts。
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
import type {
  ToolDescriptor,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import type {
  JsonObject,
  JsonPrimitive,
  JsonValue,
} from '@browseros/harness-protocol/rpc/types'
import { snapshotToolJson } from './tool-json'

export { snapshotToolJson } from './tool-json'

type ValidationFailure = {
  readonly ok: false
  readonly issues: readonly string[]
}

type ValidatedValue =
  | { readonly ok: true; readonly value: ToolOutput['value'] }
  | ValidationFailure

/** 对固定 Schema 重复校验，成功时交付独立且冻结的完整值。 */
export interface PreparedToolSchema {
  readonly validate: (value: unknown) => ValidatedValue
}

const typedKeywords = Object.entries({
  properties: ['object'],
  required: ['object'],
  additionalProperties: ['object'],
  items: ['array'],
  enum: ['string', 'number', 'integer', 'boolean', 'null'],
  const: ['string', 'number', 'integer', 'boolean', 'null'],
})

const constraintKeywords = new Set([
  'type',
  'oneOf',
  ...typedKeywords.map(([key]) => key),
])
const annotationKeywords = new Set([
  'description',
  'title',
  'default',
  'examples',
])
const schemaTypes = [
  'object',
  'array',
  'string',
  'number',
  'integer',
  'boolean',
  'null',
] as const
type SchemaType = (typeof schemaTypes)[number]

/** 通过关键字检查后才使用这个子集的内部视图。 */
interface SchemaNode {
  readonly type?: SchemaType
  readonly oneOf?: readonly SchemaNode[]
  readonly properties?: Readonly<Record<string, SchemaNode>>
  readonly required?: readonly string[]
  readonly additionalProperties?: boolean
  readonly items?: SchemaNode
  readonly enum?: readonly JsonPrimitive[]
  readonly const?: JsonPrimitive
}

function isRecord(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownValue(record: JsonObject, key: string): JsonValue | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function propertyPath(path: string, key: string): string {
  return /^[\w$]+$/.test(key)
    ? `${path}.${key}`
    : `${path}[${JSON.stringify(key)}]`
}

/** 保留上游的标量类别和整数匹配，输入已排除非 JSON 数字。 */
function matchesType(type: SchemaType, value: JsonValue | undefined): boolean {
  switch (type) {
    case 'object':
      return isRecord(value)
    case 'array':
      return Array.isArray(value)
    case 'null':
      return value === null
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    default:
      return typeof value === type
  }
}

type SchemaCheck = { node: JsonValue; path: string }

/** 只检查当前对象的字段声明，子节点由迭代栈处理。 */
function checkObjectSchema(
  node: JsonObject,
  path: string,
  tasks: SchemaCheck[],
  issues: string[],
): void {
  const properties = ownValue(node, 'properties')
  if (isRecord(properties)) {
    for (const [key, child] of Object.entries(properties).reverse()) {
      tasks.push({ node: child, path: propertyPath(`${path}.properties`, key) })
    }
  } else if (properties !== undefined) {
    issues.push(`${path}.properties 必须是 Schema 对象的属性表`)
  }

  const required = ownValue(node, 'required')
  if (required !== undefined) {
    if (
      !Array.isArray(required) ||
      !required.every((key) => typeof key === 'string')
    ) {
      issues.push(`${path}.required 必须是字符串数组`)
    } else {
      for (const key of required) {
        if (!isRecord(properties) || !Object.hasOwn(properties, key))
          issues.push(
            `${path}.required 引用了未声明属性 ${JSON.stringify(key)}`,
          )
      }
    }
  }
  const additional = ownValue(node, 'additionalProperties')
  if (additional !== undefined && typeof additional !== 'boolean')
    issues.push(`${path}.additionalProperties 必须是布尔值`)
}

/** enum 和 const 只适用于标量，且同时声明时值必须一致。 */
function checkScalarSchema(
  node: JsonObject,
  type: SchemaType,
  path: string,
  issues: string[],
): void {
  const allowed = ownValue(node, 'enum')
  const literal = ownValue(node, 'const')
  const validEnum =
    Array.isArray(allowed) &&
    allowed.length > 0 &&
    allowed.every((entry) => matchesType(type, entry))
  if (allowed !== undefined && !validEnum)
    issues.push(`${path}.enum 必须是非空 ${type} 值数组`)
  if (literal === undefined) return
  if (!matchesType(type, literal))
    issues.push(`${path}.const 必须是 ${type} 值`)
  else if (validEnum && !allowed.includes(literal))
    issues.push(`${path}.const 必须在 enum 中`)
}

/** 在进入值匹配前拒绝所有未知或位置不适用的约束。 */
function checkKeywords(node: JsonObject, path: string, issues: string[]): void {
  for (const [key, value] of Object.entries(node)) {
    if (!constraintKeywords.has(key) && !annotationKeywords.has(key))
      issues.push(`${propertyPath(path, key)} 是不支持的 Schema 关键字`)
    if ((key === 'title' || key === 'description') && typeof value !== 'string')
      issues.push(`${path}.${key} 必须是字符串`)
  }
}

/** 校验单节点，子 Schema 入栈，保持上游的子集和分支规则。 */
function checkSchemaNode(
  { node, path }: SchemaCheck,
  tasks: SchemaCheck[],
  issues: string[],
): void {
  if (!isRecord(node)) {
    issues.push(`${path} 必须是 Schema 对象`)
    return
  }
  checkKeywords(node, path, issues)
  const type = ownValue(node, 'type')
  const oneOf = ownValue(node, 'oneOf')
  if (type === undefined || oneOf !== undefined) {
    if (type !== undefined) issues.push(`${path} 只能声明 type 或 oneOf`)
    for (const [key] of typedKeywords) {
      if (Object.hasOwn(node, key))
        issues.push(`${path}.${key} 只能用于对应的 type`)
    }
    if (oneOf === undefined) return
    if (!Array.isArray(oneOf) || oneOf.length < 2) {
      issues.push(`${path}.oneOf 必须包含至少两个 Schema`)
      return
    }
    for (const [index, branch] of Array.from(oneOf.entries()).reverse()) {
      tasks.push({ node: branch, path: `${path}.oneOf[${index}]` })
    }
    return
  }

  const schemaType = schemaTypes.find((supported) => supported === type)
  if (schemaType === undefined) {
    issues.push(`${path}.type 必须是受支持的单一类型`)
    return
  }
  for (const [key, types] of typedKeywords) {
    if (Object.hasOwn(node, key) && !types.includes(schemaType))
      issues.push(`${path}.${key} 不适用于 ${schemaType}`)
  }
  if (schemaType === 'object') checkObjectSchema(node, path, tasks, issues)
  else if (schemaType === 'array') {
    const items = ownValue(node, 'items')
    if (items !== undefined) tasks.push({ node: items, path: `${path}.items` })
  } else checkScalarSchema(node, schemaType, path, issues)
}

/** 改自上游 Schema 遍历，深层 Schema 使用迭代栈。 */
function checkSchema(root: JsonValue, rootPath: string): string[] {
  const tasks: SchemaCheck[] = [{ node: root, path: rootPath }]
  const issues: string[] = []
  for (let task = tasks.pop(); task !== undefined; task = tasks.pop())
    checkSchemaNode(task, tasks, issues)
  return issues
}

type ValueCheck = {
  kind: 'value'
  node: SchemaNode
  value: JsonValue
  path: string
  issues: string[]
}
type ValueTask =
  | ValueCheck
  | {
      kind: 'union'
      path: string
      issues: string[]
      branches: readonly string[][]
    }

/** 使用 own-property 语义核对必填字段、已声明属性与封闭边界。 */
function checkObjectValue(
  task: ValueCheck,
  value: JsonObject,
  tasks: ValueTask[],
): void {
  const { node, path, issues } = task
  const properties = node.properties ?? {}
  for (const key of node.required ?? []) {
    if (!Object.hasOwn(value, key))
      issues.push(`${propertyPath(path, key)} 是必填属性`)
  }
  for (const [key, child] of Object.entries(properties).reverse()) {
    const entry = ownValue(value, key)
    if (entry !== undefined)
      tasks.push({
        ...task,
        node: child,
        value: entry,
        path: propertyPath(path, key),
      })
  }
  if (node.additionalProperties === false) {
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(properties, key))
        issues.push(`${propertyPath(path, key)} 是未声明属性`)
    }
  }
}

/** 匹配单一类型和当前节点的约束，子值仍交给迭代栈处理。 */
function checkTypedValue(task: ValueCheck, tasks: ValueTask[]): void {
  const { node, value, path, issues } = task
  if (node.type === undefined) return
  if (!matchesType(node.type, value)) {
    issues.push(`${path} 必须是 ${node.type} 值`)
    return
  }

  if (isRecord(value)) checkObjectValue(task, value, tasks)
  else if (Array.isArray(value)) {
    const items = node.items
    if (items !== undefined) {
      for (const [index, entry] of Array.from(value.entries()).reverse()) {
        tasks.push({
          ...task,
          node: items,
          value: entry,
          path: `${path}[${index}]`,
        })
      }
    }
  } else if (node.enum !== undefined && !node.enum.includes(value)) {
    issues.push(`${path} 不匹配 enum`)
  } else if (Object.hasOwn(node, 'const') && value !== node.const) {
    issues.push(`${path} 不匹配 const`)
  }
}

/** 改自上游值匹配栈，oneOf 的各分支单独计数，分支失败不污染同层诊断。 */
function checkValue(
  node: SchemaNode,
  value: JsonValue,
  rootPath: string,
): string[] {
  const issues: string[] = []
  const tasks: ValueTask[] = [
    { kind: 'value', node, value, path: rootPath, issues },
  ]
  for (let task = tasks.pop(); task !== undefined; task = tasks.pop()) {
    const { path, issues } = task
    if (task.kind === 'union') {
      const matches = task.branches.filter(
        (branch) => branch.length === 0,
      ).length
      if (matches !== 1)
        issues.push(
          `${path} 必须恰好匹配一个 oneOf 分支，实际匹配 ${matches} 个`,
        )
      continue
    }

    if (task.node.oneOf !== undefined) {
      const branches: string[][] = []
      tasks.push({ kind: 'union', path, issues, branches })
      for (const branch of task.node.oneOf) {
        const branchIssues: string[] = []
        branches.push(branchIssues)
        tasks.push({ ...task, node: branch, issues: branchIssues })
      }
    } else checkTypedValue(task, tasks)
  }
  return issues
}

function invalid(issues: string[]): ValidationFailure {
  return Object.freeze({ ok: false, issues: Object.freeze(issues) })
}

/** 先准备输入或输出 Schema，再校验实际值。默认值等标注不会改变候选数据。 */
export function prepareToolSchema(
  schema: ToolDescriptor['inputSchema'],
  target: 'arguments' | 'output',
):
  | { readonly ok: true; readonly schema: PreparedToolSchema }
  | ValidationFailure {
  const snapshot = snapshotToolJson(schema)
  if (snapshot === undefined)
    return invalid([`${target} Schema 必须是无损 JSON`])
  const issues = checkSchema(snapshot, `${target}Schema`)
  if (issues.length !== 0) return invalid(issues)
  const node = snapshot as SchemaNode
  const prepared: PreparedToolSchema = Object.freeze({
    validate(candidate: unknown): ValidatedValue {
      const value = snapshotToolJson(candidate)
      if (value === undefined) return invalid([`${target} 必须是无损 JSON`])
      const issues = checkValue(node, value, target)
      return issues.length === 0
        ? Object.freeze({ ok: true, value })
        : invalid(issues)
    },
  })
  return Object.freeze({ ok: true, schema: prepared })
}
