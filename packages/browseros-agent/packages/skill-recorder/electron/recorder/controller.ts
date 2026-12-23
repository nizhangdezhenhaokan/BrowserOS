/** 串行管理录屏和操作事件的生命周期，失败时释放资源并保留诊断上下文。 */
import { randomUUID } from "node:crypto";

import { app } from "electron";
import type { RecordedBrowserEvent } from "../../../shared/src/schemas/recorded-replay";

import type { CaptureConfig } from "../../common/config";
import { EventType } from "../../common/events";
import type { TerminalCommandPayload } from "../../common/events";
import type {
  DiscardResult,
  MarkerResult,
  RecorderStatus,
  StartOptions,
  StartResult,
  StopResult,
} from "../../common/ipc";
import type { RecorderState, SessionMeta } from "../../common/types";
import { createLogger } from "../logger";
import type { Collector } from "./collector";
import { CollectorHost } from "./collector";
import { EventBus, type EventListener } from "./event-bus";
import { SessionStore } from "./session-store";

const log = createLogger("Recorder");

const BROWSER_WINDOW_CAPTURE: CaptureConfig = {
  appActivity: false,
  clipboard: false,
  windowTitles: false,
  browserUrls: false,
  terminal: false,
  video: true,
};

type RecorderStartOptions = StartOptions & {
  browserWindow?: { id: number; nativeId?: number; initialUrl?: string; embeddedId?: string };
};

