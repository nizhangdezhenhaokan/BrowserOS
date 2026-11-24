import type { Analysis, AnalysisFeedback, AnalysisStep, Confidence } from "./analysis";
import type { ScreenSource } from "./screen";
import type { SensitiveReport } from "./sensitive";
import type {
  BuiltSkill,
  SkillArchitecture,
  SkillPlan,
  TargetPlacement,
} from "./skill";
import type { RecorderState } from "./types";
import type {
  SupportedShellId,
  TerminalActionResult,
  TerminalShellDescriptor,
  TerminalStatus,
} from "./terminal";

export type {
  SensitiveCategory,
  SensitiveFinding,
  SensitiveReport,
  SensitiveSeverity,
  SensitiveSource,
} from "./sensitive";

/** The last completed session — the one that can be analyzed. */
export interface LastSession {
  id: string;
  /** True once post-processing (bundle/description/frames) has finished. */
  processed: boolean;
}

/** A saved recording as shown in the sessions library. */
export interface SessionSummary {
  id: string;
  startedAt: number | null;
  stoppedAt: number | null;
  durationMs: number | null;
  /** Total bytes occupied by all files under this session's directory. */
  sizeBytes: number | null;
  /** True once post-processing produced a bundle. */
  processed: boolean;
  hasVideo: boolean;
  /** True once a skill has been built and persisted for this session. */
  hasSkill: boolean;
  /** Present once the describer has produced an analysis for this session. */
  analysis: {
    revision: number;
    createdAt: number;
    title: string;
    intent: string;
    intentConfidence: Confidence;
    stepCount: number;
  } | null;
}

export interface RecorderStatus {
  state: RecorderState;
  sessionId: string | null;
  startedAt: number | null;
  eventCount: number;
  transition: "none" | "starting" | "pausing" | "resuming" | "stopping" | "discarding";
  lastFinish: {
    sessionId: string;
    outcome: "saved" | "discarded";
  } | null;
  /** Set after a recording stops; drives the "Analyze" affordance. */
  lastSession: LastSession | null;
}

/** Streamed to the renderer while the describer agent works. */
export interface AnalyzeProgress {
  sessionId: string;
  phase: "start" | "working" | "drafting" | "done" | "error";
  message: string;
}

/** 模型相关操作使用稳定错误码，页面无需匹配认证错误文案。 */
export interface AiActionError {
  error?: string;
  errorCode?: string;
}

/** Result of an analyze / feedback round. */
export interface AnalyzeResult extends AiActionError {
  ok: boolean;
  analysis?: Analysis;
  error?: string;
  /**
   * Present when the on-device pre-send scan redacted potentially sensitive
   * details before the session was sent to the configured model — masked values in the
   * captured text, plus a count of on-screen regions blurred in frames. This is
   * purely informational — the analysis still ran and `ok` is unaffected. The
   * report carries only masked values + short redacted context, never raw values,
   * so the renderer can show a non-blocking "Redacted N details" summary.
   */
  review?: SensitiveReport;
}

/** The on-device model asset behind "Advanced protection". */
export type SensitiveModelState = "missing" | "loading" | "ready" | "error";

/**
 * 高级保护使用项目内置的 OCR 语言数据；开关独立保存，加载过程不联网。
 */
export interface SensitiveModelStatus {
  /** Persisted user opt-in. */
  enabled: boolean;
  /** Tesseract OCR language data (for frame text detection). */
  ocr: SensitiveModelState;
  error: string | null;
}

export interface SensitiveModelActionResult {
  ok: boolean;
  error?: string;
}

/** Feedback payload sent from the renderer for a re-analysis round. */
export interface AnalysisFeedbackInput extends AnalysisFeedback {
  sessionId: string;
}

/** A direct edit to the analysis, applied without re-running the agent. Any subset
 *  of fields may be sent; the rest are left untouched. */
export interface AnalysisEditInput {
  sessionId: string;
  /** New short label; empty string clears it (list falls back to the intent). */
  title?: string;
  /** New one-sentence goal; blank/whitespace is ignored (intent can't be emptied). */
  intent?: string;
  /** The full, user-edited ordered steps; replaces the current steps when present. */
  steps?: AnalysisStep[];
}

/* --- Skill Builder -------------------------------------------------------- */

/** Streamed to the renderer while the skill-builder agent works. */
export interface SkillBuildProgress {
  sessionId: string;
  phase: "start" | "working" | "drafting" | "done" | "error";
  message: string;
}

