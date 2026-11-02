import { useState } from "react";

import { localizeMessage } from "./localization";
import type { SensitiveFinding, SensitiveReport } from "../common/ipc";
import { sourceLabel } from "../common/sensitive";

const SEVERITY_LABEL: Record<SensitiveFinding["severity"], string> = {
  high: "高风险",
  medium: "可能含敏感信息",
  low: "低置信度",
};

function headline(report: SensitiveReport): string {
  const t = report.totalFindings;
  const regions = report.images?.regionsBlurred ?? 0;
  const details = `${t} 处敏感信息`;
  const areas = `${regions} 处屏幕区域`;
  if (t > 0 && regions > 0) return `发送前已隐藏${details}，并模糊处理${areas}`;
  if (t > 0) return `发送前已隐藏${details}`;
  if (regions > 0) return `发送前已模糊处理截图中的${areas}`;
  return "发送前已检查敏感信息";
}

/**
 * Informational, non-blocking result of the on-device pre-send scan. Collapsed to a
 * single indication line by default (a shield + what was hidden); the details are
 * behind a "Review" disclosure so the summary never crowds the analysis. Everything
 * shown is masked / counted upstream in the scanner, so this component never sees a
 * raw secret and image regions are reported as counts only. The user can dismiss it.
 */
export function SensitiveReview({
  report,
  onDismiss,
}: {
  report: SensitiveReport;
  onDismiss: () => void;
}) {
  const [open, setOpen] = useState(false);
  const regions = report.images?.regionsBlurred ?? 0;
  const frames = report.images?.framesBlurred ?? 0;
  const hasDetails = report.findings.length > 0 || regions > 0;

  return (
    <section className="sensitive-review" role="status" aria-live="polite">
      <div className="sensitive-review-bar">
        <svg
          className="sensitive-review-icon"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M8 1.75 3 3.6v3.7c0 3.05 2.13 5.26 5 6.65 2.87-1.39 5-3.6 5-6.65V3.6L8 1.75Z"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path
            d="M5.75 8.05 7.3 9.6l3.05-3.35"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <p className="sensitive-review-headline">{headline(report)}</p>
        {hasDetails && (
          <button
            className="sensitive-review-toggle linky"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "收起" : "查看详情"}
          </button>
        )}
        <button className="sensitive-dismiss linky" onClick={onDismiss} aria-label="关闭提示">
          关闭提示
        </button>
      </div>

      {open && (
        <div className="sensitive-review-body">
          <div className="sensitive-scroll">
            {report.findings.length > 0 && (
              <ul className="sensitive-list">
                {report.findings.map((f, i) => (
                  <li key={`${f.source}-${f.label}-${i}`} className="sensitive-item">
                    <span
                      className={`sensitive-dot sev-${f.severity}`}
                      title={SEVERITY_LABEL[f.severity]}
                      aria-hidden="true"
                    />
                    <div className="sensitive-item-body">
                      <div className="sensitive-item-head">
                        <span className="sensitive-label">{localizeMessage(f.label)}</span>
                        <span className="sensitive-source">{sourceLabel(f.source)}</span>
                        {f.occurrences > 1 && (
                          <span className="sensitive-count">×{f.occurrences}</span>
                        )}
                      </div>
                      <code className="sensitive-snippet">{f.snippet}</code>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {regions > 0 && (
              <div className="sensitive-item">
                <span className="sensitive-dot sev-high" aria-hidden="true" />
                <div className="sensitive-item-body">
                  <div className="sensitive-item-head">
                    <span className="sensitive-label">已模糊处理的屏幕内容</span>
                    <span className="sensitive-source">屏幕截图</span>
                  </div>
                  <span className="sensitive-snippet">
                    {regions === 1 ? "1 处区域" : `${regions} 处区域`} ，涉及{" "}
                    {frames === 1 ? "1 张截图" : `${frames} 张截图`}。未保留屏幕中的原始文字，因此无法在此列出。
                  </span>
                </div>
              </div>
            )}
          </div>

          <p className="sensitive-caveat">
            检测在本机执行，并在向配置的模型服务发送内容前遮蔽上述信息。保护范围包括待发送文本（窗口标题、网址、剪贴板、终端命令、备注）及屏幕截图中的机密和个人信息。此功能默认开启，可在“录制内容说明”中关闭。
          </p>
        </div>
      )}
    </section>
  );
}
