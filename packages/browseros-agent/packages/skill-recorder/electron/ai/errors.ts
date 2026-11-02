/** 统一错误码与诊断脱敏，避免认证信息经错误对象或日志泄露。 */
export type AiErrorCode =
  | "CONFIG_MISSING"
  | "CONFIG_READ_FAILED"
  | "CONFIG_INVALID"
  | "REQUEST_INVALID"
  | "AUTHENTICATION_FAILED"
  | "ACCESS_DENIED"
  | "MODEL_NOT_FOUND"
  | "RATE_LIMITED"
  | "SERVICE_ERROR"
  | "REQUEST_FAILED"
  | "REQUEST_CANCELLED"
  | "REQUEST_TIMEOUT"
  | "RESPONSE_INVALID"
  | "RESPONSE_TOO_LARGE"
  | "RESPONSE_TRUNCATED"
  | "RESPONSE_REFUSED"
  | "SESSION_BUSY"
  | "SESSION_CLOSED"
  | "TURN_TIMEOUT"
  | "TOOL_LIMIT"
  | "TOOL_DEFINITION_INVALID"
  | "TOOL_EXECUTION_FAILED"
  | "SUBMISSION_MISSING"
  | "CONTEXT_LIMIT";

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly context: Readonly<Record<string, unknown>>;

  constructor(code: AiErrorCode, message: string, context: Record<string, unknown> = {}) {
    super(message);
    this.name = "AiError";
    this.code = code;
    this.context = Object.freeze({ ...context });
  }
}

/** 先匹配已知密钥的常见编码，再清理常见认证格式；不保存原始异常为 cause。 */
export function redactAiText(text: string, secrets: readonly string[] = []): string {
  let result = text;
  for (const secret of secrets.filter(Boolean)) {
    const variants = [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)];
    for (const variant of variants) result = result.split(variant).join("[已脱敏]");
  }
  return result
    .replace(/\bBearer\s+[^\s,"'<>]+/gi, "Bearer [已脱敏]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[已脱敏]");
}

/** 诊断包含异常类型和堆栈，但不展开未知对象或附带的请求、响应正文。 */
export function aiErrorDiagnostic(
  error: unknown,
  secrets: readonly string[] = [],
  depth = 0,
): Record<string, unknown> {
  if (!(error instanceof Error)) {
    return { errorType: typeof error, description: "抛出了非 Error 异常，未记录原始内容。" };
  }
  return {
    errorType: redactAiText(error.name, secrets),
    description: redactAiText(error.message, secrets),
    stack: redactAiText(error.stack ?? `${error.name}: ${error.message}`, secrets),
    ...(error.cause instanceof Error && depth < 2
      ? { cause: aiErrorDiagnostic(error.cause, secrets, depth + 1) }
      : {}),
  };
}
