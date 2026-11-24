import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { localizeMessage } from "./localization";
import type { Analysis, AnalysisStep } from "../common/analysis";
import type {
  AnalyzeProgress,
  AiModelInfo,
  SensitiveReport,
  SessionSummary,
  SkillBuildProgress,
  SkillPlacement,
  SkillPreview,
} from "../common/ipc";
import type {
  BuiltSkill,
  SkillPlan,
} from "../common/skill";
import {
  DEFAULT_TARGET,
} from "../common/skill";
import {
  AnalysisStepTiles,
  EditableText,
  SkillStepTiles,
} from "./plan-edit";
import { formatBytes, formatDur, formatWhen, shortLabel } from "./format";
import { skillPlacementModel, skillTargetFor } from "./skill-placement";
import { SkillReviewModal } from "./SkillReviewModal";
import { initialSkillReviewState, SkillOperationGuard, skillReviewBusy, skillReviewReducer } from "./skill-review-state";
import { SensitiveReview } from "./SensitiveReview";
import { AnalysisRecovery, type AnalysisRun } from "./analysis-recovery";

export function Library() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    const list = await window.skillRecorder.listSessions();
    setSessions(list);
    setLoaded(true);
    setSelectedId((prev) => prev ?? list[0]?.id ?? null);
  }, []);

  useEffect(() => {
    void loadSessions();
    return window.skillRecorder.onStatusChanged((s) => {
      if (s.state !== "recording") void loadSessions();
    });
  }, [loadSessions]);


  const deleteSession = useCallback(async (id: string) => {
    setNotice(null);
    const res = await window.skillRecorder.deleteSession(id);
    if (!res.ok) {
      setNotice(res.error ?? "无法删除此录制记录。");
      return;
    }
    setSessions((prev) => {
      const idx = prev.findIndex((s) => s.id === id);
      const next = prev.filter((s) => s.id !== id);
      setSelectedId((cur) => {
        if (cur !== id) return cur;
        if (next.length === 0) return null;
        return (next[idx] ?? next[next.length - 1]).id;
      });
      return next;
    });
  }, []);

  const selected = sessions.find((s) => s.id === selectedId) ?? null;

  return (
    <div className="lib">
      <aside className="lib-list">
        <div className="lib-list-head">
          <span className="eyebrow">录制记录</span>
          <span className="pill">{sessions.length}</span>
        </div>
        {notice && (
          <button className="sess-notice" onClick={() => setNotice(null)} title="关闭提示">
            {localizeMessage(notice)}
          </button>
        )}
        <div className="lib-list-scroll">
          <SessionsList
            sessions={sessions}
            loaded={loaded}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onDelete={deleteSession}
          />
        </div>
      </aside>
      <main className="lib-detail">
        {selected ? (
          <AnalysisWorkspace
            key={selected.id}
            summary={selected}
            onChanged={loadSessions}
          />
        ) : (
          <div className="detail-empty">
            <span className="eyebrow">尚未选择录制记录</span>
            <p>请在左侧选择一条录制记录，查看分析得到的任务意图和操作步骤。</p>
          </div>
        )}
      </main>
    </div>
  );
}

/* --- Sessions list -------------------------------------------------------- */

