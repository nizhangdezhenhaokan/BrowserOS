import { z } from 'zod'
import type { JsonRpcRequest, JsonRpcSuccessResponse } from '../rpc/messages'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'

/** 查询当前连接可见能力的方法名。 */
export const CAPABILITIES_READ_METHOD = 'capabilities/read' as const

/** 首期支持的执行驱动类别。 */
export const DriverKindSchema = z.enum(['native-loop', 'acp', 'tool-task'])

/** 执行驱动类别。 */
export type DriverKind = z.infer<typeof DriverKindSchema>

/** Driver 能力描述，与方案中的执行端口保持一致。 */
export const DriverCapabilitiesSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 是否支持中断。 */
    interrupt: z.boolean(),
    /** 是否支持驱动层恢复。 */
    resume: z.boolean(),
    /** 是否支持运行中调整输入。 */
    steer: z.boolean(),
    /** 是否支持平台审批桥接。 */
    approvalBridge: z.boolean(),
    /** 平台对驱动内部上下文的可见程度。 */
    contextInspection: z.enum(['full', 'partial', 'opaque']),
  }),
)

/** 执行驱动的可序列化能力，不包含执行函数。 */
export type DriverCapabilities = z.infer<typeof DriverCapabilitiesSchema>

/** 一个已注册驱动及其实际能力。 */
export const DriverDescriptorSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 驱动类别。 */
    kind: DriverKindSchema,
    /** 当前驱动实际提供的能力。 */
    capabilities: DriverCapabilitiesSchema,
  }),
)

/** 执行驱动描述。 */
export type DriverDescriptor = z.infer<typeof DriverDescriptorSchema>

/** 当前控制面连接的传输能力与限制，由 Host 显式提供。 */
export const TransportCapabilitiesSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 当前连接使用的传输类型。 */
    kind: z.enum(['websocket', 'stdio']),
    /** 是否支持此连接上的事件订阅。 */
    subscriptions: z.boolean(),
    /** 单条传输消息允许的最大字节数。 */
    maxMessageBytes: z.int().positive(),
    /** 当前连接允许的最大订阅数；不支持订阅时为 0。 */
    maxSubscriptionsPerConnection: z.int().nonnegative(),
  }),
).refine(
  (transport) =>
    transport.subscriptions
      ? transport.maxSubscriptionsPerConnection > 0
      : transport.maxSubscriptionsPerConnection === 0,
  {
    error: '订阅限制必须与 subscriptions 声明一致',
    path: ['maxSubscriptionsPerConnection'],
  },
)

/** 传输能力与限制。 */
export type TransportCapabilities = z.infer<typeof TransportCapabilitiesSchema>

/** 客户端可选功能声明，仅表示处理能力，不授予权限。 */
export const InitializeClientCapabilitiesSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 能否消费 Thread 事件通知。 */
    threadEvents: z.boolean(),
    /** 能否提交平台审批决定。 */
    approvalResponses: z.boolean(),
    /** 能否回答持久交互问题。 */
    interactionResponses: z.boolean(),
  }),
)

/** 初始化时声明的客户端功能。 */
export type InitializeClientCapabilities = z.infer<
  typeof InitializeClientCapabilitiesSchema
>

/** 当前运行时能力快照；允许驱动列表为空，以支持仅控制面就绪。 */
export const HarnessCapabilitiesSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 已注册驱动，同一类别只出现一次。 */
    drivers: z
      .array(DriverDescriptorSchema)
      .refine(
        (drivers) =>
          new Set(drivers.map((driver) => driver.kind)).size === drivers.length,
        { error: '驱动类别不能重复' },
      ),
    /** 当前连接的实际传输能力与限制。 */
    transport: TransportCapabilitiesSchema,
  }),
)

/** 初始化和后续能力查询共用的能力快照。 */
export type HarnessCapabilities = z.infer<typeof HarnessCapabilitiesSchema>

/** 能力查询无需参数，查询范围由已认证连接决定。 */
export type CapabilitiesReadRequest = Omit<
  JsonRpcRequest,
  'method' | 'params'
> & {
  /** 固定能力查询方法名。 */
  method: typeof CAPABILITIES_READ_METHOD
  /** 查询省略参数，不接受客户端选择其他身份范围。 */
  params?: never
}

/** 查询结果复用初始化中的能力快照。 */
export type CapabilitiesReadResult = HarnessCapabilities

/** 查询结果复用同一份快照校验规则。 */
export const CapabilitiesReadResultSchema = HarnessCapabilitiesSchema

/** 能力查询的成功响应。 */
export type CapabilitiesReadSuccessResponse =
  JsonRpcSuccessResponse<CapabilitiesReadResult>

/** 完整能力查询请求校验，要求 ID 并省略 params。 */
export const CapabilitiesReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(CAPABILITIES_READ_METHOD),
  }),
) satisfies z.ZodType<CapabilitiesReadRequest>

/** 完整查询成功响应校验，复用初始化的能力数据格式。 */
export const CapabilitiesReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: CapabilitiesReadResultSchema,
  }),
) satisfies z.ZodType<CapabilitiesReadSuccessResponse>
