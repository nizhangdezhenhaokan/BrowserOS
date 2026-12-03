/**
 * 静态工具注册。单条注册的插入与撤销改自 DeepSeek Harness 的 scope/src/store.ts。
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
import { createHash } from 'node:crypto'
import type {
  ToolDescriptor,
  ToolEffect,
  ToolInvocationIntent,
  ToolOutput,
  ToolRegistrationReference,
} from '@browseros/harness-core-api/ports/tool-executor'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import { identity, record } from '../access/execution-data'
import { readDependencyMember } from '../dependency-member'
import { captureToolReference } from './tool-context'

/** 装配方提供版本及元数据。 */
export type ToolRegistrationDefinition = Omit<ToolDescriptor, 'reference'> &
  Pick<ToolRegistrationReference, 'toolName' | 'revision'>

/** 可信工具实现消费最终 intent 和当前调用的取消信号。 */
export interface ToolImplementation {
  /** 网络适配器在实际 I/O 入口通过原派发证明报告开始。 */
  readonly reportsDispatch?: true
  readonly execute: (
    intent: ToolInvocationIntent,
    signal: AbortSignal,
  ) => Promise<ToolOutput>
}

/** 仅供 Executor 借用，工具资源和清理仍归实际 owner。 */
export interface RegisteredTool extends ToolImplementation {
  readonly descriptor: ToolDescriptor
  /** 原注册撤销时失效，供只读贡献目录跟随同一 owner。 */
  readonly lifetime: AbortSignal
}

/** 装配方将单条撤销句柄交给 descriptor.ownerId 对应的 owner。 */
export interface ToolRegistration {
  readonly descriptor: ToolDescriptor
  /** 同步停止该注册的新查找和调用；已开始的调用由运行 owner 收尾。 */
  readonly dispose: () => void
}

/** scopeId 由可信装配/调用方解析，表示工具的精确可见范围。 */
export interface ToolRegistry {
  readonly register: (
    definition: ToolRegistrationDefinition,
    implementation: ToolImplementation,
    /** 可信装配为可冷启动恢复的工具固定逻辑身份。实现或资源契约变化时须升级 revision。 */
    stableKey?: string,
  ) => ToolRegistration
  readonly find: (
    scopeId: ToolDescriptor['scopeId'],
    toolName: ToolRegistrationReference['toolName'],
  ) => ToolDescriptor | undefined
  readonly resolve: (
    scopeId: ToolDescriptor['scopeId'],
    reference: ToolRegistrationReference,
  ) => RegisteredTool | undefined
  /** 按精确注册读取装配描述，执行仍必须由原 scope 和 Policy 授权。 */
  readonly describe: (
    reference: ToolRegistrationReference,
  ) => ToolDescriptor | undefined
}

const toolEffects = new Set<ToolEffect>([
  'read',
  'write',
  'external',
  'process',
])
const definitionFields = Object.keys({
  toolName: true,
  revision: true,
  namespace: true,
  ownerId: true,
  scopeId: true,
  schemaVersion: true,
  description: true,
  inputSchema: true,
  outputSchema: true,
  effects: true,
  requiredCapabilities: true,
  timeoutMs: true,
  concurrencyKey: true,
  idempotency: true,
} satisfies Record<keyof ToolRegistrationDefinition, true>)

function nonempty(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0
}

