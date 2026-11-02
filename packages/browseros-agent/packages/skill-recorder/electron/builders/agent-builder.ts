/** 构建器只管理业务会话池和操作生命周期，模型执行复用公共 AI 层。 */
import { createHash } from "node:crypto";
import type { Analysis } from "../../common/analysis";
import type { SkillArchitecture } from "../../common/skill";
import { AgentSession, awaitWithSignal } from "../ai/agent-session";
import type { AiConfigSnapshot, AiConfigSource } from "../ai/config-source";
import { AiError } from "../ai/errors";
import { browserAiConfigSource } from "../ai/browser-config";
import { ChatCompletionsProvider } from "../ai/providers/chat-completions";
import type { AiConfig, AiProvider, AiTool } from "../ai/types";
import { loadPersistedAnalysis } from "../describer/describer";
import { createLogger } from "../logger";

export interface BuilderDependencies {
  configSource?: AiConfigSource;
  providerFactory?: (config: AiConfig) => AiProvider | Promise<AiProvider>;
}
export interface BuilderContext {
  snapshot: AiConfigSnapshot;
  analysis: Analysis;
  analysisKey: string;
}
export interface BaseLive {
  sessionId: string;
  architecture: SkillArchitecture;
  agent: AgentSession;
  configVersion: string;
  analysisKey: string;
}

/** 只绑定分析内容，批准时间等展示状态变化不会无故使已审阅预览失效。 */
export function analysisInputKey(analysis: Analysis): string {
  const { revision, title, intent, intentConfidence, intentRationale, steps } = analysis;
  return createHash("sha256").update(JSON.stringify({
    revision, title, intent, intentConfidence, intentRationale, steps,
  })).digest("hex");
}

export abstract class AgentBuilder<TLive extends BaseLive> {
  protected readonly live = new Map<string, TLive>();
  protected readonly active = new Set<string>();
  protected readonly log;
  private readonly controllers = new Map<string, AbortController>();
  private readonly configSource: AiConfigSource;
  private readonly providerFactory: NonNullable<BuilderDependencies["providerFactory"]>;
  private disposed = false;

  constructor(private readonly name: string, dependencies: BuilderDependencies = {}) {
    this.log = createLogger(name);
    this.configSource = dependencies.configSource ?? browserAiConfigSource;
    this.providerFactory = dependencies.providerFactory ?? ((config) => new ChatCompletionsProvider(config));
  }
  isBuilding(sessionId: string): boolean { return this.active.has(sessionId); }

  /** 在配置读取前加锁，使准备、请求和文件选择都能被同一操作取消。 */
  protected startOperation(sessionId: string): AbortController {
    if (this.disposed) throw new AiError("SESSION_CLOSED", "构建器已关闭。");
    if (this.active.has(sessionId)) throw new Error("Wait for the current step to finish.");
    const operation = new AbortController();
    this.controllers.set(sessionId, operation);
    this.active.add(sessionId);
    return operation;
  }
  protected finishOperation(sessionId: string, operation: AbortController): void {
    if (this.controllers.get(sessionId) !== operation) return;
    this.controllers.delete(sessionId);
    this.active.delete(sessionId);
  }
  protected operationSignal(sessionId: string): AbortSignal {
    const operation = this.controllers.get(sessionId);
    if (!operation) throw new AiError("REQUEST_CANCELLED", "构建操作已结束。");
    operation.signal.throwIfAborted();
    return operation.signal;
  }
  protected requireAnalysis(sessionId: string): Analysis {
    const analysis = loadPersistedAnalysis(sessionId);
    if (!analysis) throw new Error("There is no analysis for this recording yet.");
    return analysis;
  }
  protected async prepareContext(sessionId: string): Promise<BuilderContext> {
    const signal = this.operationSignal(sessionId);
    const analysis = this.requireAnalysis(sessionId);
    const snapshot = await awaitWithSignal(() => this.configSource.load(), signal);
    signal.throwIfAborted();
    return { snapshot, analysis, analysisKey: analysisInputKey(analysis) };
  }
  protected matches(live: TLive, architecture: SkillArchitecture, context: BuilderContext): boolean {
    return live.architecture === architecture && live.configVersion === context.snapshot.version &&
      live.analysisKey === context.analysisKey;
  }
  protected async createAgent(sessionId: string, context: BuilderContext, tools: AiTool[], prompt: string): Promise<AgentSession> {
    const signal = this.operationSignal(sessionId);
    const provider = await awaitWithSignal(async () => this.providerFactory(context.snapshot.config), signal);
    signal.throwIfAborted();
    return new AgentSession({
      provider, tools, systemPrompt: prompt, config: context.snapshot.config, scope: `${this.name}:${sessionId}`,
    });
  }
  async cancel(sessionId: string): Promise<void> {
    this.controllers.get(sessionId)?.abort(new AiError("REQUEST_CANCELLED", "构建已取消。"));
    this.live.get(sessionId)?.agent.cancel();
  }
  async forget(sessionId: string): Promise<void> {
    await this.cancel(sessionId);
    await this.disposeLive(sessionId);
  }
  async evictIdle(): Promise<void> {
    for (const [id] of this.live) if (!this.active.has(id)) await this.disposeLive(id);
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const id of this.controllers.keys()) await this.cancel(id);
    for (const id of this.live.keys()) await this.disposeLive(id);
  }
  protected registerLive(live: TLive): void {
    this.live.set(live.sessionId, live);
    for (const [id, previous] of this.live) {
      if (this.live.size <= 4) break;
      if (id === live.sessionId || this.active.has(id)) continue;
      this.live.delete(id);
      previous.agent.dispose();
    }
  }
  protected async disposeLive(sessionId: string): Promise<void> {
    const live = this.live.get(sessionId);
    this.live.delete(sessionId);
    live?.agent.dispose();
  }
}
