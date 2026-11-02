/** 统一校验浏览器提供的模型配置并生成只读对象，不读取文件或发送请求。 */
import { z } from "zod";

import { AiError } from "./errors";
import type { AiConfig } from "./types";

const PLACEHOLDER = /请填写|your[-_ ]?(?:api|model|key)|replace[-_ ]?me|<[^>]+>/i;
const requiredText = z.string().trim().min(1)
  .refine((value) => !PLACEHOLDER.test(value));
const configSchema = z.object({
  schemaVersion: z.literal(1),
  protocol: z.literal("openai-chat-completions"),
  baseUrl: requiredText,
  apiKey: requiredText.refine((value) => !/\s/.test(value)),
  model: requiredText,
  headers: z.record(
    z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
    z.string().refine((value) => !/[\r\n]/.test(value)),
  ).refine((headers) =>
    new Set(Object.keys(headers).map((name) => name.toLowerCase())).size ===
      Object.keys(headers).length,
  ).optional(),
  temperature: z.number().min(0).max(2).optional(),
  reasoningEffort: z.string().trim().min(1).optional(),
  supportsImages: z.boolean().optional(),
  requestTimeoutMs: z.number().int().min(1000).max(600000).default(120000),
  turnTimeoutMs: z.number().int().min(1000).max(3600000).default(600000),
  maxToolRounds: z.number().int().min(1).max(100).default(20),
}).strict();

/** 拒绝地址中的凭据及查询参数，防止认证信息随地址进入日志或被意外转发。 */
export function validateAiConfig(
  value: unknown,
  options: { allowNoAuth?: boolean } = {},
): AiConfig {
  // 是否允许免认证由调用方明确指定，避免把漏填密钥当作有效配置。
  const schema = options.allowNoAuth
    ? configSchema.extend({
      apiKey: z.string().trim()
        .refine((key) => !/\s/.test(key) && !PLACEHOLDER.test(key)).default(""),
    })
    : configSchema;
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AiError("CONFIG_INVALID", "模型配置字段无效，请检查必填项、占位内容和数值范围。", {
      fields: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.code,
      })),
    });
  }
  const config = parsed.data;
  let address: URL;
  try {
    address = new URL(config.baseUrl);
  } catch {
    throw new AiError("CONFIG_INVALID", "baseUrl 必须是有效的 HTTP 或 HTTPS 基础地址。", {
      field: "baseUrl",
    });
  }
  if (
    !["http:", "https:"].includes(address.protocol) ||
    address.username || address.password || address.search || address.hash ||
    /\/chat\/completions\/?$/i.test(address.pathname) ||
    address.hostname.endsWith(".example")
  ) {
    throw new AiError("CONFIG_INVALID", "baseUrl 不能使用示例地址、内嵌凭据、查询参数或完整聊天接口路径。", {
      field: "baseUrl",
    });
  }
  if (config.turnTimeoutMs < config.requestTimeoutMs) {
    throw new AiError("CONFIG_INVALID", "turnTimeoutMs 不能小于 requestTimeoutMs。", {
      fields: ["turnTimeoutMs", "requestTimeoutMs"],
    });
  }
  return Object.freeze({
    ...config,
    ...(config.headers && { headers: Object.freeze({ ...config.headers }) }),
    baseUrl: address.href.replace(/\/+$/, ""),
  });
}
