/** 维护单个智能体的事务式上下文和工具循环，不依赖模型名称、域名或专有 SDK。 */
import { randomUUID } from "node:crypto";

import { z } from "zod";

import { createLogger } from "../logger";
import { AiError, aiErrorDiagnostic } from "./errors";
import { prepareHistory, toolResultMessages } from "./tool-results";
import type { AiConfig, AiLogger, AiMessage, AiProvider, AiResponse, AiTool, AiToolResult } from "./types";

interface AgentSessionOptions {
  readonly provider: AiProvider;
  readonly tools: readonly AiTool[];
  readonly systemPrompt: string;
  readonly config: Pick<AiConfig, "turnTimeoutMs" | "maxToolRounds">;
  readonly scope: string;
  readonly logger?: AiLogger;
  readonly maxHistoryBytes?: number;
  readonly maxHistoryImages?: number;
  readonly onTool?: (name: string) => void;
}

interface TurnOptions {
  /** 不同业务阶段只开放相应提交工具，批准前不能执行最终生成。 */
  readonly allowedTools?: readonly string[];
  readonly signal?: AbortSignal;
  readonly isComplete?: () => boolean;
  readonly finalizePrompt?: string;
  readonly redact?: (text: string) => string;
}

/** 除主动中止请求外，也隔离不支持取消的本地任务；它的迟到结果不能推进会话。 */
export async function awaitWithSignal<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return task();
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

export class AgentSession {
  private history: AiMessage[] = [];
  private active: AbortController | null = null;
  private closed = false;
  private readonly tools = new Map<string, { tool: AiTool; schema: z.ZodType }>();
  private readonly log: AiLogger;

