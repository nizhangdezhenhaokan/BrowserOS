/** 仅供 tsc 验证注册器消费者；不能作为运行时测试执行。 */

import type {
  CoreDependencies,
  CoreDriver,
} from '@browseros/harness-core/core-dependencies'
import type {
  createDriverRegistry,
  DriverRegistry,
} from '@browseros/harness-core/drivers/driver-registry'
import type {
  DriverExecutionRequest,
  DriverExecutionTarget,
} from '@browseros/harness-core-api/execution-driver'
import type {
  DriverCapabilities,
  DriverDescriptor,
} from '@browseros/harness-protocol/app/capabilities'

/** 双向关系断言只证明类型配对，不证明执行或持久接纳。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type RegistryCoverage = [
  Assert<
    Same<
      Parameters<typeof createDriverRegistry>[0],
      CoreDependencies['drivers']
    >
  >,
  Assert<Same<keyof DriverRegistry, 'descriptors' | 'resolve'>>,
  Assert<
    Same<
      DriverRegistry['descriptors'][number]['kind'],
      DriverDescriptor['kind']
    >
  >,
  Assert<
    Same<
      DriverRegistry['descriptors'][number]['capabilities'],
      Readonly<DriverCapabilities>
    >
  >,
]

/** 具体种类选择保持 execute 输入配对；联合选择仍须按 kind 收窄。 */
export function consumeRegistry(
  registry: DriverRegistry,
  caps: Readonly<DriverCapabilities>,
  nativeRequest: DriverExecutionRequest<'native-loop'>,
  acpRequest: DriverExecutionRequest<'acp'>,
  taskRequest: DriverExecutionRequest<'tool-task'>,
  target: DriverExecutionTarget,
): void {
  const native = registry.resolve('native-loop', caps)
  const acp = registry.resolve('acp', caps)
  const task = registry.resolve('tool-task', caps)
  const combined = registry.resolve(
    nativeRequest.kind as CoreDriver['kind'],
    caps,
  )
  type Selections = [
    Assert<
      Same<
        Extract<typeof native, { ok: true }>['value'],
        CoreDriver<'native-loop'>
      >
    >,
    Assert<Same<Extract<typeof acp, { ok: true }>['value'], CoreDriver<'acp'>>>,
    Assert<
      Same<Extract<typeof task, { ok: true }>['value'], CoreDriver<'tool-task'>>
    >,
    Assert<Same<Extract<typeof combined, { ok: true }>['value'], CoreDriver>>,
  ]
  const coverage: Selections = [true, true, true, true]
  void coverage
  if (native.ok) {
    void native.value.execute(nativeRequest)
    void native.value.interrupt(target)
    // @ts-expect-error native-loop 不能消费 ACP 请求。
    void native.value.execute(acpRequest)
    // @ts-expect-error 借用面不提供实例关闭权。
    void native.value.dispose()
    // @ts-expect-error 捕获能力不可由消费者改写。
    native.value.capabilities.interrupt = false
  }
  if (acp.ok) {
    void acp.value.execute(acpRequest)
    // @ts-expect-error ACP 不能消费本地 Loop 请求。
    void acp.value.execute(nativeRequest)
  }
  if (task.ok) {
    void task.value.execute(taskRequest)
    // @ts-expect-error 确定性任务不消费普通 Turn 输入。
    void task.value.execute(nativeRequest)
  }
  if (combined.ok && combined.value.kind === 'native-loop')
    void combined.value.execute(nativeRequest)
  // @ts-expect-error 种类继续复用封闭 protocol 联合。
  registry.resolve('other', caps)
  // @ts-expect-error 固定能力快照不能省略。
  registry.resolve('native-loop')
  // @ts-expect-error 不能运行时追加、替换 Driver。
  registry.register({})
  // @ts-expect-error 注册器不持有实例关闭权。
  registry.dispose()
  // @ts-expect-error 公共描述列表只读。
  registry.descriptors.push({ kind: 'native-loop', capabilities: caps })
  const descriptor = registry.descriptors[0]
  if (descriptor) {
    // @ts-expect-error 描述内的能力同样只读。
    descriptor.capabilities.contextInspection = 'opaque'
  }
  // @ts-expect-error 不能替换解析方法。
  registry.resolve = () => native
}
