/** 直接请求 Chat Completions 接口；仅负责协议转换，不执行工具或管理会话。 */
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { createLogger } from "../../logger";
import { AiError, aiErrorDiagnostic, redactAiText } from "../errors";
import { validateAiConfig } from "../config-validation";
import type {
  AiConfig, AiLogger, AiMessage, AiProvider, AiRequest, AiResponse,
} from "../types";

const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_ATTEMPTS = 2;
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

const callSchema = z.object({
  id: z.string().min(1),
  name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  arguments: z.string(),
});
const imageSchema = z.object({
  type: z.literal("image"),
  data: z.string().min(4).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  description: z.string().optional(),
});
const messageSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("system"), content: z.string() }),
  z.object({
    role: z.literal("user"),
    content: z.union([z.string(), z.array(z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string() }), imageSchema,
    ])).min(1)]),
  }),
  z.object({
    role: z.literal("assistant"), content: z.string().nullable(),
    reasoningContent: z.string().nullable().optional(),
    toolCalls: z.array(callSchema).min(1).optional(),
  }),
  z.object({ role: z.literal("tool"), toolCallId: z.string().min(1), content: z.string() }),
]);
const requestSchema = z.object({
  messages: z.array(messageSchema).min(1).max(5000),
  tools: z.array(z.object({
    name: callSchema.shape.name,
    description: z.string(),
    parameters: z.record(z.string(), z.unknown()).refine((value) => value.type === "object"),
  })).min(1).max(128).optional(),
  toolChoice: z.union([
    z.enum(["auto", "none", "required"]), z.object({ name: callSchema.shape.name }),
  ]).optional(),
});
const responseSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().min(1),
    message: z.object({
      role: z.literal("assistant"),
      content: z.string().nullable().optional(),
      reasoning_content: z.string().nullable().optional(),
      refusal: z.string().nullable().optional(),
      tool_calls: z.array(z.object({
        id: z.string().min(1), type: z.literal("function"),
        function: z.object({ name: callSchema.shape.name, arguments: z.string() }),
      })).optional(),
    }),
  })).length(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative().optional(),
    completion_tokens: z.number().int().nonnegative().optional(),
    total_tokens: z.number().int().nonnegative().optional(),
  }).optional(),
});

/** 只序列化协议字段，避免将工具函数或业务对象带入网络请求。 */
function wireMessage(message: AiMessage): Record<string, unknown> {
  if (message.role === "tool") {
    return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
  }
  if (message.role === "assistant") {
    return {
      role: "assistant", content: message.content,
      ...(message.reasoningContent !== undefined ? { reasoning_content: message.reasoningContent } : {}),
      ...(message.toolCalls ? { tool_calls: message.toolCalls.map((call) => ({
        id: call.id, type: "function", function: { name: call.name, arguments: call.arguments },
      })) } : {}),
    };
  }
  if (message.role === "system" || typeof message.content === "string") {
    return { role: message.role, content: message.content };
  }
  return {
    role: "user",
    content: message.content.flatMap((part) => part.type === "text"
      ? [{ type: "text", text: part.text }]
      : [
        ...(part.description ? [{ type: "text", text: part.description }] : []),
        { type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } },
      ] as Record<string, unknown>[]),
  };
}

/** 在发送前拒绝缺少配对结果的历史，避免模型服务返回难以定位的协议错误。 */
function requirePairedTools(messages: readonly AiMessage[]): void {
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.role === "tool") {
      if (!pending.delete(message.toolCallId)) {
        throw new AiError("REQUEST_INVALID", "工具结果没有匹配的待处理调用。", { stage: "messages" });
      }
      continue;
    }
    if (pending.size) {
      throw new AiError("REQUEST_INVALID", "工具结果未全部返回，不能插入其他消息。", { stage: "messages" });
    }
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        if (pending.has(call.id)) throw new AiError("REQUEST_INVALID", "工具调用 ID 重复。", { stage: "messages" });
        pending.add(call.id);
      }
    }
  }
  if (pending.size) throw new AiError("REQUEST_INVALID", "请求历史缺少工具结果。", { stage: "messages" });
}

