/** JSON 基础值，包括字符串、数字、布尔值和 null。 */
export type JsonPrimitive = string | number | boolean | null

/** 可嵌套的 JSON 值，支持对象和数组。 */
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[]

/** JSON 对象，属性值必须是 JSON 值。 */
export type JsonObject = { [key: string]: JsonValue }

/** RPC 请求标识，用于匹配请求与响应。 */
export type JsonRpcId = string | number
