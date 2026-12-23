import path from "node:path";
import { z } from "zod";
import {
  recorderPanelActionSchema,
  recorderPanelEventSchema,
  recordingWindowSchema,
  type RecorderPanelEvent,
  type RecordingWindow,
} from "../../shared/src/schemas/recorded-replay";
import type { EventPayloads } from "../common/events";
import type { StartResult } from "../common/ipc";
import { readEvents } from "./frames/correlate";
import type { RecorderController } from "./recorder/controller";

const requestSchema = z.object({
  type: z.literal("skill-recorder:panel-request"),
  id: z.string().uuid(),
  command: z.unknown(),
});

const commandSchema = z.object({
  action: recorderPanelActionSchema,
  panelId: z.string().uuid(),
  window: recordingWindowSchema.optional(),
  privacyAcknowledged: z.boolean().optional(),
}).strict();

export function registerBrowserRecorderPanel({
  recorder,
  startRecording,
  activatePanel,
  prepareCapture,
  releaseCapture,
}: {
  recorder: RecorderController;
  startRecording: (window: RecordingWindow) => Promise<StartResult>;
  activatePanel: () => void;
  prepareCapture: () => void;
  releaseCapture: () => void;
}): void {
  if (!process.send) return;
  let owner: string | null = null;
  let recording: { panelId: string; eventCount: number; sessionId?: string } | null = null;
  const events: RecorderPanelEvent[] = [];
  let pending = Promise.resolve();

  recorder.onRecordedEvent(({ seq, t, type, payload }) => {
    if (!owner || recording?.panelId !== owner) return;
    if (recording.sessionId && recorder.activeSession()?.id !== recording.sessionId) return;
    const operation = type === "browser.action" ? payload as EventPayloads["browser.action"] : undefined;
    recording.eventCount++;
    events.push({ seq, t, type, operation });
    if (events.length > 100) {
      const startEventCount = events[0]?.type === "session.start" ? 1 : 0;
      const initialEventCount = events[startEventCount]?.operation?.initial ? 1 : 0;
      events.splice(startEventCount + initialEventCount, 1);
    }
  });

  function snapshot(panelId: string) {
    const status = recorder.status();
    const sessionId = recording?.panelId === panelId ? recording.sessionId : undefined;
    const current = Boolean(sessionId && status.sessionId === sessionId);
    const saved = Boolean(sessionId && status.lastSession?.id === sessionId);
    const clock = current ? recorder.recordingClock() : null;
    return {
      ok: true,
      status: {
        recording: current,
        paused: clock?.paused ?? false,
        saving: current && status.transition === "stopping",
        startedAt: clock?.startedAt ?? null,
        elapsedMs: clock?.elapsedMs ?? (sessionId ? events.at(-1)?.t ?? 0 : 0),
        eventCount: current ? status.eventCount : sessionId ? recording?.eventCount ?? 0 : 0,
        processing: saved && !status.lastSession?.processed,
        canReview: saved && Boolean(status.lastSession?.processed),
        privacyWarningRequired: !current,
        events: sessionId ? events.slice() : [],
      },
    };
  }

  async function handle(command: z.infer<typeof commandSchema>) {
    const { action, panelId } = command;
    if (action === "connect") {
      if (owner !== panelId && recorder.state === "recording") {
        return { ok: false, error: "已有录制正在进行，请先结束当前录制。" };
      }
      owner = panelId;
      activatePanel();
      if (recorder.state === "idle") prepareCapture();
      return snapshot(panelId);
    }
    if (owner !== panelId) {
      return action === "close"
        ? { ok: true }
        : { ok: false, error: "此标签页已断开录制器连接，请重新连接。" };
    }

    switch (action) {
      case "start": {
        if (!command.window) return { ok: false, error: "未找到要录制的浏览器窗口。" };
        if (recorder.state === "recording") return snapshot(panelId);
        if (!command.privacyAcknowledged) {
          return snapshot(panelId);
        }
        activatePanel();
        events.length = 0;
        recording = { panelId, eventCount: 0 };
        const result = await startRecording(command.window);
        if (!result.ok || !result.sessionId) {
          recording = null;
          return { ok: false, error: result.error || "无法开始录制。" };
        }
        recording.sessionId = result.sessionId;
        break;
      }
      case "pause":
      case "resume": {
        if (!recording?.sessionId || recorder.activeSession()?.id !== recording.sessionId) {
          return { ok: false, error: "当前没有可暂停或继续的录制。" };
        }
        const result = await recorder.setPaused(action === "pause");
        if (!result.ok) return result;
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
          releaseCapture();
          return { ok: true };
        }
        if (recorder.state === "idle") prepareCapture();
        break;
      }
      case "review":
        // Older sidebars use this command to check the saved recording.
        if (!snapshot(panelId).status.canReview) {
          return { ok: false, error: "录制结果尚未就绪。" };
        }
        break;
      case "result": {
        const panel = snapshot(panelId);
        const sessionId = recording?.sessionId;
        const directory = recorder.lastSessionDir();
        if (!panel.status.canReview || !sessionId || !directory) {
          return { ok: false, error: "录制结果尚未就绪。" };
        }
        const saved = readEvents(path.join(directory, "events.jsonl"));
        const started = saved.find(({ type }) => type === "session.start");
        if (!started) return { ok: false, error: "未找到已保存的录制记录。" };
        const actions = saved.flatMap(({ seq, t, type, payload }) => {
          if (type !== "browser.action") return [];
          const parsed = recorderPanelEventSchema.safeParse({
            seq,
            t,
            type,
            operation: payload,
          });
          return parsed.success ? [parsed.data] : [];
        });
        return {
          ...panel,
          status: {
            ...panel.status,
            result: { sessionId, recordedAt: started.epoch, events: actions },
          },
        };
      }
      case "status":
        break;
    }
    return snapshot(panelId);
  }

  process.on("message", (message: unknown) => {
    if (!message || typeof message !== "object" || !("type" in message) || message.type !== "skill-recorder:panel-request") return;
    const parsed = requestSchema.safeParse(message);
    if (!parsed.success) return;
    const { id } = parsed.data;
    const sendResult = (result: unknown) => {
      if (process.connected) {
        process.send?.({ type: "skill-recorder:panel-response", id, result }, () => undefined);
      }
    };
    const parsedCommand = commandSchema.safeParse(parsed.data.command);
    if (!parsedCommand.success) {
      sendResult({ ok: false, error: "录制器无法处理该指令，请确认侧栏和录制器版本一致。" });
      return;
    }
    const command = parsedCommand.data;
    const respond = async () => {
      try {
        sendResult(await handle(command));
      } catch {
        sendResult({ ok: false, error: "录制操作失败，请重试。" });
      }
    };
    if (command.action === "status") void respond();
    else pending = pending.then(respond);
  });
}