function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function isObject(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 冻结 JSON 副本，保留装配方对原定义及工具实例的所有权。 */
function freezeDescriptor(descriptor: ToolDescriptor): ToolDescriptor {
  const pending: unknown[] = [descriptor]
  while (pending.length > 0) {
    const value = pending.pop()
    if (value === null || typeof value !== 'object' || Object.isFrozen(value))
      continue
    Object.freeze(value)
    for (const child of Object.values(value)) pending.push(child)
  }
  return descriptor
}

/** 先检查严格 JSON，再捕获已声明的元数据。Schema 关键字留到执行校验处理。 */
function checkDefinition(definition: ToolRegistrationDefinition): void {
  const data = JsonValueSchema.parse(definition)
  if (
    !isObject(data) ||
    Object.keys(definition).length !== definitionFields.length ||
    !definitionFields.every((field) => Object.hasOwn(definition, field))
  )
    throw new Error('工具注册描述字段不匹配')

  if (
    !nonempty(definition.toolName) ||
    !nonempty(definition.revision) ||
    !nonempty(definition.namespace) ||
    !nonempty(definition.ownerId) ||
    !nonempty(definition.scopeId)
  )
    throw new Error('工具注册要求非空名称、版本、命名空间、owner 与 scope')

  if (
    typeof definition.description !== 'string' ||
    !positiveInteger(definition.schemaVersion) ||
    !positiveInteger(definition.timeoutMs) ||
    !isObject(definition.inputSchema) ||
    !isObject(definition.outputSchema) ||
    !Array.isArray(definition.effects) ||
    definition.effects.length === 0 ||
    !definition.effects.every((effect) => toolEffects.has(effect)) ||
    !Array.isArray(definition.requiredCapabilities) ||
    !definition.requiredCapabilities.every(nonempty) ||
    (definition.concurrencyKey !== null &&
      !nonempty(definition.concurrencyKey)) ||
    (definition.idempotency !== 'none' &&
      definition.idempotency !== 'invocation-keyed')
  )
    throw new Error('工具注册描述字段无效')
}

/** 核对历史描述的元数据形状，历史结果使用当时固定的 Schema。 */
export function assertToolDescriptor(
  input: unknown,
): asserts input is ToolDescriptor {
  const { reference, ...definition } = record(input)
  if (
    Object.hasOwn(definition, 'toolName') ||
    Object.hasOwn(definition, 'revision')
  )
    throw new Error('工具描述重复声明注册身份')
  const { toolName, revision } = captureToolReference(reference)
  checkDefinition({
    ...definition,
    toolName,
    revision,
  } as unknown as ToolRegistrationDefinition)
}

/** 同一 scope 的工具名称唯一。查找与释放只操作本注册表内的条目。 */
export function createToolRegistry(): ToolRegistry {
  const scopes = new Map<string, Map<string, RegisteredTool>>()
  const descriptors = new Map<string, ToolDescriptor>()
  const issuedStableIds = new Set<string>()

  return Object.freeze<ToolRegistry>({
    register(definition, implementation, stableKey) {
      checkDefinition(definition)
      const { toolName, revision, ...data } = structuredClone(definition)
      const { scopeId } = data
      const entries = scopes.get(scopeId) ?? new Map<string, RegisteredTool>()
      if (entries.has(toolName))
        throw new Error('同一 scope 的工具名称重复注册')

      const registrationId =
        stableKey === undefined
          ? crypto.randomUUID()
          : `stable-tool:${createHash('sha256')
              .update(
                JSON.stringify([
                  identity(stableKey),
                  data.namespace,
                  data.ownerId,
                  scopeId,
                  toolName,
                  revision,
                ]),
              )
              .digest('hex')}`
      if (issuedStableIds.has(registrationId))
        throw new Error('同一注册表已签发该工具稳定版本')
      const execute = readDependencyMember(implementation, 'execute')
      const reportsDispatch = implementation.reportsDispatch === true
      if (typeof execute !== 'function') throw new Error('工具必须提供 execute')
      const descriptor = freezeDescriptor({
        ...data,
        reference: { registrationId, revision, toolName },
      })

      // 改自 NamedEntries.insert。同步撤销同一插入，并让已借出的执行面同时失效。
      const lifetime = new AbortController()
      const tool = Object.freeze<RegisteredTool>({
        descriptor,
        lifetime: lifetime.signal,
        ...(reportsDispatch ? { reportsDispatch: true as const } : {}),
        async execute(intent, signal) {
          if (lifetime.signal.aborted) throw new Error('工具注册已释放')
          return Reflect.apply(execute, implementation, [intent, signal])
        },
      })
      entries.set(toolName, tool)
      scopes.set(scopeId, entries)
      descriptors.set(descriptor.reference.registrationId, descriptor)
      if (stableKey !== undefined) issuedStableIds.add(registrationId)
      return Object.freeze({
        descriptor,
        dispose() {
          if (lifetime.signal.aborted) return
          entries.delete(toolName)
          descriptors.delete(descriptor.reference.registrationId)
          if (entries.size === 0) scopes.delete(scopeId)
          lifetime.abort()
        },
      })
    },
    find(scopeId, toolName) {
      return scopes.get(scopeId)?.get(toolName)?.descriptor
    },
    describe(reference) {
      const descriptor = descriptors.get(reference.registrationId)
      if (
        descriptor?.reference.toolName === reference.toolName &&
        descriptor.reference.revision === reference.revision
      )
        return descriptor
      return undefined
    },
    resolve(scopeId, reference) {
      if (
        !JsonValueSchema.safeParse(reference).success ||
        !isObject(reference) ||
        Object.keys(reference).length !== 3
      )
        return undefined
      const tool = scopes.get(scopeId)?.get(reference.toolName)
      if (
        tool &&
        tool.descriptor.reference.registrationId === reference.registrationId &&
        tool.descriptor.reference.revision === reference.revision
      )
        return tool
      return undefined
    },
  })
}