function makeSessionId(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${stamp}-${randomUUID().slice(0, 8)}`;
}

/** A best-effort screen-video sidecar tied to a session's lifecycle. */
export interface SessionVideoRecorder {
  start(
    sessionDir: string,
    sourceId?: string,
    displayId?: string,
    nativeWindowId?: number,
  ): Promise<void>;
  setPaused?(paused: boolean): Promise<void>;
  stop(): Promise<unknown>;
}

export interface RecorderDeps {
  /** Resolves the capture config in effect for the next session. */
  resolveConfig: () => CaptureConfig;
  /** Builds the collectors enabled by a config. */
  buildCollectors: (config: CaptureConfig) => readonly Collector[];
  /** Optional factory for the video sidecar; only used when `config.video`. */
  createVideoRecorder?: () => SessionVideoRecorder;
  /** Permanently removes a finalized session when the user discards it. */
  deleteSession?: (sessionId: string) => Promise<void>;
  /** Optional best-effort post-processing (frames + correlation) after save. */
  postProcess?: (sessionDir: string) => Promise<void>;
  /** Current recorded-terminal activity, used to guard stop/discard. */
  terminalBusy?: () => { busy: boolean; command: string | null };
  /** Flush and close the recorded terminal before the event stream is finalized. */
  finishTerminal?: () => Promise<void>;
}

type FinishIntent = "save" | "discard";
type FinishResult = StopResult & DiscardResult;

/**
 * 通过队列串行处理界面、托盘、快捷键和退出命令，防止录制资源发生竞争。
 */
export class RecorderController {
  private store: SessionStore | null = null;
  private browserWindowId: number | undefined;
  private embeddedId: string | undefined;
  private readonly listeners = new Set<(status: RecorderStatus) => void>();
  private readonly bus = new EventBus();
  private readonly host: CollectorHost;
  private activeCollectors: readonly Collector[] = [];
  private video: SessionVideoRecorder | null = null;
  private transition: RecorderStatus["transition"] = "none";
  private lastFinish: RecorderStatus["lastFinish"] = null;
  private shuttingDown = false;
  private operations: Promise<void> = Promise.resolve();
  private readonly processing = new Set<Promise<void>>();
  private lastCompleted: { id: string; dir: string } | null = null;
  private lastProcessed = false;

  constructor(private readonly deps: RecorderDeps) {
    this.host = new CollectorHost(this.bus);
    // Every persisted event refreshes live status (event count, etc.).
    this.bus.subscribe(() => this.emit());
  }

  get state(): RecorderState {
    return this.store ? "recording" : "idle";
  }

  get paused(): boolean {
    return this.store?.paused ?? false;
  }

  recordingClock() {
    const store = this.store;
    return store ? {
      paused: store.paused,
      startedAt: store.activeStartedAt,
      elapsedMs: store.elapsedMs,
    } : null;
  }

  onRecordedEvent(listener: EventListener): () => void {
    return this.bus.subscribe(listener);
  }

  /** The last completed session's directory, if any (for analysis). */
  lastSessionDir(): string | null {
    return this.lastCompleted?.dir ?? null;
  }

  activeSession(): { id: string; dir: string; startedAt: number; windowId?: number; embeddedId?: string } | null {
    const store = this.store;
    return store
      ? {
          id: store.meta.id, dir: store.dir, startedAt: store.meta.startedAt,
          windowId: this.browserWindowId, ...(this.embeddedId && { embeddedId: this.embeddedId }),
        }
      : null;
  }

  recordTerminalCommand(payload: TerminalCommandPayload): boolean {
    if (!this.store || this.browserWindowId !== undefined) return false;
    this.bus.publish({
      type: EventType.TerminalCommand,
      source: "recorded-terminal",
      payload,
    });
    return true;
  }

  recordBrowserAction(event: RecordedBrowserEvent): void {
    if (!this.store || this.paused || this.browserWindowId === undefined || this.transition !== "none") return;
    if ("operation" in event) {
      const { operation, ...details } = event;
      if (operation === "hover") return;
      this.bus.publish({ type: EventType.BrowserAction, source: "browser", payload: { action: operation, ...details } });
      return;
    }
    this.bus.publish({
      type: EventType.BrowserAction,
      source: "browser",
      payload: {
        action: event.action === "press" ? "press_key" : event.action === "select" ? "select_option" : event.action,
        url: event.url,
        ...(this.embeddedId && { tab: event.tab }),
        ...("selector" in event && { selector: event.selector }),
        ...(event.action === "press" && { key: event.key }),
        ...(event.action === "mark" && { kind: event.kind }),
        ...(event.details && { details: event.details }),
      },
    });
  }

  /**
   * Forget a session if it's the one being tracked as "last completed" — called
   * after a session is deleted, so status()/analyze no longer point at a dir that
   * no longer exists. No-op for any other id.
   */
  forgetSession(id: string): void {
    if (this.lastCompleted?.id !== id) return;
    this.lastCompleted = null;
    this.lastProcessed = false;
    if (this.lastFinish?.sessionId === id) this.lastFinish = null;
    this.emit();
  }

  status(): RecorderStatus {
    return {
      state: this.state,
      sessionId: this.store?.meta.id ?? null,
      startedAt: this.store?.meta.startedAt ?? null,
      eventCount: this.store?.eventCount ?? 0,
      transition: this.transition,
      lastFinish: this.lastFinish ? { ...this.lastFinish } : null,
      lastSession: this.lastCompleted
        ? { id: this.lastCompleted.id, processed: this.lastProcessed }
        : null,
    };
  }

  onStatusChanged(cb: (status: RecorderStatus) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  start(options?: RecorderStartOptions): Promise<StartResult> {
    return this.enqueue(() =>
      this.shuttingDown
        ? Promise.resolve({ ok: false, error: "Skill Recorder is shutting down." })
        : this.startInternal(options),
    );
  }

  stop(forceTerminal = false): Promise<StopResult> {
    return this.enqueue(() => this.finish("save", forceTerminal));
  }

  setPaused(paused: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.enqueue(async () => {
      const store = this.store;
      const video = this.video;
      if (!store || this.browserWindowId === undefined || this.shuttingDown ||
          (!this.embeddedId && !video?.setPaused)) {
        return { ok: false, error: "当前没有可暂停或继续的浏览器录制。" };
      }
      if (store.paused === paused) return { ok: true };
      this.transition = paused ? "pausing" : "resuming";
      this.emit();
      try {
        await video?.setPaused?.(paused);
        store.setPaused(paused);
        return { ok: true };
      } catch (error) {
        this.logFailure("setPaused", error);
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      } finally {
        this.transition = "none";
        this.emit();
      }
    });
  }

  discard(forceTerminal = false): Promise<DiscardResult> {
    return this.enqueue(() => this.finish("discard", forceTerminal));
  }

  // 保留标记事件接口，不依赖任何音频采集。
  marker(note: string): MarkerResult {
    if (!this.store || this.paused || this.transition !== "none") {
      return { ok: false, error: "Not recording" };
    }
    this.bus.publish({ type: EventType.Marker, source: "user", payload: { note } });
    return { ok: true };
  }

  /** Resolves when every saved session still being post-processed has finished. */
  whenProcessed(): Promise<void> {
    return Promise.all([...this.processing]).then(() => undefined);
  }

  /** Reject new recordings while the app drains capture and post-processing. */
  beginShutdown(): void {
    this.shuttingDown = true;
  }

  private async startInternal(options?: RecorderStartOptions): Promise<StartResult> {
    if (this.store) return { ok: false, error: "Already recording" };
    this.transition = "starting";
    this.lastFinish = null;
    this.emit();

    let store: SessionStore;
    try {
      const meta: SessionMeta = {
        id: makeSessionId(),
        startedAt: Date.now(),
        stoppedAt: null,
        platform: process.platform,
        appVersion: app.getVersion(),
      };
      store = new SessionStore(meta);
    } catch (error) {
      this.logFailure("startInternal.createSession", error);
      this.transition = "none";
      this.emit();
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    const browserWindow = options?.browserWindow;
    this.browserWindowId = browserWindow?.id;
    this.embeddedId = browserWindow?.embeddedId;
    this.store = store;
    this.bus.attach(store);
    this.bus.publish({
      type: EventType.SessionStart,
      source: "recorder",
      payload: { platform: store.meta.platform },
    });
    if (browserWindow?.initialUrl) {
      this.bus.publish({
        type: EventType.BrowserAction,
        source: "browser",
        payload: { action: "navigate", url: browserWindow.initialUrl, initial: true },
      });
    }
    log.info("Recording started:", store.meta.id, "->", store.dir);
    this.emit();

    try {
      const config = this.embeddedId
        ? { ...BROWSER_WINDOW_CAPTURE, video: false }
        : browserWindow ? BROWSER_WINDOW_CAPTURE : this.deps.resolveConfig();
      this.activeCollectors = this.deps.buildCollectors(config);
      await this.host.startAll(this.activeCollectors, store.dir);

      // Video remains a best-effort sidecar; it never blocks the event recording.
      if (config.video && this.deps.createVideoRecorder) {
        this.video = this.deps.createVideoRecorder();
        try {
          await this.video.start(
            store.dir,
            options?.screenSourceId,
            options?.screenDisplayId,
            browserWindow?.nativeId,
          );
        } catch (error) {
          this.logFailure("startInternal.startVideo", error);
          if (browserWindow) throw error;
          this.video = null;
        }
      }
    } catch (error) {
      // Startup failed after the store was attached; roll back to idle instead of
      // wedging the machine in "starting" (which would reject every later start()).
      const message = error instanceof Error ? error.message : String(error);
      this.logFailure("startInternal.startCollectors", error);
      await this.rollbackFailedStart(store);
      return { ok: false, error: message };
    }

    this.transition = "none";
    this.emit();
    return { ok: true, sessionId: store.meta.id };
  }

  /**
   * Best-effort teardown when startInternal() throws after the store is attached.
   * Releases every producer and the event stream, then resets the machine to idle
   * so a subsequent start() can succeed.
   */
  private async rollbackFailedStart(store: SessionStore): Promise<void> {
    try {
      await this.host.stopAll();
    } catch (error) {
      this.logFailure("rollbackFailedStart.stopCollectors", error);
    }
    if (this.video) {
      try {
        await this.video.stop();
      } catch (error) {
        this.logFailure("rollbackFailedStart.stopVideo", error);
      }
      this.video = null;
    }
    this.bus.detach();
    try {
      store.finalize(Date.now());
    } catch (error) {
      this.logFailure("rollbackFailedStart.finalizeSession", error);
      store.dispose();
    }
    this.store = null;
    this.activeCollectors = [];
    this.transition = "none";
    this.emit();
  }

  private async finish(
    intent: FinishIntent,
    forceTerminal = false,
  ): Promise<FinishResult> {
    const store = this.store;
    if (!store) return { ok: false, error: "Not recording" };
    const terminal = this.deps.terminalBusy?.();
    if (terminal?.busy && !forceTerminal) {
      return {
        ok: false,
        requiresTerminalConfirmation: true,
        terminalCommand: terminal.command ?? undefined,
      };
    }

    this.transition = intent === "save" ? "stopping" : "discarding";
    this.emit();

    // Stop producers before finalizing the event stream. The terminal goes first
    // so its final command event can still be persisted to the attached event bus.
    if (this.deps.finishTerminal) {
      try {
        await this.deps.finishTerminal();
      } catch (error) {
        const terminalError = error instanceof Error ? error.message : String(error);
        this.transition = "none";
        this.emit();
        this.logFailure("finish.stopTerminal", error, { intent });
        return {
          ok: false,
          error: `Could not finalize the recorded terminal: ${terminalError}`,
        };
      }
    }
    // Browser capture ends when stopping begins. Finishing WebM and flushing
    // pending writes must not add to the recorded time.
    const browserStoppedAt = this.browserWindowId !== undefined ? Date.now() : null;
    if (browserStoppedAt !== null) store.setPaused(true);
    try {
      await this.host.stopAll();
    } catch (error) {
      this.logFailure("finish.stopCollectors", error, { intent });
    }
    if (this.video) {
      try {
        await this.video.stop();
      } catch (error) {
        this.logFailure("finish.stopVideo", error, { intent });
      }
      this.video = null;
    }

    this.bus.publish({ type: EventType.SessionStop, source: "recorder", payload: {} });
    this.bus.detach();
    // A finalize failure (disk full, session dir removed) must not wedge the state
    // machine in "stopping": capture it, release the stream, and fall through to a
    // clean idle state below so the recorder can start again.
    let finalizeError: string | null = null;
    try {
      store.finalize(browserStoppedAt ?? Date.now());
      await store.whenClosed();
    } catch (error) {
      finalizeError = error instanceof Error ? error.message : String(error);
      this.logFailure("finish.finalizeSession", error, { intent });
      store.dispose();
    }

    if (intent === "discard") {
      try {
        if (!this.deps.deleteSession) {
          throw new Error("Session deletion is not configured.");
        }
        await this.deps.deleteSession(store.meta.id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.store = null;
        this.lastCompleted = { id: store.meta.id, dir: store.dir };
        this.lastProcessed = false;
        this.lastFinish = { sessionId: store.meta.id, outcome: "saved" };
        this.transition = "none";
        this.emit();
        this.schedulePostProcess(store.dir);
        this.logFailure("finish.deleteSession", error, { sessionId: store.meta.id, intent });
        return {
          ok: false,
          sessionId: store.meta.id,
          error: `Recording stopped, but its files could not be discarded: ${message}`,
        };
      }

      this.store = null;
      this.transition = "none";
      this.lastFinish = { sessionId: store.meta.id, outcome: "discarded" };
      log.info("Recording discarded:", store.meta.id);
      this.emit();
      return { ok: true, sessionId: store.meta.id };
    }

    this.store = null;
    this.lastCompleted = { id: store.meta.id, dir: store.dir };
    this.lastProcessed = false;
    this.lastFinish = { sessionId: store.meta.id, outcome: "saved" };
    this.transition = "none";
    log.info("Recording stopped:", store.meta.id, `(${store.eventCount} events)`);
    this.emit();
    // Frames + correlation run in the background so the UI returns promptly.
    this.schedulePostProcess(store.dir);
    if (finalizeError) {
      return {
        ok: false,
        sessionId: store.meta.id,
        error: `Recording stopped, but finalizing its files failed: ${finalizeError}`,
      };
    }
    return { ok: true, sessionId: store.meta.id, sessionDir: store.dir };
  }

  private schedulePostProcess(dir: string): void {
    const processing = this.runPostProcess(dir, Promise.resolve());
    this.processing.add(processing);
    void processing.finally(() => this.processing.delete(processing));
  }

  private async runPostProcess(dir: string, closed: Promise<void>): Promise<void> {
    if (!this.deps.postProcess) {
      if (this.lastCompleted?.dir === dir) this.lastProcessed = true;
      this.emit();
      return;
    }
    try {
      await closed;
      await this.deps.postProcess(dir);
    } catch (error) {
      this.logFailure("runPostProcess", error, { sessionDir: dir });
    } finally {
      if (this.lastCompleted?.dir === dir) this.lastProcessed = true;
      this.emit();
    }
  }

  private emit(): void {
    const status = this.status();
    for (const listener of this.listeners) listener(status);
  }

  /** 将错误类型、堆栈和当前阶段交给文件 logger，便于定位资源清理失败。 */
  private logFailure(step: string, error: unknown, context: Record<string, unknown> = {}): void {
    log.warn("录制流程异常", {
      function: `RecorderController.${step}`,
      sessionId: this.store?.meta.id ?? null,
      transition: this.transition,
      ...context,
      errorType: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const operation = this.operations.then(work, work);
    this.operations = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }
}