/** Start a build (or refine one) for a session's analysis. */
export interface SkillBuildInput {
  sessionId: string;
  /** 仅支持通用代理技能，由公共清单校验目标。 */
  architecture: SkillArchitecture;
  /** Natural-language refinement for the current plan; omit for the first pass. */
  feedback?: string;
}

/** Result of a propose/refine round: the plan to show the user. */
export interface SkillPlanResult extends AiActionError {
  ok: boolean;
  plan?: SkillPlan;
  error?: string;
}

/** 技能仅导出到用户选择的文件夹，不自动安装到任何宿主。 */
export type SkillPlacement = TargetPlacement;

/** Exact rendered file held in the main process until placement or discard. */
export interface SkillPreview {
  id: string;
  markdown: string;
}

export interface SkillPreviewResult extends AiActionError {
  ok: boolean;
  preview?: SkillPreview;
  error?: string;
}

/** Result of finalizing + placing a skill. */
export interface SkillCreateResult extends AiActionError {
  ok: boolean;
  /** The reviewed candidate was discarded or no longer matches the plan. */
  previewExpired?: boolean;
  skill?: BuiltSkill;
  /** Absolute path of the placed SKILL.md. */
  path?: string;
  /** How the skill was placed (echoed back for the done screen). */
  placement?: SkillPlacement;
  /** True when the user dismissed the export destination dialog — a cancel, not an error. */
  canceled?: boolean;
  error?: string;
}

export interface StartResult {
  ok: boolean;
  sessionId?: string;
  /** The recording has not started; the renderer must show the pre-recording warning. */
  privacyWarningRequired?: boolean;
  error?: string;
}

/** Per-session capture choices the user makes in the HUD before recording. */
export interface StartOptions {
  /** Electron desktop-capture source selected for this recording. */
  screenSourceId?: string;
  /** Stable OS display identity used to validate the final Electron source. */
  screenDisplayId?: string;
}

export interface StopResult {
  ok: boolean;
  sessionId?: string;
  sessionDir?: string;
  requiresTerminalConfirmation?: boolean;
  terminalCommand?: string;
  error?: string;
}

export interface DiscardResult {
  ok: boolean;
  sessionId?: string;
  requiresTerminalConfirmation?: boolean;
  terminalCommand?: string;
  error?: string;
}

/** Shared pre-recording screen preference and current display catalog. */
export interface ScreenSettingsStatus {
  screens: ScreenSource[];
  /** The preferred source, retained even while its display is disconnected. */
  preferredSourceId: string;
  preferredSourceLabel: string;
  /** The source that will actually be recorded in the next session. */
  selectedSourceId: string;
  selectedSourceLabel: string;
  preferredSourceUnavailable: boolean;
  fallback: string | null;
  error: string | null;
}

export interface ScreenSettingsResult {
  ok: boolean;
  status: ScreenSettingsStatus;
  error?: string;
}

export interface MarkerResult {
  ok: boolean;
  error?: string;
}

export interface DeleteSessionResult {
  ok: boolean;
  error?: string;
}

/** Result of packaging a recording into a downloadable debug bundle (.zip). */
export interface DebugBundleResult {
  ok: boolean;
  /** Absolute path of the written .zip on success. */
  path?: string;
  /** True when the user dismissed the save dialog — a cancel, not an error. */
  canceled?: boolean;
  error?: string;
}

/** 表示配置来源及同步结果，不能据此保证模型联网或能力已经验证。 */
export interface AiModelInfo {
  ok: boolean;
  source?: "browser";
  path: string;
  model: string | null;
  serviceHost: string | null;
  error?: string;
  errorCode?: string;
}
/** Which foreground-window provider is available on this platform. */
export interface ActiveWindowInfo {
  ok: boolean;
  provider: "koffi" | "get-windows" | "missing";
  path: string | null;
  error?: string;
}

/** How, and whether, active-tab URLs can be read on this platform. */
export interface BrowserUrlInfo {
  kind: "applescript" | "uia" | "none";
  supported: boolean;
}

/** One capture source in the doctor report, annotated with platform support. */
export interface DoctorSource {
  key: string;
  label: string;
  tier: number;
  cost: string;
  /** False when this source can't work on the current platform. */
  supported: boolean;
  /** Short reason shown when unsupported, or a setup nudge. */
  note?: string;
}