  constructor(private readonly options: AgentSessionOptions) {
    this.log = options.logger ?? createLogger("AI/session");
    for (const tool of options.tools) {
      if (this.tools.has(tool.name) || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)) {
        throw new AiError("TOOL_DEFINITION_INVALID", "工具名称无效或重复。", { stage: "register" });
      }
      try {
        this.tools.set(tool.name, { tool, schema: z.fromJSONSchema(tool.parameters) });
      } catch (error) {
        this.log.error("工具参数结构无法编译", {
          function: "AgentSession.constructor", scope: options.scope, tool: tool.name,
          ...aiErrorDiagnostic(error),
        });
        throw new AiError("TOOL_DEFINITION_INVALID", "工具参数结构无法校验。", { stage: "register", tool: tool.name });
      }
    }
  }

  /** 取消只影响当前轮，成功历史仍可在下次使用；关闭会话则同时清理历史。 */
  cancel(): void {
    this.active?.abort(new AiError("REQUEST_CANCELLED", "智能体执行已取消。"));
  }

  dispose(): void {
    this.closed = true;
    this.cancel();
    this.history = [];
  }

  /** 不截断半组工具消息，超出预算时明确终止，交由业务层重新建立会话。 */
  private checkContext(messages: readonly AiMessage[]): void {
    const bytes = Buffer.byteLength(JSON.stringify(messages), "utf8");
    const images = messages.reduce((count, message) => count +
      (message.role === "user" && Array.isArray(message.content)
        ? message.content.filter((part) => part.type === "image").length : 0), 0);
    if (bytes > (this.options.maxHistoryBytes ?? 16 * 1024 * 1024) ||
        images > (this.options.maxHistoryImages ?? 24) || messages.length > 1200) {
      throw new AiError("CONTEXT_LIMIT", "会话上下文过大，请重新分析或缩小查询范围。", {
        stage: "context", bytes, images, messages: messages.length,
      });
    }
  }

  /** 整轮成功后才提交历史，失败和取消不会遗留未配对的工具消息。 */
  async run(prompt: string, turn: TurnOptions = {}): Promise<AiResponse> {
    if (this.closed) throw new AiError("SESSION_CLOSED", "智能体会话已关闭。");
    if (this.active) throw new AiError("SESSION_BUSY", "当前智能体会话正在执行，请等待完成。");
    const controller = new AbortController();
    this.active = controller;
    const timer = setTimeout(() => controller.abort(new AiError("TURN_TIMEOUT", "智能体执行超过总时间限制。")), this.options.config.turnTimeoutMs);
    const signal = turn.signal ? AbortSignal.any([controller.signal, turn.signal]) : controller.signal;
    const executionId = randomUUID();
    const context = { function: "AgentSession.run", scope: this.options.scope, executionId };
    const startedAt = Date.now();
    let rounds = 0;
    let finalized = false;
    const redact = turn.redact ?? ((text: string) => text);
    try {
      const allowed = new Set(turn.allowedTools ?? this.tools.keys());
      if ([...allowed].some((name) => !this.tools.has(name))) {
        throw new AiError("TOOL_DEFINITION_INVALID", "当前阶段包含未注册的工具。", { stage: "phase" });
      }
      const messages: AiMessage[] = [
        { role: "system", content: this.options.systemPrompt },
        ...prepareHistory(this.history, redact), { role: "user", content: redact(prompt) },
      ];
      this.log.info("智能体开始执行", context);
      while (true) {
        signal.throwIfAborted();
        this.checkContext(messages);
        const response = await awaitWithSignal(() => this.options.provider.complete({
          messages: structuredClone(messages),
          ...(allowed.size ? { tools: [...this.tools.values()].filter(({ tool }) => allowed.has(tool.name)).map(({ tool }) => ({
            name: tool.name, description: tool.description, parameters: tool.parameters,
          })), toolChoice: "auto" as const } : {}), signal,
        }), signal);
        signal.throwIfAborted();
        messages.push(response.message);
        const calls = response.message.toolCalls ?? [];
        if (calls.length > 32 || new Set(calls.map((call) => call.id)).size !== calls.length) {
          throw new AiError("RESPONSE_INVALID", "单轮工具调用过多或调用 ID 重复。", { stage: "tools" });
        }
        if (calls.length) {
          if (++rounds > this.options.config.maxToolRounds) {
            throw new AiError("TOOL_LIMIT", "智能体达到最大工具调用轮数，已停止执行。", { stage: "tools", rounds });
          }
          const results: { id: string; name: string; result: AiToolResult }[] = [];
          for (const call of calls) {
            signal.throwIfAborted();
            const entry = allowed.has(call.name) ? this.tools.get(call.name) : undefined;
            let result: AiToolResult;
            if (turn.isComplete?.()) {
              result = { text: "业务结果已提交，本次额外调用未执行。", failed: true };
            } else if (!entry) {
              result = { text: "未知工具，请只调用已注册的工具。", failed: true };
            } else {
              result = await this.executeTool(entry, call.arguments, signal, context);
            }
            signal.throwIfAborted();
            results.push({ id: call.id, name: entry ? call.name : "unknown", result });
          }
          messages.push(...toolResultMessages(results));
        }
        this.checkContext(messages);
        if (turn.isComplete ? turn.isComplete() : !calls.length) {
          signal.throwIfAborted();
          this.history = structuredClone(messages.slice(1));
          this.log.info("智能体执行完成", { ...context, rounds, elapsedMs: Date.now() - startedAt });
          return response;
        }
        if (!calls.length) {
          if (!finalized && turn.finalizePrompt) {
            finalized = true;
            messages.push({ role: "user", content: turn.finalizePrompt });
          } else {
            throw new AiError("SUBMISSION_MISSING", "智能体结束但未提交有效业务结果。", { stage: "submit", rounds });
          }
        }
      }
    } catch (error) {
      const failure = signal.aborted
        ? signal.reason instanceof AiError ? signal.reason : new AiError("REQUEST_CANCELLED", "智能体执行已取消。")
        : error instanceof AiError ? error : new AiError("TOOL_EXECUTION_FAILED", "智能体执行异常。", { stage: "run" });
      this.log.error("智能体执行失败", {
        ...context, code: failure.code, rounds, elapsedMs: Date.now() - startedAt,
        ...aiErrorDiagnostic(failure), context: failure.context,
        ...(error instanceof Error && !(error instanceof AiError) ? {
          originalType: error.name,
          originalStack: error.stack?.split("\n").filter((line) => /^\s+at\s/.test(line)).join("\n"),
        } : {}),
      });
      throw failure;
    } finally {
      clearTimeout(timer);
      if (this.active === controller) this.active = null;
    }
  }

  /** 参数错误交给模型纠正；不向模型或日志回显原始参数及工具异常正文。 */
  private async executeTool(
    entry: { tool: AiTool; schema: z.ZodType },
    raw: string,
    signal: AbortSignal,
    context: Record<string, unknown>,
  ): Promise<AiToolResult> {
    let argumentsValue: unknown;
    try {
      if (raw.length > 128 * 1024) return { text: "工具参数过长，请缩小范围。", failed: true };
      argumentsValue = JSON.parse(raw);
    } catch {
      return { text: "工具参数必须是有效 JSON，请修正后重试。", failed: true };
    }
    const parsed = entry.schema.safeParse(argumentsValue);
    if (!parsed.success) {
      return { text: `工具参数不符合结构要求，请检查：${parsed.error.issues.map((issue) => issue.path.join(".") || "根节点").join("、")}`, failed: true };
    }
    const startedAt = Date.now();
    try {
      signal.throwIfAborted();
      this.options.onTool?.(entry.tool.name);
      const result = await awaitWithSignal(async () => entry.tool.handler(parsed.data, { signal }), signal);
      signal.throwIfAborted();
      this.log.info("本地工具执行完成", {
        ...context, tool: entry.tool.name, failed: result.failed ?? false, elapsedMs: Date.now() - startedAt,
      });
      return result;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      this.log.error("本地工具执行异常", {
        ...context, tool: entry.tool.name, elapsedMs: Date.now() - startedAt,
        errorType: error instanceof Error ? error.name : typeof error,
        description: "工具发生异常，原始错误正文可能含录制内容，因此仅记录调用栈。",
        stack: error instanceof Error ? error.stack?.split("\n").filter((line) => /^\s+at\s/.test(line)).join("\n") : undefined,
      });
      return { text: "本地工具执行异常。请调整查询范围或根据已有证据继续；无法完成时明确说明。", failed: true };
    }
  }
}
