import { useCallback, useEffect, useRef, useState } from "react";

import { localizeMessage } from "./localization";
import type {
  RecorderStatus,
} from "../common/ipc";
import { formatMs } from "./format";

export function RecordingControls() {
  const [status, setStatus] = useState<RecorderStatus | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [finishPending, setFinishPending] = useState<"done" | "discard" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const keepRecordingRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void window.skillRecorder.status().then(setStatus);
    const offStatus = window.skillRecorder.onStatusChanged(setStatus);
    return () => {
      offStatus();
    };
  }, []);

  const recording = status?.state === "recording";
  const startedAt = status?.startedAt ?? null;
  useEffect(() => {
    if (!recording || startedAt == null) {
      setElapsed(0);
      return;
    }
    const update = () => setElapsed(Math.max(0, Date.now() - startedAt));
    update();
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [recording, startedAt]);

  useEffect(() => {
    if (recording) return;
    if (confirmDiscard) setConfirmDiscard(false);
    setFinishPending(null);
  }, [confirmDiscard, recording]);

  useEffect(() => {
    void window.skillRecorder.setRecordingControlsExpanded(
      confirmDiscard,
    );
  }, [confirmDiscard]);

  useEffect(() => {
    if (!confirmDiscard) return;
    keepRecordingRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConfirmDiscard(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmDiscard]);

  const done = useCallback(async () => {
    setFinishPending("done");
    setActionError(null);
    const result = await window.skillRecorder.stop();
    if (!result.ok) {
      setActionError(result.error ?? "无法停止录制。");
      setFinishPending(null);
    }
  }, []);

  const discard = useCallback(async () => {
    setFinishPending("discard");
    setActionError(null);
    const result = await window.skillRecorder.discard();
    if (!result.ok) {
      const error = result.error ?? "无法丢弃录制。";
      setActionError(error);
      setFinishPending(null);
      window.alert(localizeMessage(error));
    }
  }, []);

  const transitionBusy = status?.transition !== "none";
  const lifecycleBusy = finishPending !== null || transitionBusy || !recording;
  const error = actionError;
  const captureLabel =
    status?.transition === "starting"
      ? "启动中"
      : status?.transition === "stopping"
        ? "保存中"
        : status?.transition === "discarding"
          ? "丢弃中"
          : "录制中";

  return (
    <div
      className={`recording-controls ${
        confirmDiscard ? "expanded" : ""
      }`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && confirmDiscard) setConfirmDiscard(false);
      }}
    >
      {confirmDiscard && (
        <section
          className="recording-discard-confirm"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="recording-discard-title"
          aria-describedby="recording-discard-description"
        >
          <div>
            <h2 id="recording-discard-title">丢弃本次录制？</h2>
            <p id="recording-discard-description">
              屏幕视频和操作记录将被永久删除。
            </p>
          </div>
          <div className="recording-discard-actions">
            <button
              ref={keepRecordingRef}
              className="recording-keep"
              disabled={finishPending === "discard"}
              onClick={() => setConfirmDiscard(false)}
            >
              继续录制
            </button>
            <button
              className="recording-confirm-discard"
              disabled={finishPending === "discard"}
              onClick={() => void discard()}
            >
              {finishPending === "discard" ? "正在丢弃…" : "丢弃录制"}
            </button>
          </div>
        </section>
      )}

      <div className="recording-bar-wrap">
        <div className="recording-bar">
          <div className="recording-live" role="status" aria-label={`${captureLabel} ${formatMs(elapsed)}`}>
            <span className="recording-live-dot" aria-hidden />
            <span className="recording-live-copy">
              <strong>{captureLabel}</strong>
              <span>{formatMs(elapsed)}</span>
            </span>
          </div>

          <span className="recording-divider" aria-hidden />

          <button
            className="recording-discard"
            disabled={lifecycleBusy}
            onClick={() => {
              setActionError(null);
              setConfirmDiscard(true);
            }}
          >
            丢弃
          </button>
          <button className="recording-done" disabled={lifecycleBusy} onClick={() => void done()}>
            {finishPending === "done" || status?.transition === "stopping" ? "正在保存…" : "完成"}
          </button>
        </div>
        <span className="recording-drag-handle" aria-hidden />
      </div>

      <span className="recording-controls-live" aria-live="polite">
        {localizeMessage(error ?? "")}
      </span>
    </div>
  );
}