export interface DoctorReport {
  platform: NodeJS.Platform;
  aiModel: AiModelInfo;
  activeWindow: ActiveWindowInfo;
  browserUrl: BrowserUrlInfo;
  sessionsDir: string;
  activeSources: DoctorSource[];
}

/** IPC channel names — the single source of truth shared by main + preload. */
export const IPC = {
  start: "recorder:start",
  startConfirmed: "recorder:start-confirmed",
  stop: "recorder:stop",
  discard: "recorder:discard",
  screenSettings: "screen:settings",
  screenSource: "screen:source",
  screenSettingsChanged: "screen:settings-changed",
  status: "recorder:status",
  marker: "recorder:marker",
  doctor: "doctor:check",
  statusChanged: "recorder:status-changed",
  recordingPrivacyReviewed: "recorder:privacy-reviewed",
  recordingPrivacyWarningRequested: "recorder:privacy-warning-requested",
  sensitiveModelStatus: "sensitive:status",
  sensitiveSetAdvanced: "sensitive:set-advanced",
  sensitiveReloadModels: "sensitive:reload-models",
  sensitiveStatusChanged: "sensitive:status-changed",
  sensitiveGetReport: "sensitive:get-report",
  analyze: "analyze:start",
  analyzeFeedback: "analyze:feedback",
  getAnalysis: "analyze:get",
  updateAnalysis: "analyze:update",
  cancelAnalysis: "analyze:cancel",
  analyzeProgress: "analyze:progress",
  listSessions: "sessions:list",
  deleteSession: "sessions:delete",
  exportDebugBundle: "sessions:export-debug",
  buildSkill: "skill:build",
  prepareSkill: "skill:prepare",
  discardSkillPreview: "skill:discard-preview",
  createSkill: "skill:create",
  getSkill: "skill:get",
  cancelSkill: "skill:cancel",
  revealSkill: "skill:reveal",
  skillProgress: "skill:progress",
  terminalOpen: "terminal:open",
  terminalReady: "terminal:ready",
  terminalStatus: "terminal:status",
  terminalShells: "terminal:shells",
  terminalSwitchShell: "terminal:switch-shell",
  terminalInput: "terminal:input",
  terminalResize: "terminal:resize",
  terminalHide: "terminal:hide",
  terminalStatusChanged: "terminal:status-changed",
  terminalFinishConfirmationRequested: "terminal:finish-confirmation-requested",
  terminalOutput: "terminal:output",
  openLibrary: "ui:open-library",
  closeLibrary: "ui:close-library",
  recordingControlsExpanded: "ui:recording-controls-expanded",
  fitRecorderHeight: "ui:fit-recorder-height",
} as const;