function requestBody(request: AiRequest, config: AiConfig): string {
  const parsed = requestSchema.safeParse(request);
  if (!parsed.success) {
    throw new AiError("REQUEST_INVALID", "模型请求的消息、图片或工具定义无效。", {
      stage: "serialize", fields: parsed.error.issues.map((issue) => issue.path.join(".")),
    });
  }
  const { messages, tools, toolChoice } = parsed.data;
  if (config.supportsImages === false && messages.some((message) => Array.isArray(message.content) && message.content.some((part) => part.type === "image"))) {
    throw new AiError("REQUEST_INVALID", "浏览器当前模型未开启图像能力，请在浏览器中选择支持图片分析的模型。", { stage: "serialize" });
  }
  requirePairedTools(messages);
  const names = new Set(tools?.map((tool) => tool.name));
  if (names.size !== (tools?.length ?? 0) ||
      (toolChoice && toolChoice !== "none" && !tools?.length) ||
      (typeof toolChoice === "object" && !names.has(toolChoice.name))) {
    throw new AiError("REQUEST_INVALID", "工具名称重复或工具选择未匹配已注册的定义。", { stage: "serialize" });
  }
  const body = JSON.stringify({
    model: config.model, stream: false, messages: messages.map(wireMessage),
    ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
    ...(config.reasoningEffort ? { reasoning_effort: config.reasoningEffort } : {}),
    ...(tools ? { tools: tools.map((tool) => ({ type: "function", function: tool })) } : {}),
    ...(toolChoice ? { tool_choice: typeof toolChoice === "object"
      ? { type: "function", function: { name: toolChoice.name } } : toolChoice } : {}),
  });
  if (Buffer.byteLength(body, "utf8") > MAX_REQUEST_BYTES) {
    throw new AiError("REQUEST_INVALID", "模型请求超过 32 MiB，请减少截图或历史消息。", { stage: "serialize" });
  }
  return body;
}

/** 限制响应体占用，同时让取消和超时覆盖到响应读取阶段。 */
async function readResponse(response: Response): Promise<string> {
  if (!response.body) throw new AiError("RESPONSE_INVALID", "模型服务返回了空响应体。", { stage: "read" });
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new AiError("RESPONSE_TOO_LARGE", "模型响应超过 8 MiB，已停止读取。", { stage: "read" });
      }
      chunks.push(next.value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    reader.releaseLock();
  }
}

function parseResponse(text: string, requestId?: string): AiResponse {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new AiError("RESPONSE_INVALID", "模型服务返回了非 JSON 内容。", {
      stage: "parse", requestId, errorType: error instanceof Error ? error.name : typeof error,
    });
  }
  const parsed = responseSchema.safeParse(value);
  if (!parsed.success) {
    throw new AiError("RESPONSE_INVALID", "模型响应不符合 Chat Completions 协议。", {
      stage: "parse", requestId, fields: parsed.error.issues.map((issue) => issue.path.join(".")),
    });
  }
  const { message, finish_reason: finishReason } = parsed.data.choices[0];
  if (finishReason === "length") {
    throw new AiError("RESPONSE_TRUNCATED", "模型输出达到长度限制，不能使用不完整结果。", { stage: "parse", requestId });
  }
  if (finishReason === "content_filter" || message.refusal) {
    throw new AiError("RESPONSE_REFUSED", "模型服务拒绝处理本次请求。", { stage: "parse", requestId });
  }
  const toolCalls = message.tool_calls?.map((call) => ({
    id: call.id, name: call.function.name, arguments: call.function.arguments,
  }));
  if ((finishReason === "tool_calls" && !toolCalls?.length) ||
      new Set(toolCalls?.map((call) => call.id)).size !== (toolCalls?.length ?? 0) ||
      (!message.content?.trim() && !toolCalls?.length)) {
    throw new AiError("RESPONSE_INVALID", "模型未返回有效文字或完整工具调用。", { stage: "parse", requestId });
  }
  const usage = parsed.data.usage;
  return {
    message: {
      role: "assistant", content: message.content ?? null,
      ...(message.reasoning_content !== undefined ? { reasoningContent: message.reasoning_content } : {}),
      ...(toolCalls?.length ? { toolCalls } : {}),
    },
    finishReason, requestId,
    ...(usage ? { usage: {
      inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens, totalTokens: usage.total_tokens,
    } } : {}),
  };
}

