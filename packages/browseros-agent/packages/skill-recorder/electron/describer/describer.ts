/** 通过配置的模型 API 分析录制，业务结果持久化与会话执行相互分离。 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";


import {
  AnalysisSchema,
  toAnalysis,
  type Analysis,
  type AnalysisFeedback,
  type AnalysisSubmission,
} from "../../common/analysis";
import type { AnalyzeProgress } from "../../common/ipc";
import type { SessionMeta } from "../../common/types";
import { FrameExtractor } from "../frames/extractor";
import { createLogger } from "../logger";
import { AgentSession, awaitWithSignal } from "../ai/agent-session";
import type { AiConfigSnapshot, AiConfigSource } from "../ai/config-source";
import { AiError, aiErrorDiagnostic } from "../ai/errors";
import { browserAiConfigSource } from "../ai/browser-config";
import { ChatCompletionsProvider } from "../ai/providers/chat-completions";
import type { AiConfig, AiProvider } from "../ai/types";
import { sessionsRoot, sessionDir, isValidSessionId } from "../recorder/session-store";
import { BROWSER_DESCRIBER_INSTRUCTIONS, DESCRIBER_INSTRUCTIONS } from "./instructions";
import { createDescriberTools, type RedactionContext } from "./tools";

const log = createLogger("Describer");

/** Cap on simultaneously-held live agent sessions; oldest idle ones are evicted. */
const MAX_LIVE_SESSIONS = 4;

const KICKOFF_PROMPT =
  "还原用户在本次录制中执行的操作。先调用 get_timeline，再针对不明确的部分读取事件；仅在事件存在歧义时查看截图。形成可靠结论后，调用 submit_analysis 提交整体意图和有序步骤。";
const BROWSER_KICKOFF_PROMPT =
  "读取 get_events，按实际网页操作归纳用户意图、关键步骤和页面结果，然后调用 submit_analysis。";

const NUDGE_PROMPT =
  "现在请调用 submit_analysis，提交你对整体意图和有序步骤的最佳分析结果。";

/** 延迟准备使脱敏也受同一次分析的取消信号约束。 */
type RedactionInput = RedactionContext | ((signal: AbortSignal) => Promise<RedactionContext>);

interface VideoMeta {
  startEpoch: number;
  stopEpoch?: number;
  durationMs: number;
  framesFile?: string;
}

/** A live, resumable analysis session for one recording. */
interface LiveSession {
  sessionId: string;
  scope?: Analysis["scope"];
  sessionDir: string;
  agent: AgentSession;
  configVersion: string;
  revision: number;
  feedbackLog: Analysis["feedbackLog"];
  /** Mutable capture slot the `submit_analysis` tool writes into. */
  holder: { submission: AnalysisSubmission | undefined };
  /** Mutable redaction slot; set per turn so tools mask outgoing data. */
  redaction: { current: RedactionContext | null };
}