/** Shape exposed on `window.skillRecorder` by the preload bridge. */
export interface SkillRecorderApi {
  /** Request a start; may require the pre-recording privacy warning first. */
  start(): Promise<StartResult>;
  /** Start once after the user explicitly proceeds through the privacy warning. */
  confirmStart(): Promise<StartResult>;
  markRecordingPrivacyReviewed(): Promise<void>;
  onRecordingPrivacyWarningRequested(cb: () => void): () => void;
  stop(forceTerminal?: boolean): Promise<StopResult>;
  discard(forceTerminal?: boolean): Promise<DiscardResult>;
  screenSettings(): Promise<ScreenSettingsStatus>;
  selectScreen(sourceId: string): Promise<ScreenSettingsResult>;
  onScreenSettingsChanged(
    cb: (status: ScreenSettingsStatus) => void,
  ): () => void;
  status(): Promise<RecorderStatus>;
  marker(note: string): Promise<MarkerResult>;
  doctor(): Promise<DoctorReport>;
  onStatusChanged(cb: (status: RecorderStatus) => void): () => void;
  openTerminal(): Promise<TerminalActionResult>;
  terminalReady(): Promise<TerminalActionResult>;
  terminalStatus(): Promise<TerminalStatus>;
  terminalShells(): Promise<TerminalShellDescriptor[]>;
  switchTerminalShell(shell: SupportedShellId): Promise<TerminalActionResult>;
  writeTerminal(data: string): void;
  resizeTerminal(columns: number, rows: number): void;
  hideTerminal(): Promise<void>;
  onTerminalStatusChanged(cb: (status: TerminalStatus) => void): () => void;
  onTerminalFinishConfirmationRequested(cb: () => void): () => void;
  onTerminalOutput(cb: (data: string) => void): () => void;
  /** Current status of the "Advanced protection" model (on-device frame OCR). */
  sensitiveModelStatus(): Promise<SensitiveModelStatus>;
  /** Toggle "Advanced protection". Enabling persists the opt-in and provisions the
   *  model (warming from cache when present, else fetching it in the background);
   *  disabling stops applying the model but keeps the cache. */
  setAdvancedProtection(enabled: boolean): Promise<SensitiveModelActionResult>;
  /** Download the on-device OCR data the Advanced layer needs and warm the engine.
   *  Safe to call
   *  repeatedly. */
  reloadSensitiveModels(): Promise<SensitiveModelActionResult>;
  onSensitiveModelStatusChanged(cb: (status: SensitiveModelStatus) => void): () => void;
  /** Load the persisted redaction summary for a session, if any. Lets the review
   *  panel rehydrate when an already-analyzed session is reopened (the live `review`
   *  from {@link analyze} is transient). Contains only masked values + counts. */
  getSensitiveReport(sessionId: string): Promise<SensitiveReport | null>;
  /** 通过配置的模型分析录制，默认使用最近完成的一条记录。
   *  Runs an on-device sensitive-detail scan first and redacts any flagged values
   *  from the text before it is sent — non-blocking; the analysis always proceeds
   *  and any redaction is reported back in `review`. */
  analyze(sessionId?: string): Promise<AnalyzeResult>;
  /** Send NL feedback and re-analyze in the same multi-turn session. */
  analyzeFeedback(input: AnalysisFeedbackInput): Promise<AnalyzeResult>;
  /** Load the persisted analysis for a session, if any. */
  getAnalysis(sessionId: string): Promise<Analysis | null>;
  /** Edit the title/intent text directly (no re-analysis). */
  updateAnalysis(input: AnalysisEditInput): Promise<AnalyzeResult>;
  /** Abort an in-flight analysis. */
  cancelAnalysis(sessionId: string): Promise<{ ok: boolean }>;
  onAnalyzeProgress(cb: (progress: AnalyzeProgress) => void): () => void;
  /** All saved recordings, newest first, for the sessions library. */
  listSessions(): Promise<SessionSummary[]>;
  /** Permanently delete a saved recording and all its artifacts from disk. */
  deleteSession(sessionId: string): Promise<DeleteSessionResult>;
  /**
   * Package a single recording (its whole session folder plus a generated
   * diagnostics file) into a .zip the user picks a location for. The bundle
   * contains private capture data; the renderer warns before calling this.
   */
  exportDebugBundle(sessionId: string): Promise<DebugBundleResult>;
  /**
   * Propose (or refine) a skill from a recording's analysis. Pass `feedback` to
   * revise the current plan in the same multi-turn conversation.
   */
  buildSkill(input: SkillBuildInput): Promise<SkillPlanResult>;
  /** 根据已编辑方案生成可审阅的 SKILL.md，正文与固定值保持一致。 */
  prepareSkill(sessionId: string, plan: SkillPlan): Promise<SkillPreviewResult>;
  discardSkillPreview(sessionId: string, previewId?: string): Promise<{ ok: boolean; error?: string }>;
  createSkill(
    sessionId: string,
    plan: SkillPlan,
    placement?: SkillPlacement,
    previewId?: string,
  ): Promise<SkillCreateResult>;
  /** Load a previously built skill for a session, if any. */
  getSkill(sessionId: string): Promise<BuiltSkill | null>;
  /** Abort an in-flight build. */
  cancelSkill(sessionId: string): Promise<{ ok: boolean }>;
  /** Reveal an exported SKILL.md in the OS file manager. */
  /** Reveal a session's exported SKILL.md in the OS file manager. */
  revealSkill(sessionId: string): Promise<{ ok: boolean }>;
  onSkillProgress(cb: (progress: SkillBuildProgress) => void): () => void;
  /** Open (and focus) the Sessions library window, docked to the recorder. */
  openLibrary(): Promise<void>;
  /** Close the Sessions library window from within it. */
  closeLibrary(): Promise<void>;
  /** Resize the recording-controls window while an overlay panel is visible. */
  setRecordingControlsExpanded(expanded: boolean): Promise<void>;
  /** Fit the compact recorder window to its rendered content height (fire-and-forget)
   *  so the fixed-width HUD never shows dead space or clips a revealed row. */
  fitRecorderHeight(height: number): void;
}