function SessionsList({
  sessions,
  loaded,
  selectedId,
  onSelect,
  onDelete,
}: {
  sessions: SessionSummary[];
  loaded: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void | Promise<void>;
}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);

  if (sessions.length === 0) {
    return <p className="sessions-empty">{loaded ? "暂无录制记录。" : "正在加载…"}</p>;
  }
  return (
    <ul className="sess-list">
      {sessions.map((s) =>
        confirmId === s.id ? (
          <li key={s.id}>
            <div className="sess-confirm" role="alertdialog" aria-label="确认删除">
              <div className="sess-confirm-text">
                <span className="sess-confirm-title">删除此录制记录？</span>
                <span className="sess-confirm-sub">
                  删除后无法恢复。
                  {s.sizeBytes != null && ` 可释放本机 ${formatBytes(s.sizeBytes)} 存储空间。`}
                </span>
              </div>
              <div className="sess-confirm-actions">
                <button className="linky" onClick={() => setConfirmId(null)}>
                  取消
                </button>
                <button
                  className="danger"
                  onClick={() => {
                    setConfirmId(null);
                    void onDelete(s.id);
                  }}
                >
                  删除
                </button>
              </div>
            </div>
          </li>
        ) : (
          <li key={s.id}>
            <div className="sess-row">
              <button
                className={`sess ${s.id === selectedId ? "on" : ""}`}
                onClick={() => onSelect(s.id)}
              >
                <div className="sess-top">
                  <span className="sess-when">{formatWhen(s.startedAt)}</span>
                  <span className="sess-tags">
                    {s.hasSkill && <span className="tag ok">技能</span>}
                    {!s.hasSkill && s.analysis && (
                      <span className="tag an">已分析</span>
                    )}
                    {!s.hasSkill && !s.analysis && !s.processed && (
                      <span className="tag warn">处理中</span>
                    )}
                    {!s.hasSkill && !s.analysis && s.processed && (
                      <span className="tag recorded">已录制</span>
                    )}
                  </span>
                </div>
                <div className="sess-intent">
                  {s.analysis
                    ? s.analysis.title?.trim() || shortLabel(s.analysis.intent)
                    : "尚未分析"}
                </div>
                <div className="sess-sub">
                  {s.durationMs != null && <span>{formatDur(s.durationMs)}</span>}
                  {s.sizeBytes != null && (
                    <span
                      className="sess-size"
                      title={`此录制记录占用 ${s.sizeBytes.toLocaleString()} 字节`}
                    >
                      {formatBytes(s.sizeBytes)}
                    </span>
                  )}
                  {s.analysis && <span>{s.analysis.stepCount} 个步骤</span>}
                  {s.hasVideo && <span>视频</span>}
                </div>
              </button>
              <button
                className="sess-del"
                aria-label={`删除 ${formatWhen(s.startedAt)} 的录制记录`}
                title="删除录制记录"
                onClick={() => setConfirmId(s.id)}
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <path
                    d="M3 4.5h10M6.4 4.5V3.3c0-.44.36-.8.8-.8h1.6c.44 0 .8.36.8.8v1.2M4.7 4.5l.5 8.2c.02.42.37.75.8.75h4c.42 0 .77-.33.8-.75l.5-8.2"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>
          </li>
        ),
      )}
    </ul>
  );
}

/* --- Analysis workspace --------------------------------------------------- */

const DownloadGlyph = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
    <path
      d="M8 2.6v6.2m0 0 2.3-2.3M8 8.8 5.7 6.5"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M3.2 10.4v1.2c0 .6.5 1.1 1.1 1.1h7.4c.6 0 1.1-.5 1.1-1.1v-1.2"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const SavedGlyph = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
    <path
      d="M3.4 8.4 6.3 11.3 12.6 4.8"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * Subtle, per-recording "download a debug bundle" affordance shown in the session
 * header. A quiet download icon packages the whole session (private capture data)
 * into a `.zip` the user can hand to us; a privacy-warning modal gates the actual
 * download. It says nothing about where to send the file — that's shared separately.
 */
