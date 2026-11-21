/** 接纳与工具 intent 共用的非秘密执行数据校验和捕获。 */
import type {
  ExecutionAuthorization,
  ExecutionBudget,
  ExecutionBudgetLimits,
  ExecutionPrincipal,
  ExecutionResourceReference,
  ExecutionResources,
  TurnExecutionIdentity,
} from '@browseros/harness-core-api/execution-context'
import { TurnBudgetLimitsSchema } from '@browseros/harness-protocol/app/turn'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'

/** 字段穷尽检查跟随 core-api 类型，数值取值规则继续复用 protocol。 */
export const limitFields = Object.keys({
  maxSteps: true,
  maxModelAttempts: true,
  maxToolCalls: true,
  maxInputTokens: true,
  maxOutputTokens: true,
  timeoutMs: true,
  maxConcurrency: true,
  maxArtifactBytes: true,
} satisfies Record<
  keyof ExecutionBudgetLimits,
  true
>) as (keyof ExecutionBudgetLimits)[]

/** 读取前校验整个对象图，拒绝 getter、隐藏字段和非法原型。 */
export function record(input: unknown): Record<string, JsonValue> {
  const value = JsonValueSchema.parse(input)
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('接纳边界要求普通 JSON 对象')
  return value
}

/** 内部数据也不接受第二套身份或额外权限字段。 */
export function keys(
  value: Record<string, JsonValue>,
  expected: readonly string[],
): void {
  if (
    Object.keys(value).length !== expected.length ||
    !expected.every((key) => Object.hasOwn(value, key))
  )
    throw new Error('接纳边界字段不匹配')
}

/** 身份/版本/范围不 trim，也不把其他值转换成字符串。 */
export function identity(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0)
    throw new Error('接纳身份、版本或范围引用必须是非空字符串')
  return value
}

/** 墙钟仅允许非负安全整数；不能用作事实顺序或父子序号比较。 */
export function timestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('接纳时间必须是非负安全整数')
  return value
}

/** nullable 期限明确保留未设上限，不填系统默认值。 */
export function deadline(value: unknown): number | null {
  return value === null ? null : timestamp(value)
}

/** 只冻结已捕获的 JSON 副本，绝不递归冻结 AbortSignal 或原对象。 */
export function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

/** 主体只来自可信入口，不从业务参数或配置回填。 */
export function capturePrincipal(input: unknown): ExecutionPrincipal {
  const value = record(input)
  keys(value, ['profileId', 'subjectId'])
  return {
    profileId: identity(value.profileId),
    subjectId: identity(value.subjectId),
  }
}

/** 三种身份分别捕获；跨执行独立性在父子核对及实际持久化点验证。 */
export function captureExecution(input: unknown): TurnExecutionIdentity {
  const value = record(input)
  keys(value, ['threadId', 'turnId', 'agentInstanceId'])
  return {
    threadId: identity(value.threadId),
    turnId: identity(value.turnId),
    agentInstanceId: identity(value.agentInstanceId),
  }
}

/** 最大执行授权关联独立于存储访问授权；这里不生成原生 grant。 */
export function captureAuthorization(input: unknown): ExecutionAuthorization {
  const value = record(input)
  keys(value, ['scopeId', 'policyRevision', 'readOnly'])
  if (typeof value.readOnly !== 'boolean')
    throw new Error('必须明确有效只读约束')
  return {
    scopeId: identity(value.scopeId),
    policyRevision: identity(value.policyRevision),
    readOnly: value.readOnly,
  }
}

/** 所有有效预算项必须显式存在；非 null 的数值由公共预算 Schema 检查。 */
export function captureBudget(input: unknown): ExecutionBudget {
  const value = record(input)
  keys(value, ['accountId', 'limits'])
  const limits = record(value.limits)
  keys(limits, limitFields)
  const specified = Object.fromEntries(
    Object.entries(limits).filter(([, amount]) => amount !== null),
  )
  const checked = TurnBudgetLimitsSchema.parse(specified)
  const captured = Object.fromEntries(
    limitFields.map((key) => [key, checked[key] ?? null]),
  ) as ExecutionBudgetLimits
  return { accountId: identity(value.accountId), limits: captured }
}

/** 资源只能是定位引用，不接收路径、token、服务或释放句柄。 */
export function captureResource(input: unknown): ExecutionResourceReference {
  const value = record(input)
  keys(value, ['namespace', 'resourceId'])
  return {
    namespace: identity(value.namespace),
    resourceId: identity(value.resourceId),
  }
}

/** scopeId 由资源 owner 预先绑定；本函数不创建作用域或占有租约。 */
export function captureResources(input: unknown): ExecutionResources {
  const value = record(input)
  keys(value, ['scopeId', 'workspace', 'references'])
  if (!Array.isArray(value.references)) throw new Error('资源引用必须是数组')
  return {
    scopeId: identity(value.scopeId),
    workspace:
      value.workspace === null ? null : captureResource(value.workspace),
    references: value.references.map(captureResource),
  }
}
