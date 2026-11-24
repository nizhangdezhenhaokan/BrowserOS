import { z } from "zod";
import type { StartResult } from "../common/ipc";
import type { RecorderController } from "./recorder/controller";
import type { RecordingPrivacySession } from "./recording-privacy";
import type { ScreenSourceService } from "./video/sources";

const requestSchema = z.object({
  type: z.literal("skill-recorder:panel-request"),
  id: z.string().uuid(),
  command: z.object({
    action: z.enum(["connect", "status", "select-screen", "start", "stop", "review", "close"]),
    panelId: z.string().uuid(),
    sourceId: z.string().min(1).max(128).optional(),
    privacyAcknowledged: z.boolean().optional(),
  }).strict(),
});

export function registerBrowserRecorderPanel({
  recorder,
  screens,
  privacy,
  startRecording,
  activatePanel,
  openLibrary,
}: {
  recorder: RecorderController;
  screens: ScreenSourceService;
  privacy: RecordingPrivacySession;
  startRecording: () => Promise<StartResult>;
  activatePanel: () => void;
  openLibrary: () => void;
}): void {
  if (!process.send) return;
  let owner: string | null = null;
  let recording: { panelId: string; eventCount: number; sessionId?: string } | null = null;
  const events: { seq: number; t: number; type: string }[] = [];
  let pending = Promise.resolve();

  recorder.onRecordedEvent(({ seq, t, type }) => {
    if (!owner || recording?.panelId !== owner) return;
    if (recording.sessionId && recorder.activeSession()?.id !== recording.sessionId) return;
    // The panel needs event labels and timestamps, not captured values or URLs.
    recording.eventCount++;
    events.push({ seq, t, type });
    if (events.length > 100) events.shift();
  });

  function snapshot(panelId: string) {
    const status = recorder.status();
    const selection = screens.settings();
    const sessionId = recording?.panelId === panelId ? recording.sessionId : undefined;
    const current = Boolean(sessionId && status.sessionId === sessionId);
    const saved = Boolean(sessionId && status.lastSession?.id === sessionId);
    return {
      ok: true,
      status: {
        recording: current,
        startedAt: current ? status.startedAt : null,
        eventCount: current ? status.eventCount : sessionId ? recording?.eventCount ?? 0 : 0,
        processing: saved && !status.lastSession?.processed,
        canReview: saved && Boolean(status.lastSession?.processed),
        privacyWarningRequired: privacy.startDecision() === "show-warning",
        events: sessionId ? events.slice() : [],
        screens: selection.screens.map(({ id, label }) => ({ id, label })),
        selectedScreen: selection.selectedSourceId,
      },
    };
  }

  async function handle(command: z.infer<typeof requestSchema>["command"]) {
    const { action, panelId } = command;
    if (action === "connect") {
      if (owner !== panelId && recorder.state === "recording") {
        return { ok: false, error: "已有录制正在进行，请先结束当前录制。" };
      }
      owner = panelId;
      activatePanel();
      return snapshot(panelId);
    }
    if (owner !== panelId) {
      return action === "close"
        ? { ok: true }
        : { ok: false, error: "此标签页已断开录制器连接，请重新连接。" };
    }

    switch (action) {
      case "select-screen": {
        if (!command.sourceId || recorder.state === "recording") {
          return { ok: false, error: "当前无法更改录制屏幕。" };
        }
        const result = await screens.selectSource(command.sourceId);
        if (!result.ok) return { ok: false, error: result.error };
        break;
      }
      case "start": {
        if (recorder.state === "recording") return snapshot(panelId);
        if (privacy.startDecision() === "show-warning" && !command.privacyAcknowledged) {
          return snapshot(panelId);
        }
        if (command.privacyAcknowledged) privacy.markReviewed();
        if (!screens.settings().selectedSourceId) {
          return { ok: false, error: "当前没有可录制的屏幕。" };
        }
        activatePanel();
        events.length = 0;
        recording = { panelId, eventCount: 0 };
        const result = await startRecording();
        if (!result.ok || !result.sessionId) {
          recording = null;
          return { ok: false, error: result.error || "无法开始录制。" };
        }
        recording.sessionId = result.sessionId;
        break;
      }
      case "stop":
      case "close": {
        if (recording?.panelId === panelId && recorder.activeSession()?.id === recording.sessionId && recorder.state === "recording") {
          const result = await recorder.stop();
          if (!result.ok) return { ok: false, error: result.error || "无法结束录制。" };
        }
        if (action === "close") {
          owner = null;
          return { ok: true };
        }
        break;
      }
      case "review":
        if (!snapshot(panelId).status.canReview) {
          return { ok: false, error: "录制结果尚未就绪。" };
        }
        openLibrary();
        break;
      case "status":
        break;
    }
    return snapshot(panelId);
  }

  process.on("message", (message: unknown) => {
    if (!message || typeof message !== "object" || !("type" in message) || message.type !== "skill-recorder:panel-request") return;
    const parsed = requestSchema.safeParse(message);
    if (!parsed.success) return;
    const { id, command } = parsed.data;
    pending = pending.then(async () => {
      let result;
      try {
        result = await handle(command);
      } catch {
        result = { ok: false, error: "录制操作失败，请重试。" };
      }
      if (process.connected) {
        process.send?.({ type: "skill-recorder:panel-response", id, result }, () => undefined);
      }
    });
  });
}