function DebugDownload({ sessionId }: { sessionId: string }) {
  const [phase, setPhase] = useState<"idle" | "confirm" | "saving" | "saved" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);

  const download = useCallback(async () => {
    setPhase("saving");
    setErrorMsg("");
    const res = await window.skillRecorder.exportDebugBundle(sessionId);
    if (res.ok) setPhase("saved");
    else if (res.canceled) setPhase("idle");
    else {
      setErrorMsg(res.error ?? "无法生成调试包。");
      setPhase("error");
    }
  }, [sessionId]);

  // Let the "Saved" acknowledgement fade back to the quiet icon on its own.
  useEffect(() => {
    if (phase !== "saved") return;
    const t = setTimeout(() => setPhase("idle"), 3200);
    return () => clearTimeout(t);
  }, [phase]);

  // While the warning is up, focus it and close on Escape — matching the app's sheets.
  useEffect(() => {
    if (phase !== "confirm") return;
    dialogRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPhase("idle");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase]);

  const label =
    phase === "saving"
      ? "正在准备调试包…"
      : phase === "saved"
        ? "调试包已保存"
        : "下载调试所需的详细资料";

  return (
    <div className="debug-dl">
      {phase === "error" && (
        <span className="debug-dl-note" title={localizeMessage(errorMsg)}>
          保存失败
        </span>
      )}
      <button
        className={`debug-dl-icon${phase === "saved" ? " is-saved" : ""}`}
        onClick={() => setPhase("confirm")}
        disabled={phase === "saving"}
        aria-label={label}
        title={label}
      >
        {phase === "saving" ? (
          <span className="spinner" aria-hidden />
        ) : phase === "saved" ? (
          <SavedGlyph />
        ) : (
          <DownloadGlyph />
        )}
      </button>

      {phase === "confirm" && (
        <div className="sheet-backdrop" onClick={() => setPhase("idle")}>
          <div
            ref={dialogRef}
            className="sheet debug-sheet"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="debug-dl-title"
            aria-describedby="debug-dl-desc"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="sheet-head">
              <span className="sheet-icon" aria-hidden>
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                  <rect
                    x="4.4"
                    y="8.7"
                    width="11.2"
                    height="7.9"
                    rx="1.9"
                    stroke="currentColor"
                    strokeWidth="1.4"
                  />
                  <path
                    d="M6.9 8.7V6.7a3.1 3.1 0 0 1 6.2 0v2"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                  <circle cx="10" cy="12.4" r="1.1" fill="currentColor" />
                </svg>
              </span>
              <h2 id="debug-dl-title">包含隐私信息</h2>
            </header>

            <p className="sheet-lead" id="debug-dl-desc">
              此调试包包含本次录制的完整会话文件，包括屏幕视频、截图、访问的网址、剪贴板内容，以及历史版本留下的其他采集文件。请仅与您信任的人分享。
            </p>

            <div className="sheet-actions">
              <button className="linky" onClick={() => setPhase("idle")}>
                取消
              </button>
              <button className="record-cta" onClick={() => void download()}>
                下载 .zip 压缩包
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** 显示模型来源及错误，引导用户在浏览器中修改配置后重试。 */
function AnalysisError({ error, onRetry }: { error: string; onRetry?: () => void | Promise<void> }) {
  const [config, setConfig] = useState<AiModelInfo | null>(null);
  useEffect(() => {
    let current = true;
    void window.skillRecorder.doctor().then((report) => {
      if (current) setConfig(report.aiModel);
    }).catch(() => { if (current) setConfig(null); });
    return () => { current = false; };
  }, [error]);
  return <div className="analysis-error">
    <p>{localizeMessage(error)}</p>
    {config && <>
      <p>模型：{config.model ?? "尚未配置"}；浏览器配置：{config.ok ? "已同步" : "需要检查"}</p>
      <p style={{ overflowWrap: "anywhere" }}>配置来源：{config.path}</p>
    </>}
    <p>请在 AI 浏览器的模型设置中检查服务地址、模型名称和密钥，保存并选择模型后重试。配置已同步不代表联网或图像能力已经验证。</p>
    {onRetry && <button className="row-action" onClick={() => void onRetry()}>重新分析</button>}
  </div>;
}
function AnalysisWorkspace({
  summary,
  onChanged,
}: {
  summary: SessionSummary;
  onChanged: () => void | Promise<void>;
}) {
  const sessionId = summary.id;
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const recovery = useRef(new AnalysisRecovery());
  const latestRun = useRef<AnalysisRun | null>(null);
  const workspaceLive = useRef(false);
  const [statusLine, setStatusLine] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Informational summary of what the on-device scan redacted before sending;
  // set alongside a successful analysis, cleared at the start of the next run.
  const [review, setReview] = useState<SensitiveReport | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftIntent, setDraftIntent] = useState("");
  // Directly-editable steps (the source of truth downstream); persisted on a short
  // debounce so typing stays instant. `stepsDirty` gates the persist so seeding from
  // a freshly loaded analysis never writes back.
  const [steps, setSteps] = useState<AnalysisStep[]>([]);
  const stepsDirty = useRef(false);
  const stepsRef = useRef<AnalysisStep[]>([]);
  stepsRef.current = steps;
  const [launch, setLaunch] = useState<LaunchTarget>(summary.hasSkill ? "skill" : "none");
  useEffect(() => {
    workspaceLive.current = true;
    return () => {
      workspaceLive.current = false;
      recovery.current.invalidate();
    };
  }, [sessionId]);

  useEffect(() => {
    let live = true;
    void Promise.all([
      window.skillRecorder.getAnalysis(sessionId),
      window.skillRecorder.getSensitiveReport(sessionId),
    ]).then(([a, r]) => {
      if (!live) return;
      setAnalysis(a);
      setSteps(a?.steps ?? []);
      stepsDirty.current = false;
      // Rehydrate the redaction summary so it survives reopen (only when the session
      // is actually analyzed — never surface a stale report on an un-analyzed one).
      setReview(a ? r : null);
    });
    return () => {
      live = false;
    };
  }, [sessionId]);

  // Persist directly-edited steps on a short debounce (no agent, no re-analysis).
  useEffect(() => {
    if (!stepsDirty.current) return;
    const t = setTimeout(() => {
      stepsDirty.current = false;
      void window.skillRecorder.updateAnalysis({ sessionId, steps: stepsRef.current }).then((res) => {
        if (res.ok && res.analysis) setAnalysis(res.analysis);
        void onChanged();
      });
    }, 500);
    return () => clearTimeout(t);
  }, [steps, sessionId, onChanged]);

  // Flush any pending step edits when leaving this session, so nothing is lost.
  useEffect(() => {
    return () => {
      if (stepsDirty.current) {
        void window.skillRecorder.updateAnalysis({ sessionId, steps: stepsRef.current });
        stepsDirty.current = false;
      }
    };
  }, [sessionId]);

  const onStepsChange = useCallback((next: AnalysisStep[]) => {
    stepsDirty.current = true;
    setSteps(next);
  }, []);

  // Single latest status line (no growing log).
  useEffect(() => {
    return window.skillRecorder.onAnalyzeProgress((p: AnalyzeProgress) => {
      if (p.sessionId !== sessionId) return;
      setStatusLine(p.message);
      // The invocation, not a progress event, owns the busy state.
    });
  }, [sessionId]);

  const executeRun = useCallback(
    async (token: AnalysisRun) => {
      latestRun.current = token;
      setEditing(false);
      setDraftTitle("");
      setDraftIntent("");
      setReview(null);
      setError(null);
      setAnalyzing(true);
      setStatusLine("正在启动…");
      try {
        const res = await window.skillRecorder.analyze(sessionId);
        if (!workspaceLive.current || !recovery.current.accepts(token)) return;
        if (res.ok && res.analysis) {
          setAnalysis(res.analysis);
          setSteps(res.analysis.steps);
          stepsDirty.current = false;
          // 脱敏摘要与分析结果一同更新。
          setReview(res.review ?? null);
        } else {
          const message = res.error ?? "分析失败";
          setError(message);
        }
      } catch (err) {
        if (workspaceLive.current && recovery.current.accepts(token)) {
          const message = String(err);
          setError(message);
        }
      } finally {
        if (workspaceLive.current && recovery.current.isCurrent(token)) {
          recovery.current.finishRun(token);
          setAnalyzing(false);
          try {
            await onChanged();
          } catch (err) {
            // A refresh failure must not be mistaken for an interrupted analysis.
            if (workspaceLive.current && latestRun.current === token) {
              setError(`无法刷新录制记录：${String(err)}`);
            }
          }
        }
      }
    },
    [sessionId, onChanged],
  );

  const run = useCallback(async () => {
    const token = recovery.current.beginRun();
    if (token) await executeRun(token);
  }, [executeRun]);

  const cancel = useCallback(async () => {
    const token = latestRun.current;
    recovery.current.cancelRun();
    setStatusLine("正在停止…");
    try {
      await window.skillRecorder.cancelAnalysis(sessionId);
    } catch (err) {
      if (workspaceLive.current && latestRun.current === token) {
        setError(`无法取消分析：${String(err)}`);
      }
    }
  }, [sessionId]);

  const startEdit = useCallback(() => {
    if (!analysis) return;
    setDraftTitle(analysis.title ?? "");
    setDraftIntent(analysis.intent);
    setError(null);
    setEditing(true);
  }, [analysis]);

  const saveEdit = useCallback(async () => {
    const res = await window.skillRecorder.updateAnalysis({
      sessionId,
      title: draftTitle.trim(),
      intent: draftIntent.trim() || undefined,
    });
    if (res.ok && res.analysis) {
      setAnalysis(res.analysis);
      setEditing(false);
    } else {
      setError(res.error ?? "无法保存修改");
    }
    void onChanged();
  }, [sessionId, draftTitle, draftIntent, onChanged]);

  if (launch === "skill") {
    return (
      <SkillBuilderView
        sessionId={sessionId}
        startedAt={summary.startedAt}
        hasSkill={summary.hasSkill}
        onClose={() => {
          setLaunch("none");
          void onChanged();
        }}
      />
    );
  }

  return (
    <section className="ws">
      <div className="ws-head">
        <div className="ws-titles">
          <span className="eyebrow">分析</span>
          <span className="ws-when">{formatWhen(summary.startedAt)}</span>
        </div>
        <DebugDownload sessionId={sessionId} />
      </div>

      <div className="ws-body">
        {!summary.processed && (
          <p className="ws-note">录制记录仍在处理中，请稍后重试。</p>
        )}

        {summary.processed && !analysis && !analyzing && (
          <div className="ws-empty">
            <p className="ws-empty-lead">逐步查看本次录制中的操作过程。</p>
            <button className="record-cta" onClick={() => void run()}>
              分析录制内容
            </button>
            <details className="analyze-disclosure">
              <summary>哪些内容会发送给模型服务</summary>
              <p>
                点击“分析”后，事件时间线（窗口和文档标题、网址及剪贴板预览）、按需获取的屏幕截图和您提供的其他内容会发送至 AI 浏览器当前选用的模型服务。{" "}
                <span className="cloud-analysis-caution">
                  请勿分析可能包含密码、访问令牌、API 密钥、凭据、机密或其他敏感、保密信息的录制内容。
                </span>{" "}
                默认情况下，发送前会在本机遮蔽文本和屏幕截图中的密码、密钥、邮箱地址、银行卡号或证件号码等敏感信息。您可以在“录制内容说明”中关闭此功能，以提高分析准确度。检测可能存在遗漏，仍需避免录入敏感信息。
              </p>
            </details>
          </div>
        )}

        {summary.processed && review && !analyzing && (
          <SensitiveReview report={review} onDismiss={() => setReview(null)} />
        )}

        {analyzing && (
          <div className="status-line">
            <span className="spinner" />
            <span className="status-text">
              {localizeMessage(statusLine || "正在处理…")}
            </span>
            <button className="linky status-cancel" onClick={cancel}>
              取消
            </button>
          </div>
        )}


        {error && (
          <AnalysisError error={error} onRetry={run} />
        )}

        {analysis && !analyzing && (
          <div className="ws-read">
            <div className="summary">
              <div className="summary-head">
                <span className="eyebrow">操作内容</span>
                {!editing && (
                  <button className="linky" onClick={startEdit}>
                    编辑
                  </button>
                )}
              </div>

              {editing ? (
                <div className="summary-edit">
                  <label className="edit-field">
                    <span className="edit-label">名称</span>
                    <input
                      className="edit-title"
                      value={draftTitle}
                      placeholder="简短名称，例如：研究习惯养成的文章"
                      autoFocus
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void saveEdit();
                        } else if (e.key === "Escape") setEditing(false);
                      }}
                    />
                    <span className="edit-hint">显示在录制记录列表中</span>
                  </label>
                  <label className="edit-field">
                    <span className="edit-label">目标</span>
                    <textarea
                      className="edit-intent"
                      value={draftIntent}
                      placeholder="用一句话说明您希望完成的任务"
                      onChange={(e) => setDraftIntent(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setEditing(false);
                      }}
                    />
                  </label>
                  <div className="edit-actions">
                    <button className="linky" onClick={() => setEditing(false)}>
                      取消
                    </button>
                    <button className="secondary" onClick={() => void saveEdit()}>
                      保存
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <h2 className="summary-text">{analysis.intent}</h2>
                  {analysis.intentRationale && (
                    <p className="summary-why">{analysis.intentRationale}</p>
                  )}
                </>
              )}
            </div>

            <div className="story-edit">
              <div className="summary-head">
                <span className="eyebrow">操作步骤</span>
                <span className="edit-hint">点击步骤即可编辑，可调整顺序、添加或删除，修改会自动保存</span>
              </div>
              <AnalysisStepTiles steps={steps} onChange={onStepsChange} />
            </div>
          </div>
        )}
      </div>

      {analysis && !analyzing && (
        <div className="ws-foot">
          <span className="foot-status">{launchFootStatus(summary)}</span>
          <div className="ws-foot-actions">
            <button
              className="record-cta"
              onClick={() => setLaunch("skill")}
              title="将此录制记录转化为通用代理技能"
            >
              {summary.hasSkill ? "打开技能 →" : "创建技能 →"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** 分析页直接进入通用技能生成，不再选择交付平台。 */

/** Which final-stage surface the analysis workspace is showing. */
type LaunchTarget = "none" | "skill";

function launchFootStatus(summary: SessionSummary): string {
  if (summary.hasSkill) return "技能已创建";
  return "";
}

/* --- Skill builder ------------------------------------------------------- */

function SkillBuilderView({
  sessionId,
  startedAt,
  hasSkill,
  onClose,
}: {
  sessionId: string;
  startedAt: number | null;
  hasSkill: boolean;
  onClose: () => void;
}) {
  // If this recording is already a skill, hold on a spinner until we've loaded it,
  // so we never flash the planning state before jumping to the skill.
  const [{ phase, preview, reviewOpen, statusLine, error }, dispatch] = useReducer(
    skillReviewReducer, hasSkill, initialSkillReviewState,
  );
  const architecture = DEFAULT_TARGET.architecture;
  const [plan, setPlan] = useState<SkillPlan | null>(null);
  const [exportedPath, setExportedPath] = useState("");
  const [builtName, setBuiltName] = useState("");
  const [savedToBrowser, setSavedToBrowser] = useState(false);
  const operations = useRef(new SkillOperationGuard());
  const flowVersion = useRef(0);
  const stopping = useRef(false);
  const mounted = useRef(false);
  const previewRef = useRef<SkillPreview | null>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const reviewButtonRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const placementModel = useMemo(() => skillPlacementModel(skillTargetFor(architecture)), [architecture]);

  const discardPreview = useCallback(async (id: string, reportError = false) => {
    const version = flowVersion.current;
    try {
      const result = await window.skillRecorder.discardSkillPreview(sessionId, id);
      if (!result.ok) throw new Error(result.error ?? "无法丢弃预览");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (reportError && mounted.current && flowVersion.current === version) {
        dispatch({ type: "error", error: message });
      }
      else console.warn("无法丢弃技能预览", cause);
    }
  }, [sessionId]);

  const invalidatePreview = useCallback(() => {
    flowVersion.current++;
    const previous = previewRef.current;
    previewRef.current = null;
    dispatch({ type: "invalidate" });
    if (previous) void discardPreview(previous.id, true);
  }, [discardPreview]);

  const updatePlan = useCallback((part: Partial<SkillPlan>) => {
    invalidatePreview();
    setPlan((prev) => (prev ? { ...prev, ...part } : prev));
  }, [invalidatePreview]);

  // Leaving the builder (session switch or Close) discards an in-progress plan —
  // we don't save drafts — so stop any run that's still going in the background.
  useEffect(() => {
    mounted.current = true;
    const guard = operations.current;
    return () => {
      mounted.current = false;
      flowVersion.current++;
      if (guard.invalidate()) {
        void window.skillRecorder.cancelSkill(sessionId).then((result) => {
          if (!result.ok) throw new Error("无法取消技能生成任务");
        }).catch((cause: unknown) => {
          console.warn("离开页面时无法取消技能生成任务", cause);
        });
      }
      const previous = previewRef.current;
      previewRef.current = null;
      if (previous) void discardPreview(previous.id);
    };
  }, [sessionId, discardPreview]);

  // Reopen straight to the exported state if this recording already has a skill.
  useEffect(() => {
    let live = true;
    const version = flowVersion.current;
    void window.skillRecorder.getSkill(sessionId).then((s: BuiltSkill | null) => {
      if (!live || flowVersion.current !== version) return;
      if (s?.exportedPath) {
        setBuiltName(s.name);
        setExportedPath(s.exportedPath);
        setSavedToBrowser(s.storage === "browser");
        if (s.plan) setPlan(s.plan);
        dispatch({ type: "done" });
      } else if (hasSkill) {
        // We expected a skill but couldn't load it; fall back to the ready screen.
        dispatch({ type: "settle", phase: "ready" });
      }
    }).catch((cause: unknown) => {
      if (live && flowVersion.current === version) dispatch({
        type: "settle", phase: "ready",
        error: cause instanceof Error ? cause.message : "无法打开技能",
      });
    });
    return () => {
      live = false;
    };
  }, [sessionId, hasSkill]);

  useEffect(() => {
    return window.skillRecorder.onSkillProgress((p: SkillBuildProgress) => {
      if (p.sessionId === sessionId && mounted.current && operations.current.busy && !stopping.current) {
        dispatch({ type: "progress", message: p.message });
      }
    });
  }, [sessionId]);

  const runPlan = useCallback(async () => {
    const operation = operations.current.begin();
    if (!operation) return;
    invalidatePreview();
    flowVersion.current++;
    dispatch({ type: "start", phase: "planning", message: "正在规划技能…" });
    try {
      const res = await window.skillRecorder.buildSkill({ sessionId, architecture });
      if (!mounted.current || !operations.current.isCurrent(operation)) return;
      if (res.ok && res.plan) {
        setPlan(res.plan);
        dispatch({ type: "settle", phase: "plan" });
      } else {
        dispatch({ type: "settle", phase: "ready", error: res.error ?? "规划失败" });
      }
    } catch (cause) {
      if (mounted.current && operations.current.isCurrent(operation)) {
        dispatch({ type: "settle", phase: "ready", error: cause instanceof Error ? cause.message : "规划失败" });
      }
    } finally {
      operations.current.finish(operation);
    }
  }, [sessionId, architecture, invalidatePreview]);

  const review = useCallback(async () => {
    if (!plan) return;
    dispatch({ type: "visibility", open: true });
    if (previewRef.current) return;
    const operation = operations.current.begin();
    if (!operation) return;
    flowVersion.current++;
    dispatch({ type: "start", phase: "preparing", message: "正在准备 SKILL.md 预览…" });
    try {
      const res = await window.skillRecorder.prepareSkill(sessionId, plan);
      if (!mounted.current || !operations.current.isCurrent(operation)) {
        if (res.preview) void discardPreview(res.preview.id);
        return;
      }
      if (res.ok && res.preview) {
        previewRef.current = res.preview;
        dispatch({ type: "preview", preview: res.preview });
      } else {
        dispatch({ type: "settle", phase: "plan", error: res.error ?? "无法准备预览" });
      }
    } catch (cause) {
      if (mounted.current && operations.current.isCurrent(operation)) {
        dispatch({ type: "settle", phase: "plan", error: cause instanceof Error ? cause.message : "无法准备预览" });
      }
    } finally {
      operations.current.finish(operation);
    }
  }, [sessionId, plan, discardPreview]);

  const place = useCallback(
    async (which: SkillPlacement) => {
      if (!plan) return;
      // 尚未生成预览时先打开审阅页，确认按钮再次调用本方法才会执行保存。
      if (!previewRef.current) { await review(); return; }
      const operation = operations.current.begin();
      if (!operation) return;
      flowVersion.current++;
      dispatch({ type: "start", phase: "creating", message: "正在保存到浏览器技能库…" });
      try {
        const res = await window.skillRecorder.createSkill(sessionId, plan, which, previewRef.current?.id);
        if (!mounted.current) return;
        if (res.ok && res.skill) {
          if (!operations.current.commit(operation)) return;
          setBuiltName(res.skill.name);
          setSavedToBrowser(res.skill.storage === "browser");
          setExportedPath(res.path ?? res.skill.exportedPath ?? "");
          previewRef.current = null;
          dispatch({ type: "done" });
        } else {
          if (!operations.current.isCurrent(operation)) return;
          // 保存失败保留审阅候选，过期候选必须重新审阅，避免重试时静默生成其他内容。
          if (res.previewExpired) previewRef.current = null;
          dispatch({
            type: "settle",
            phase: "plan",
            previewExpired: res.previewExpired,
            error: res.canceled ? undefined : res.error ?? "无法创建技能",
          });
        }
      } catch (cause) {
        if (mounted.current && operations.current.isCurrent(operation)) {
          dispatch({ type: "settle", phase: "plan", error: cause instanceof Error ? cause.message : "无法创建技能" });
        }
      } finally {
        operations.current.finish(operation);
      }
    },
    [sessionId, plan, review],
  );

  const cancelRun = useCallback(async () => {
    if (stopping.current || !operations.current.busy) return;
    const cancellation = operations.current.beginCancellation();
    if (!cancellation) return;
    stopping.current = true;
    flowVersion.current++;
    const { operation, originalSettled } = cancellation;
    dispatch({ type: "start", phase: "stopping", message: "正在停止…" });
    let error: string | undefined;
    try {
      const res = await window.skillRecorder.cancelSkill(sessionId);
      if (!res.ok) throw new Error("无法取消技能生成任务");
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "无法取消技能生成任务";
    }
    // Acknowledging cancellation only marks the backend operation. Its original
    // request may still own a model turn or an open native folder picker.
    try {
      await originalSettled;
      if (mounted.current && operations.current.isCurrent(operation)) {
        dispatch({ type: "settle", phase: plan ? "plan" : "ready", error });
      }
    } finally {
      operations.current.finish(operation);
      stopping.current = false;
    }
  }, [sessionId, plan]);

  const restoreReviewFocus = useCallback(() => {
    if (mounted.current) (doneRef.current ?? reviewButtonRef.current ?? workspaceRef.current)?.focus();
  }, []);
  useEffect(() => {
    if (phase === "done") doneRef.current?.focus();
  }, [phase]);
  const busy = skillReviewBusy(phase);

  return (
    <section className="ws skill-builder" ref={workspaceRef} tabIndex={-1}>
      <div className="ws-head">
        <div className="ws-titles">
          <span className="eyebrow">{phase === "done" ? "技能" : "创建技能"}</span>
          <span className="ws-when">{formatWhen(startedAt)}</span>
        </div>
        <button
          className="ghost"
          onClick={onClose}
          disabled={busy}
          title={phase === "done" ? "查看此录制记录的分析结果" : "返回分析结果"}
        >
          {phase === "done" ? "分析" : "关闭"}
        </button>
      </div>

      <div className="ws-body">
        {error && <AnalysisError error={error} />}

        {phase === "loading" && (
          <div className="status-line">
            <span className="spinner" />
            <span className="status-text">正在打开技能…</span>
          </div>
        )}

        {phase === "ready" && (
          <div className="sb-arch">
            <p className="sb-lead">将此录制记录转化为通用代理可加载的 SKILL.md。</p>
            <button className="record-cta" onClick={() => void runPlan()}>
              规划技能 →
            </button>
          </div>
        )}

        {busy && (
          <div className="status-line" role="status">
            <span className="spinner" />
            <span className="status-text">{localizeMessage(statusLine || "正在处理…")}</span>
            <button className="linky status-cancel" onClick={cancelRun} disabled={phase === "stopping"}>
              取消
            </button>
            {(phase === "preparing" || preview) && (
              <button className="ghost" ref={reviewButtonRef} onClick={() => dispatch({ type: "visibility", open: true })}>
                审阅 SKILL.md
              </button>
            )}
          </div>
        )}

        {phase === "plan" && plan && (
          <div className="sb-plan">
            <div className="sb-planhead">
              <EditableText
                as="div"
                className="sb-title ed-title"
                value={plan.title}
                placeholder="技能标题"
                ariaLabel="技能标题"
                onChange={(v) => updatePlan({ title: v })}
              />
              <code className="sb-slug">{plan.name}</code>
            </div>
            <EditableText
              as="p"
              multiline
              className="sb-desc ed-desc"
              value={plan.description}
              placeholder="用一句话描述此技能的作用"
              ariaLabel="技能描述"
              onChange={(v) => updatePlan({ description: v })}
            />

            <div className="sb-sec">
              <span className="eyebrow">技能将执行的操作</span>
              <p className="sb-refine-hint">
                点击步骤可编辑内容，点击高亮参数可修改其值，也可按需调整顺序、添加或删除步骤。
              </p>
              <SkillStepTiles
                steps={plan.steps}
                onChange={(steps) => updatePlan({ steps })}
                values={plan.values}
                onChangeValues={(values) => updatePlan({ values })}
              />
            </div>
          </div>
        )}

        {phase === "done" && (
          <div className="sb-done" ref={doneRef} tabIndex={-1}>
            <div className="sb-check" aria-hidden>
              ✓
            </div>
            <h2 className="sb-title">{savedToBrowser ? "已保存到浏览器技能库" : "技能已导出"}</h2>
            <p>
              <code className="sb-slug">{builtName}</code>{" "}
              {savedToBrowser ? "已写入浏览器的 .skills 目录，可在浏览器设置的“可用技能”中查看，下次任务开始时可用。" : "请将此 SKILL.md 放入目标代理加载技能的目录，并确认它具备所需工具。"}
            </p>
            {exportedPath && <p className="sb-path">{exportedPath}</p>}
          </div>
        )}
      </div>

      {phase === "plan" && plan && (
        <div className="ws-foot">
          <span className="foot-status" />
          <div className="ws-foot-actions">
            <button className="ghost" ref={reviewButtonRef} onClick={() => void review()}>
              审阅 SKILL.md
            </button>
            {placementModel.actions.map((action) => (
              <button
                key={action.placement}
                className={action.primary ? "record-cta" : "ghost"}
                onClick={() => void place(action.placement)}
                title={action.title}
              >
                {action.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {phase === "done" && (
        <div className="ws-foot">
          <span className="foot-status">{savedToBrowser ? "已保存到浏览器" : "技能已创建"}</span>
          <div className="ws-foot-actions">
            {exportedPath && (
              <button className="record-cta" onClick={() => void window.skillRecorder.revealSkill(sessionId)}>
                在文件夹中显示
              </button>
            )}
          </div>
        </div>
      )}
      {reviewOpen && (
        <SkillReviewModal
          preview={preview}
          busy={busy}
          stopping={phase === "stopping"}
          statusLine={statusLine}
          error={error}
          placementModel={placementModel}
          onPlace={(which) => void place(which)}
          onPrepare={() => void review()}
          onCancel={() => void cancelRun()}
          onClose={() => dispatch({ type: "visibility", open: false })}
          restoreFocus={restoreReviewFocus}
        />
      )}
    </section>
  );
}
