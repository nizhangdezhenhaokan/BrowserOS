/** 静态 Driver 注册与选择；只借用执行面，不取得实例关闭权或启动任何 Turn。 */
import type {
  DriverExecutionRequest,
  DriverExecutionTarget,
  DriverInterruptResult,
  DriverRun,
} from '@browseros/harness-core-api/execution-driver'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type DriverCapabilities,
  type DriverDescriptor,
  DriverDescriptorSchema,
  type DriverKind,
} from '@browseros/harness-protocol/app/capabilities'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { CoreDriver } from '../core-dependencies'

/** 直接从公共描述派生嵌套只读视图，不重复定义能力字段或 Driver 种类。 */
type ReadonlyDescriptor = {
  readonly [TKey in keyof DriverDescriptor]: Readonly<DriverDescriptor[TKey]>
}

/** 构造后固定的窄注册面；可用于接纳前检查，不能证明接纳已提交或后端仍可执行。 */
export interface DriverRegistry {
  /** 按注入顺序捕获的非秘密能力描述；不含实例、函数、传输能力或授权。 */
  readonly descriptors: readonly ReadonlyDescriptor[]
  /**
   * 从固定 configuration.driver 取 kind/capabilities；只核对实际能力快照，不解析模型版本。
   * 能力是精确快照而非需求子集；缺失不回退，任何差异都要求调用方显式重新解析。
   */
  readonly resolve: <TKind extends DriverKind>(
    kind: TKind,
    capabilities: Readonly<DriverCapabilities>,
  ) => RuntimeResult<Extract<CoreDriver, { kind: TKind }>>
}

/** 服务实例可以是 class；只读取所需数据成员，不枚举或冻结内部状态/清理句柄。 */
function member(instance: object, name: string): unknown {
  for (
    let current: object | null = instance;
    current !== null && current !== Object.prototype;
    current = Object.getPrototypeOf(current)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(current, name)
    if (descriptor === undefined) continue
    if (!Object.hasOwn(descriptor, 'value'))
      throw new Error('Driver 注册成员不能使用 getter 或 setter')
    return descriptor.value
  }
  throw new Error('Driver 注册缺少必需成员')
}

/** 句柄列表不适用 JSON Schema；单独拒绝稀疏、访问器和附加属性，避免执行自定义迭代器。 */
function driverList(input: readonly CoreDriver[]): readonly object[] {
  if (
    !Array.isArray(input) ||
    ![Array.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new Error('Driver 注册要求普通数组')
  if (Reflect.ownKeys(input).length !== input.length + 1)
    throw new Error('Driver 列表不能含稀疏项或附加属性')
  const instances: object[] = []
  for (let index = 0; index < input.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index))
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !Object.hasOwn(descriptor, 'value') ||
      descriptor.value === null ||
      typeof descriptor.value !== 'object'
    )
      throw new Error('Driver 列表必须逐项提供实例，不能使用访问器')
    instances.push(descriptor.value)
  }
  return instances
}

/** 严格捕获可序列化描述；Zod 副本再冻结，不改变外部能力对象。 */
function descriptorOf(
  kind: unknown,
  capabilities: unknown,
): ReadonlyDescriptor {
  const descriptor = DriverDescriptorSchema.parse({ kind, capabilities })
  Object.freeze(descriptor.capabilities)
  return Object.freeze(descriptor)
}

/**
 * 只发布四个成员；方法固定到原实例，后续改写原方法不会替换已经借出的执行入口。
 * 调用签名复用 CoreDriver；callable 检查不能证明 Driver 输出/清理遵守运行契约。
 */
function borrow(instance: object, descriptor: ReadonlyDescriptor): CoreDriver {
  const execute = member(instance, 'execute')
  const interrupt = member(instance, 'interrupt')
  if (typeof execute !== 'function' || typeof interrupt !== 'function')
    throw new Error('Driver 必须提供 execute 与 interrupt 函数')
  // kind 已由 protocol 校验；此边界只恢复受信端口的签名，不检查或消费单轮返回句柄。
  return Object.freeze({
    kind: descriptor.kind,
    capabilities: descriptor.capabilities,
    execute: (request: DriverExecutionRequest): DriverRun =>
      Reflect.apply(execute, instance, [request]),
    interrupt: (
      target: DriverExecutionTarget,
    ): Promise<DriverInterruptResult> =>
      Reflect.apply(interrupt, instance, [target]),
  }) as CoreDriver
}

/** 能力快照的每个字段都须相同；true/false 和 full/partial/opaque 均不作宽松兼容。 */
function sameCapabilities(
  actual: Readonly<DriverCapabilities>,
  expected: Readonly<DriverCapabilities>,
): boolean {
  return (Object.keys(expected) as (keyof DriverCapabilities)[]).every(
    (key) => actual[key] === expected[key],
  )
}

/**
 * 只借用 boot 已创建的实例；全部校验成功才发布注册器，不创建 Driver 或占有资源。
 * 构造失败不 dispose 输入，boot 仍负责逆序回收它实际取得的实例；不支持动态替换/卸载。
 */
export function createDriverRegistry(
  drivers: readonly CoreDriver[],
): DriverRegistry {
  const instances = driverList(drivers)
  const entries = new Map<DriverKind, CoreDriver>()
  const descriptors: ReadonlyDescriptor[] = []
  for (const instance of instances) {
    const descriptor = descriptorOf(
      member(instance, 'kind'),
      member(instance, 'capabilities'),
    )
    if (entries.has(descriptor.kind))
      throw new Error('同一 Driver 种类不能重复注册')
    entries.set(descriptor.kind, borrow(instance, descriptor))
    descriptors.push(descriptor)
  }
  return Object.freeze({
    descriptors: Object.freeze(descriptors),
    resolve: <TKind extends DriverKind>(
      kind: TKind,
      capabilities: Readonly<DriverCapabilities>,
    ): RuntimeResult<Extract<CoreDriver, { kind: TKind }>> => {
      const expected = descriptorOf(kind, capabilities)
      const driver = entries.get(expected.kind)
      if (driver === undefined)
        return Object.freeze({
          ok: false,
          error: Object.freeze({
            message: '所选执行驱动未注册',
            data: Object.freeze({
              code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
              retryable: false,
            }),
          }),
        })
      if (!sameCapabilities(driver.capabilities, expected.capabilities))
        return Object.freeze({
          ok: false,
          error: Object.freeze({
            message: '固定 Driver 能力与当前注册不一致',
            data: Object.freeze({
              code: HARNESS_ERROR_CODES.STALE_RESOURCE,
              retryable: false,
            }),
          }),
        })
      // Map 仅按已校验的唯一 kind 写入并在此按同一 kind 查找，保留消费者的种类配对。
      return Object.freeze({
        ok: true,
        value: driver as Extract<CoreDriver, { kind: TKind }>,
      })
    },
  })
}