function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Load a persisted analysis from a session dir (validated), or null. */
export function loadPersistedAnalysis(sessionId: string): Analysis | null {
  if (!isValidSessionId(sessionId)) return null;
  const file = path.join(sessionsRoot(), sessionId, "analysis.json");
  const raw = readJson<unknown>(file);
  if (!raw) return null;
  const parsed = AnalysisSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * 每条录制保留独立会话，反馈时检查配置版本并重新绑定脱敏策略。
 * 配置、请求或执行失败直接上报，不回退其他模型或 Copilot。
 */
export class Describer {
  private readonly live = new Map<string, LiveSession>();
  private readonly active = new Map<string, AbortController>();
  private readonly configSource: AiConfigSource;
  private readonly providerFactory: (config: AiConfig) => AiProvider;
  private disposed = false;

  constructor(
    private readonly emitProgress: (p: AnalyzeProgress) => void,
    dependencies: { configSource?: AiConfigSource; providerFactory?: (config: AiConfig) => AiProvider } = {},
  ) {
    this.configSource = dependencies.configSource ?? browserAiConfigSource;
    this.providerFactory = dependencies.providerFactory ?? ((config) => new ChatCompletionsProvider(config));
  }

  /** 在任何异步准备之前登记操作，确保读取配置期间也能取消。 */
  private begin(sessionId: string): AbortController {
    if (this.disposed) throw new AiError("SESSION_CLOSED", "分析器已关闭。");
    if (!isValidSessionId(sessionId)) throw new Error("录制 ID 无效。");
    if (this.active.has(sessionId)) throw new Error("当前录制已有分析正在执行。");
    const operation = new AbortController();
    this.active.set(sessionId, operation);
    return operation;
  }

  /** First pass: reconstruct the session from scratch. */
  async analyze(sessionId: string, redaction?: RedactionInput, scope?: Analysis["scope"]): Promise<Analysis> {
    const operation = this.begin(sessionId);
    try {
      this.emit(sessionId, "start", "Starting analysis…");
      await this.disposeLive(sessionId); // fresh conversation each explicit analyze
      const snapshot = await awaitWithSignal(() => this.configSource.load(), operation.signal);
      const prepared = await this.prepareRedaction(redaction, operation.signal);
      operation.signal.throwIfAborted();
      const live = this.createLive(sessionId, snapshot, scope);
      live.redaction.current = prepared;
      const prompt = scope === "browser" ? BROWSER_KICKOFF_PROMPT : KICKOFF_PROMPT;
      return await this.runTurn(live, prompt, operation.signal);
    } finally {
      if (this.active.get(sessionId) === operation) this.active.delete(sessionId);
    }
  }

  /** Later pass: fold in NL feedback and revise holistically. */
  async feedback(sessionId: string, fb: AnalysisFeedback, redaction?: RedactionInput): Promise<Analysis> {
    const operation = this.begin(sessionId);
    try {
      this.emit(sessionId, "start", "Re-analyzing with your feedback…");
      const snapshot = await awaitWithSignal(() => this.configSource.load(), operation.signal);
      const prepared = await this.prepareRedaction(redaction, operation.signal);
      operation.signal.throwIfAborted();
      const prior = loadPersistedAnalysis(sessionId);
      let live = this.live.get(sessionId);
      if (!live || live.configVersion !== snapshot.version || live.scope !== prior?.scope) {
        await this.disposeLive(sessionId);
        operation.signal.throwIfAborted();
        live = this.createLive(sessionId, snapshot, prior?.scope);
      }
      live.redaction.current = prepared;
      // The feedback round is recorded in runTurn only after it produces a
      // revision, so a failed turn never leaves a phantom log entry.
      return await this.runTurn(live, renderFeedbackPrompt(fb, prior), operation.signal, fb);
    } finally {
      if (this.active.get(sessionId) === operation) this.active.delete(sessionId);
    }
  }

  /**
   * Apply a direct edit to the analysis — a user correction, NOT a re-analysis: the
   * agent is not invoked. Any subset of {title, intent, steps} may be patched; the
   * rest are untouched. Blank intent is ignored (a session always keeps a goal); the
   * title may be cleared. The edited steps become the source of truth downstream.
   */
  async edit(
    sessionId: string,
    patch: { title?: string; intent?: string; steps?: Analysis["steps"] },
  ): Promise<Analysis> {
    if (this.active.has(sessionId)) throw new Error("Wait for the current analysis to finish before editing.");
    const prior = loadPersistedAnalysis(sessionId);
    if (!prior) throw new Error("There is no analysis to edit yet.");
    const next: Analysis = { ...prior };
    if (patch.title !== undefined) next.title = patch.title.trim();
    if (patch.intent !== undefined && patch.intent.trim()) next.intent = patch.intent.trim();
    if (patch.steps !== undefined) next.steps = patch.steps;
    this.persist(sessionDir(sessionId), next);
    return next;
  }

  /** Abort an in-flight run for a session. */
  async cancel(sessionId: string): Promise<void> {
    this.active.get(sessionId)?.abort(new AiError("REQUEST_CANCELLED", "分析已取消。"));
    this.live.get(sessionId)?.agent.cancel();
  }

  /** True while an analyze/feedback turn is actively running for this session. */
  isAnalyzing(sessionId: string): boolean {
    return this.active.has(sessionId);
  }

  /**
   * Drop any live agent conversation held for a session and forget it. Called
   * before the session's files are deleted so no agent keeps its directory open.
   */
  async forget(sessionId: string): Promise<void> {
    await this.cancel(sessionId);
    await this.disposeLive(sessionId);
  }

  /**
   * Disconnect live sessions that aren't currently running — called when the
   * library window closes, so idle agent conversations don't linger. The active
   * (in-flight) session, if any, is left alone.
   */
  async evictIdle(): Promise<void> {
    for (const [id, live] of this.live) {
      if (this.active.has(id)) continue;
      this.live.delete(id);
      live.agent.dispose();
    }
  }

  /** Tear down the client + all live sessions (called on app quit). */
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const [id] of this.active) await this.cancel(id);
    for (const [id] of this.live) await this.disposeLive(id);
  }

  // --- internals -----------------------------------------------------------

  private emit(sessionId: string, phase: AnalyzeProgress["phase"], message: string): void {
    this.emitProgress({ sessionId, phase, message });
  }

  /** 取消可以立即结束等待；准备任务的迟到结果不能创建模型会话。 */
  private async prepareRedaction(input: RedactionInput | undefined, signal: AbortSignal): Promise<RedactionContext | null> {
    signal.throwIfAborted();
    return typeof input === "function" ? await awaitWithSignal(() => input(signal), signal) : input ?? null;
  }

  private createLive(sessionId: string, snapshot: AiConfigSnapshot, scope?: Analysis["scope"]): LiveSession {
    const dir = sessionDir(sessionId);
    const meta = readJson<SessionMeta>(path.join(dir, "session.json"));
    if (!meta) throw new Error(`Session ${sessionId} not found or has no session.json.`);

    const extractor = buildExtractor(dir);
    const holder: LiveSession["holder"] = { submission: undefined };
    const redaction: LiveSession["redaction"] = { current: null };

    const tools = createDescriberTools({
      sessionDir: dir,
      browser: scope === "browser",
      startedAt: meta.startedAt,
      extractor,
      redaction,
      onProgress: (m) => {
        const operation = this.active.get(sessionId);
        if (operation && !operation.signal.aborted) this.emit(sessionId, "working", m);
      },
      onSubmit: (s) => {
        const operation = this.active.get(sessionId);
        if (operation && !operation.signal.aborted) holder.submission = s;
      },
    });

    const agent = new AgentSession({
      provider: this.providerFactory(snapshot.config), tools,
      systemPrompt: scope === "browser" ? BROWSER_DESCRIBER_INSTRUCTIONS : DESCRIBER_INSTRUCTIONS,
      config: snapshot.config, scope: `analysis:${sessionId}`,
    });

    const prior = loadPersistedAnalysis(sessionId);
    const live: LiveSession = {
      sessionId,
      scope,
      sessionDir: dir,
      agent,
      configVersion: snapshot.version,
      revision: prior?.revision ?? 0,
      feedbackLog: prior?.feedbackLog ?? [],
      holder,
      redaction,
    };
    this.live.set(sessionId, live);
    this.evictOverflow(sessionId);
    return live;
  }

  /** Keep at most MAX_LIVE_SESSIONS live; disconnect the oldest idle ones. */
  private evictOverflow(keep: string): void {
    for (const [id, live] of this.live) {
      if (this.live.size <= MAX_LIVE_SESSIONS) break;
      if (id === keep || this.active.has(id)) continue;
      this.live.delete(id);
      live.agent.dispose();
    }
  }

  private async disposeLive(sessionId: string): Promise<void> {
    const live = this.live.get(sessionId);
    if (!live) return;
    this.live.delete(sessionId);
    live.agent.dispose();
  }

  private async runTurn(
    live: LiveSession,
    prompt: string,
    signal: AbortSignal,
    pendingFeedback?: AnalysisFeedback,
  ): Promise<Analysis> {
    live.holder.submission = undefined;
    this.emit(live.sessionId, "working", "正在思考…");
    await live.agent.run(prompt, {
      signal, isComplete: () => live.holder.submission !== undefined,
      finalizePrompt: NUDGE_PROMPT,
      redact: live.redaction.current?.redactText,
    });
    signal.throwIfAborted();
    const submission = live.holder.submission;
    if (!submission) throw new Error("The agent finished without submitting an analysis.");

    const revision = live.revision + 1;
    const feedbackLog = pendingFeedback ? [...live.feedbackLog, {
      revision, at: Date.now(), overall: pendingFeedback.overall, steps: pendingFeedback.steps,
    }] : live.feedbackLog;
    this.emit(live.sessionId, "drafting", "Finalizing analysis…");
    const analysis = toAnalysis(
      live.sessionId,
      revision,
      submission,
      [...feedbackLog],
      live.scope,
    );
    try {
      this.persist(live.sessionDir, analysis);
    } catch (error) {
      // 文件提交失败时丢弃模型已提交的历史，下一次从磁盘中的有效结果恢复。
      await this.disposeLive(live.sessionId);
      throw error;
    }
    live.revision = revision;
    live.feedbackLog = feedbackLog;
    this.emit(live.sessionId, "done", `Analysis ready (revision ${analysis.revision}).`);
    return analysis;
  }

  private persist(sessionDir: string, analysis: Analysis): void {
    try {
      writeFileSync(path.join(sessionDir, "analysis.json"), JSON.stringify(analysis, null, 2));
      writeFileSync(path.join(sessionDir, "analysis.md"), renderAnalysisMarkdown(analysis));
    } catch (err) {
      log.error("分析结果写入失败", {
        function: "Describer.persist", sessionDir, ...aiErrorDiagnostic(err),
      });
      throw new Error("无法保存分析结果，请检查录制目录权限和剩余空间。");
    }
  }
}

