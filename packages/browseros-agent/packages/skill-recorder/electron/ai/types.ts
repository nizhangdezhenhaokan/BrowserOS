/** 定义项目自己的模型协议，避免配置、智能体和业务工具依赖第三方 SDK 类型。 */
export interface AiConfig {
  readonly schemaVersion: 1;
  readonly protocol: "openai-chat-completions";
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly temperature?: number;
  readonly reasoningEffort?: string;
  readonly supportsImages?: boolean;
  readonly requestTimeoutMs: number;
  readonly turnTimeoutMs: number;
  readonly maxToolRounds: number;
}

export interface AiTextContent {
  readonly type: "text";
  readonly text: string;
}

/** 图片只接收调用方提供的字节，适配器不额外访问图片网址或读取本地文件。 */
export interface AiImageContent {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: "image/png" | "image/jpeg" | "image/webp";
  readonly description?: string;
}

export type AiContent = AiTextContent | AiImageContent;

/** 保留原始参数文本，将参数解析和业务校验留给后续的工具执行层。 */
export interface AiToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
}

export type AiMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string | readonly AiContent[] }
  | {
    readonly role: "assistant";
    readonly content: string | null;
    /** 部分兼容服务要求原样回传此字段；仅用于协议上下文，不输出到界面或日志。 */
    readonly reasoningContent?: string | null;
    readonly toolCalls?: readonly AiToolCall[];
  }
  | { readonly role: "tool"; readonly toolCallId: string; readonly content: string };

export interface AiToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface AiToolResult {
  readonly text: string;
  readonly images?: readonly AiImageContent[];
  readonly failed?: boolean;
}

/** 工具实现与协议定义分开，HTTP 请求中只序列化名称、说明和参数结构。 */
export interface AiTool extends AiToolDefinition {
  readonly handler: (
    argumentsValue: unknown,
    context: { readonly signal: AbortSignal },
  ) => AiToolResult | Promise<AiToolResult>;
}

export interface AiRequest {
  readonly messages: readonly AiMessage[];
  readonly tools?: readonly AiToolDefinition[];
  readonly toolChoice?: "auto" | "none" | "required" | { readonly name: string };
  readonly signal?: AbortSignal;
}

export interface AiResponse {
  readonly message: Extract<AiMessage, { role: "assistant" }>;
  readonly finishReason: string;
  readonly requestId?: string;
  readonly usage?: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly totalTokens?: number;
  };
}

/** 一次调用对应一次模型请求；工具循环和会话历史将在独立模块实现。 */
export interface AiProvider {
  complete(request: AiRequest): Promise<AiResponse>;
}

export interface AiLogger {
  info(message: string, context: Record<string, unknown>): void;
  warn(message: string, context: Record<string, unknown>): void;
  error(message: string, context: Record<string, unknown>): void;
}
