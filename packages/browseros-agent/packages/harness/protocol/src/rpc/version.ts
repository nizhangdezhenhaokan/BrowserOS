/** JSON-RPC 消息格式版本，用于消息中的 jsonrpc 字段。 */
export const JSON_RPC_VERSION = '2.0' as const

/** JSON-RPC 版本类型，限定为字符串 "2.0"。 */
export type JsonRpcVersion = typeof JSON_RPC_VERSION

/** Harness 应用协议版本，用于初始化协商；首期仅支持版本 1。 */
export const HARNESS_PROTOCOL_VERSION = 1 as const

/** Harness 协议版本类型，限定为当前支持的版本。 */
export type HarnessProtocolVersion = typeof HARNESS_PROTOCOL_VERSION
