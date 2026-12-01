import { useCallback, useEffect, useRef, useState } from "react";

import { localizeMessage } from "./localization";
import type {
  RecorderStatus,
} from "../common/ipc";
import type { TerminalStatus } from "../common/terminal";
import { formatMs } from "./format";

export function RecordingControls() {
  const [status, setStatus] = useState<RecorderStatus | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [finishPending, setFinishPending] = useState<"done" | "discard" | null>(null);
  const [terminalStatus, setTerminalStatus] = useState<TerminalStatus | null>(null);
  const [terminalPending, setTerminalPending] = useState(false);
  const [terminalConfirm, setTerminalConfirm] = useState<"done" | "discard" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const keepRecordingRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void window.skillRecorder.status().then(setStatus);
    void window.skillRecorder.terminalStatus().then(setTerminalStatus);
    const offStatus = window.skillRecorder.onStatusChanged(setStatus);
    const offTerminal =
      window.skillRecorder.onTerminalStatusChanged(setTerminalStatus);
    const offTerminalFinish =
      window.skillRecorder.onTerminalFinishConfirmationRequested(() => {
        setConfirmDiscard(false);
        setTerminalConfirm("done");
      });
    return () => {
      offStatus();
      offTerminal();
      offTerminalFinish();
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
    setTerminalConfirm(null);
    setTerminalPending(false);
  }, [confirmDiscard, recording]);

  useEffect(() => {
    void window.skillRecorder.setRecordingControlsExpanded(
      confirmDiscard || terminalConfirm !== null,
    );
  }, [confirmDiscard, terminalConfirm]);

  useEffect(() => {
    if (!confirmDiscard) return;
    keepRecordingRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConfirmDiscard(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmDiscard]);

  const done = useCallback(async (forceTerminal = false) => {
    setFinishPending("done");
    setActionError(null);
    const result = await window.skillRecorder.stop(forceTerminal);
    if (result.requiresTerminalConfirmation) {
      setTerminalConfirm("done");
      setFinishPending(null);
      return;
    }
    if (!result.ok) {
      setActionError(result.error ?? "无法停止录制。");
      setFinishPending(null);
    }
  }, []);

  const discard = useCallback(async (forceTerminal = false) => {
    setFinishPending("discard");
    setActionError(null);
    const result = await window.skillRecorder.discard(forceTerminal);
    if (result.requiresTerminalConfirmation) {
      setConfirmDiscard(false);
      setTerminalConfirm("discard");
      setFinishPending(null);
      return;
    }
    if (!result.ok) {
      const error = result.error ?? "无法丢弃录制。";
      setActionError(error);
      setFinishPending(null);
      window.alert(localizeMessage(error));
    }
  }, []);

  const openTerminal = useCallback(async () => {
    setTerminalPending(true);
    setActionError(null);
    setConfirmDiscard(false);
    const result = await window.skillRecorder.openTerminal();
    if (!result.ok) setActionError(result.error);
    setTerminalPending(false);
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
        confirmDiscard || terminalConfirm ? "expanded" : ""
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
              屏幕视频、操作记录、录制终端输出将被永久删除。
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

      {terminalConfirm && (
        <section
          className="recording-terminal-confirm"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="recording-terminal-title"
          aria-describedby="recording-terminal-description"
        >
          <div>
            <h2 id="recording-terminal-title">仍有终端命令正在运行</h2>
            <p id="recording-terminal-description">
              结束录制将停止该命令，并将其输出保存为已中断状态。
            </p>
          </div>
          <div className="recording-discard-actions">
            <button
              className="recording-keep"
              onClick={() => setTerminalConfirm(null)}
            >
              继续录制
            </button>
            <button
              className={
                terminalConfirm === "discard"
                  ? "recording-confirm-discard"
                  : "recording-close-terminal"
              }
              onClick={() => {
                const intent = terminalConfirm;
                setTerminalConfirm(null);
                if (intent === "discard") void discard(true);
                else void done(true);
              }}
            >
              {terminalConfirm === "discard"
                ? "关闭终端并丢弃"
                : "关闭终端并保存"}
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
            className={`recording-terminal ${
              terminalStatus?.state !== "closed" ? "active" : ""
            } ${terminalStatus?.state === "error" ? "error" : ""}`}
            disabled={lifecycleBusy || terminalPending}
            aria-label={
              terminalStatus?.state === "closed"
                ? "打开录制终端"
                : `切换到录制终端。${terminalStatus?.state ?? ""}`
            }
            title="打开仅随本次录制采集内容的终端"
            onClick={() => void openTerminal()}
          >
            <TerminalIcon />
            <span>{terminalPending ? "打开中" : "终端"}</span>
            {terminalStatus?.state !== "closed" && (
              <span
                className={`recording-terminal-dot ${
                  terminalStatus?.state ?? "closed"
                }`}
                aria-hidden
              />
            )}
          </button>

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
          <button className="recording-done" disabled={lifecycleBusy} onClick={() => void done(false)}>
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

function TerminalIcon() {
  return (
    <svg width="17" height="16" viewBox="0 0 18 16" fill="none" aria-hidden>
      <rect x="1.5" y="2" width="15" height="12" rx="2" stroke="currentColor" strokeWidth="1.4" />
      <path d="m4.5 6 2 2-2 2M9 10h4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
