/** 纯文档录制不落盘浏览器动作；首次标记后保存本会话可回放的步骤。 */
import { randomUUID } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type ReplayEvent, recordedBrowserEventSchema } from "../../../shared/src/schemas/recorded-replay";
import { createLogger } from "../logger";
import type { RecorderController } from "./controller";

const log = createLogger("ReplayRecorder");

export function registerReplayRecording(recorder: RecorderController): void {
  let session: string | null = null;
  let recordingId: string | null = null;
  let publishedSession = false;
  let actions: ReplayEvent[] = [];
  let marked = false;
  recorder.onStatusChanged((status) => {
    const active = status.state === "recording" ? status.sessionId : null;
    // 停止失败后可以继续原会话，已有标记和等待落盘的动作仍属于同一次录制。
    if (recordingId !== active) {
      recordingId = active;
      actions = [];
      marked = false;
      publishedSession = false;
    }
    const capturing = active && status.transition === "none" && !recorder.paused;
    // 继续录制时换一个令牌，让暂停前排队的浏览器事件失效。
    const next = capturing ? session ?? (publishedSession ? randomUUID() : active) : null;
    if (session === next) return;
    session = next;
    if (session) publishedSession = true;
    const { windowId, embeddedId } = (session && recorder.activeSession()) || {};
    if (process.connected) process.send?.({ type: "skill-recorder:replay-session", session, windowId, embeddedId }, (error) => {
      if (error) log.warn("同步浏览器录制状态失败", {
        function: "registerReplayRecording", session, type: error.name, message: error.message, stack: error.stack,
      });
    });
  });

  process.on("message", (input: unknown) => {
    if (!input || typeof input !== "object" || !("type" in input) ||
        input.type !== "skill-recorder:replay-action" || !("event" in input) ||
        !("session" in input) || input.session !== session || !session) return;
    const active = recorder.activeSession();
    if (!active || active.id !== recordingId) return;
    const parsed = recordedBrowserEventSchema.safeParse(input.event);
    if (!parsed.success) return;
    const event = parsed.data;
    recorder.recordBrowserAction(event);
    if ("operation" in event || actions.length >= 1000) return;
    const { details: _details, ...replayEvent } = event;
    const previous = actions.at(-1);
    if (event.action === "fill" && previous?.action === "fill" &&
        previous.selector === event.selector && previous.tab === event.tab && previous.frame === event.frame) return;
    const file = path.join(active.dir, "replay-events.jsonl");
    actions.push(replayEvent);
    try {
      if (marked) appendFileSync(file, JSON.stringify(replayEvent) + "\n");
      else if (event.action === "mark") {
        writeFileSync(file, actions.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
        marked = true;
        log.info("已标记浏览器回放位置", { function: "registerReplayRecording", session, kind: event.kind });
      }
      if (event.action === "mark" && "id" in input && typeof input.id === "string" && process.connected) {
        process.send?.({ type: "skill-recorder:replay-accepted", id: input.id, accepted: true });
      }
    } catch (error) {
      log.error("保存浏览器录制步骤失败", {
        function: "registerReplayRecording", session, action: event.action,
        type: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    }
  });
}