function buildExtractor(sessionDir: string): FrameExtractor | null {
  const video = readJson<VideoMeta>(path.join(sessionDir, "video.json"));
  if (!video) return null;
  const capturedFramesPath = video.framesFile && path.join(sessionDir, video.framesFile);
  if (!capturedFramesPath || !existsSync(capturedFramesPath)) return null;
  const durationMs = video.stopEpoch === undefined
    ? video.durationMs
    : video.stopEpoch - video.startEpoch;
  return new FrameExtractor({
    capturedFramesPath,
    framesDir: path.join(sessionDir, "frames"),
    anchorEpochMs: video.startEpoch,
    durationSec: durationMs > 0 ? durationMs / 1000 : undefined,
  });
}

function renderFeedbackPrompt(fb: AnalysisFeedback, prior: Analysis | null): string {
  const lines: string[] = [
    "用户已审阅分析并留下反馈。请据此修订整份分析，并",
    "再次调用 submit_analysis。若反馈指出信息缺口或错误，请通过 get_events / get_frames 重新核对证据。",
    "对于未改变的步骤，保持原步骤 ID 不变。",
    "",
  ];
  if (prior) {
    lines.push("当前分析结果：");
    lines.push(`- intent（意图，置信度 ${prior.intentConfidence}）：${prior.intent}`);
    for (const s of prior.steps) lines.push(`- ${s.id}: ${s.title} — ${s.detail}`);
    lines.push("");
  }
  lines.push(`整体意图反馈：${fb.overall?.trim() ? fb.overall.trim() : "（无）"}`);
  if (fb.steps.length) {
    lines.push("各步骤的反馈：");
    for (const s of fb.steps) {
      const title = prior?.steps.find((p) => p.id === s.stepId)?.title ?? "";
      lines.push(`- ${s.stepId}${title ? ` (${title})` : ""}: ${s.note}`);
    }
  }
  return lines.join("\n");
}

/** Human-readable rendering of an analysis (persisted alongside analysis.json). */
export function renderAnalysisMarkdown(a: Analysis): string {
  const out: string[] = [];
  out.push(`# ${a.title?.trim() || "Session analysis"}`);
  out.push("");
  out.push(`**Intent** (${a.intentConfidence}): ${a.intent}`);
  if (a.intentRationale) out.push(`\n${a.intentRationale}`);
  out.push("");
  out.push(`## Steps`);
  a.steps.forEach((s, i) => {
    const span =
      s.startMs != null ? ` _(${(s.startMs / 1000).toFixed(1)}s${s.endMs != null ? `–${(s.endMs / 1000).toFixed(1)}s` : ""})_` : "";
    out.push(`\n### ${i + 1}. ${s.title}${span}`);
    out.push(s.detail);
    if (s.apps.length) out.push(`\n- apps: ${s.apps.join(", ")}`);
    if (s.evidence.length) out.push(`- evidence: ${s.evidence.join("; ")}`);
    out.push(`- confidence: ${s.confidence}`);
  });
  out.push("");
  out.push(`_Revision ${a.revision} · generated ${new Date(a.createdAt).toISOString()}_`);
  return out.join("\n") + "\n";
}