function httpError(status: number, requestId?: string): AiError {
  const entry = status === 401 ? ["AUTHENTICATION_FAILED", "模型认证失败，请检查 API Key。"] as const
    : status === 403 ? ["ACCESS_DENIED", "模型服务拒绝访问，请检查账号或模型权限。"] as const
      : status === 404 ? ["MODEL_NOT_FOUND", "模型或接口不存在，请检查 model 和 baseUrl。"] as const
        : status === 429 ? ["RATE_LIMITED", "模型服务限流，请稍后重试。"] as const
          : status >= 500 ? ["SERVICE_ERROR", "模型服务发生错误。"] as const
            : ["REQUEST_FAILED", "模型请求被拒绝，请检查接口协议和模型能力。"] as const;
  return new AiError(entry[0], `${entry[1]}（HTTP ${status}）`, { stage: "http", status, requestId });
}

export class ChatCompletionsProvider implements AiProvider {
  private readonly config: AiConfig;
  private readonly fetcher: typeof fetch;
  private readonly log: AiLogger;

  constructor(config: AiConfig, options: { fetch?: typeof fetch; logger?: AiLogger } = {}) {
    this.config = validateAiConfig(config, { allowNoAuth: true });
    this.fetcher = options.fetch ?? fetch;
    this.log = options.logger ?? createLogger("AI/chat-completions");
  }

  /** 一次超时覆盖全部尝试，取消后不重试；不跟随重定向转发认证信息。 */
  async complete(request: AiRequest): Promise<AiResponse> {
    const operationId = randomUUID();
    const startedAt = Date.now();
    const timeout = AbortSignal.timeout(this.config.requestTimeoutMs);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
    const secrets = [this.config.apiKey, ...Object.values(this.config.headers ?? {})];
    const context = {
      function: "ChatCompletionsProvider.complete", operationId,
      model: redactAiText(this.config.model, secrets),
      serviceHost: redactAiText(new URL(this.config.baseUrl).host, secrets),
    };
    let stage = "serialize";
    let attempt = 0;
    try {
      signal.throwIfAborted();
      const body = requestBody(request, this.config);
      this.log.info("开始模型请求", { ...context, requestBytes: Buffer.byteLength(body), messageCount: request.messages.length });
      for (attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        stage = "fetch";
        const response = await this.fetcher(`${this.config.baseUrl}/chat/completions`, {
          method: "POST", redirect: "error", signal,
          headers: this.requestHeaders(),
          body,
        });
        const rawId = response.headers.get("x-request-id") ?? response.headers.get("request-id");
        const requestId = rawId ? redactAiText(rawId, secrets).replace(/[\r\n]/g, "").slice(0, 128) : undefined;
        if (!response.ok) {
          // 服务端错误正文可能回显录制内容或密钥，默认只记录状态和请求标识。
          await response.body?.cancel();
          if (RETRYABLE_STATUS.has(response.status) && attempt < MAX_ATTEMPTS) {
            const seconds = Number(response.headers.get("retry-after"));
            const retryMs = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 2000) : 250;
            this.log.warn("模型请求将有限重试", { ...context, attempt, status: response.status, requestId, retryMs });
            stage = "retry";
            await delay(retryMs, undefined, { signal });
            continue;
          }
          throw httpError(response.status, requestId);
        }
        stage = "read";
        const text = await readResponse(response);
        signal.throwIfAborted();
        stage = "parse";
        const result = parseResponse(text, requestId);
        this.log.info("模型请求完成", {
          ...context, attempt, requestId, elapsedMs: Date.now() - startedAt,
          toolCallCount: result.message.toolCalls?.length ?? 0, usage: result.usage,
        });
        return result;
      }
      throw new AiError("REQUEST_FAILED", "模型请求未能完成。", { stage });
    } catch (error) {
      const failure = request.signal?.aborted
        ? new AiError("REQUEST_CANCELLED", "模型请求已取消。", { stage })
        : timeout.aborted
          ? new AiError("REQUEST_TIMEOUT", "模型请求超时，已停止等待。", { stage })
          : error instanceof AiError ? error
            : new AiError("REQUEST_FAILED", "模型请求失败，请检查网络、接口地址和配置。", {
              stage, original: aiErrorDiagnostic(error, secrets),
            });
      this.log.error("模型请求失败", {
        ...context, attempt, elapsedMs: Date.now() - startedAt,
        code: failure.code, ...aiErrorDiagnostic(failure, secrets), context: failure.context,
      });
      throw failure;
    }
  }

  /** 自定义头沿用浏览器设置，使用 Headers 统一大小写，免认证时不发送空 Bearer。 */
  private requestHeaders(): Headers {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (this.config.apiKey) headers.set("Authorization", `Bearer ${this.config.apiKey}`);
    for (const [name, value] of Object.entries(this.config.headers ?? {})) headers.set(name, value);
    return headers;
  }
}
