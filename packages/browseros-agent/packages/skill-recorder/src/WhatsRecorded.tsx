import { useEffect, useRef } from "react";

import type { SensitiveModelStatus } from "../common/ipc";

/** Human-readable status for the on-device protection model shown in the sheet. */
function protectionModelNote(status: SensitiveModelStatus | null): string {
  if (!status) return "正在检查…";
  switch (status.ocr) {
    case "ready":
      return "本地模型已就绪";
    case "loading":
      return "正在加载内置中英文模型…";
    case "error":
      return "内置模型缺失、损坏或加载失败，请检查项目资源";
    default:
      return "本地模型尚未就绪";
  }
}

/**
 * Plain-language disclosure of what the recorder captures, where it is stored,
 * and what leaves the machine on analysis. Every claim here is grounded in the
 * actual collectors and describer behavior, so it must be kept in sync with them.
 *
 * Also home to the Advanced-protection opt-out toggle: protection is on by default,
 * and this sheet is where the user reviews what it does and turns it off if they
 * don't want on-device screen-image scanning.
 */
export function WhatsRecorded({
  onClose,
  onReviewed,
  sensitive,
  advancedPending,
  onToggleAdvanced,
  onReload,
}: {
  onClose: () => void;
  onReviewed: () => void;
  sensitive: SensitiveModelStatus | null;
  advancedPending: boolean;
  onToggleAdvanced: () => void;
  onReload: () => void;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    sheetRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const advancedOn = sensitive?.enabled ?? true;
  const showModelError = advancedOn && sensitive?.ocr === "error";
  const showReloadAction =
    advancedOn && (sensitive?.ocr === "error" || sensitive?.ocr === "missing");

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={sheetRef}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-recorded-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="sheet-head">
          <span className="sheet-icon" aria-hidden>
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
              <path
                d="M10 2.5 4 4.8v4.3c0 3.4 2.4 6.2 6 7.4 3.6-1.2 6-4 6-7.4V4.8L10 2.5Z"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
              <path
                d="m7.4 9.8 1.9 1.9 3.4-3.6"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <h2 id="whats-recorded-title">录制内容说明</h2>
        </header>

        <p className="sheet-lead">
          本工具记录您的屏幕与操作，并将操作过程转化为可复用技能。以下说明具体采集哪些内容，以及哪些内容会发送到本机之外。
        </p>

        <section className="sheet-block">
          <h3>录制过程中</h3>
          <p className="sheet-note">仅在开始录制至停止录制期间采集。</p>
          <ul>
            <li>切换到的应用及其窗口和文档标题。</li>
            <li>打开页面的网址。</li>
            <li>复制文本的简短预览，最多 120 个字符。</li>
            <li>以低帧率录制所选屏幕的无声视频。</li>
            <li>
              如果从悬浮控制条打开录制终端，还会记录其中的命令、工作目录、退出状态、时间信息和完整终端输出。
            </li>
          </ul>
          <p className="sheet-caution">
            请勿输入、粘贴、展示、复制密码、访问令牌、API 密钥、凭据、机密及其他敏感或保密信息。屏幕上的任何内容都可能被录入，复制文本的预览也会被采集。
          </p>
        </section>

        <section className="sheet-block">
          <h3>录制终端（仅在打开后采集）</h3>
          <ul>
            <li>仅采集从录制悬浮控制条打开的终端。</li>
            <li>
              完整终端输出会随本次录制保存在本机，应用不限制其大小。运行时间较长或输出较多的命令可能显著增加录制记录的体积。
            </li>
            <li>
              技能记录器不会修改 Shell 配置文件、安装全局钩子、监视已有终端，也不会在本次录制结束后继续记录命令。
            </li>
          </ul>
        </section>

        <section className="sheet-block">
          <h3>数据保存位置</h3>
          <ul>
            <li>所有内容均保存在本机的应用录制记录文件夹中。</li>
            <li>录制记录会一直保留，直到您手动删除。可在“录制记录”中删除任意记录。</li>
          </ul>
        </section>

        <section className="sheet-block">
          <h3>分析时会发送哪些内容</h3>
          <ul>
            <li>录制过程中不会向本机之外发送录制内容。</li>
            <li>
              点击“分析”后，事件时间线（窗口和文档标题、网址、剪贴板预览及录制终端命令）、按需获取的屏幕截图，以及分析所需且长度受限的终端输出摘录会发送至 AI 浏览器当前选用的模型服务。通用代理技能生成使用同一份浏览器模型配置。
            </li>
            <li>
              默认情况下，发送前会在本机遮蔽文本和屏幕截图中的密码、密钥、邮箱地址、银行卡号或证件号码等敏感信息。您可以在下方关闭此功能。
            </li>
          </ul>
        </section>

        <section className={`sheet-block sheet-advp ${advancedOn ? "on" : ""}`}>
          <div className="sheet-advp-head">
            <div className="sheet-advp-copy">
              <h3>高级保护</h3>
              <p className="sheet-note">
                默认开启。分析录制内容前，会在本机检查文本和屏幕截图并遮蔽敏感信息。关闭后将按原始录制内容发送。
              </p>
            </div>
            <button
              type="button"
              className="sheet-switch-btn"
              role="switch"
              aria-checked={advancedOn}
              aria-busy={advancedPending}
              aria-label="高级保护"
              disabled={advancedPending}
              onClick={onToggleAdvanced}
            >
              <span className={`sheet-switch ${advancedOn ? "on" : ""}`} aria-hidden>
                <span className="sheet-switch-knob" />
              </span>
            </button>
          </div>
          {advancedOn && (
            <>
              <ul>
                <li>
                  它会遮蔽待发送文本（包括剪贴板内容和终端输出）及屏幕截图中的密码、密钥、邮箱地址、银行卡号或证件号码等敏感信息。
                </li>
                <li>
                  关闭后会发送原始录制内容，可能提高分析准确度，但不会遮蔽任何信息。请仅在确认录制内容不含敏感信息时关闭。
                </li>
                <li>所有保护处理均在本机执行，中英文 OCR 模型随项目提供，无需联网下载。</li>
              </ul>
              <div className={`sheet-advp-status ${showModelError ? "is-error" : ""}`}>
                <span className="sheet-advp-model">{protectionModelNote(sensitive)}</span>
                {showReloadAction && (
                  <button type="button" className="sheet-advp-reload" onClick={onReload}>
                    重新加载本地模型
                  </button>
                )}
              </div>
              <p className="sheet-caution">
                任何检测方式都无法保证完全准确，可能漏检或误遮蔽。此功能只能提供辅助保护，仍应避免录入任何机密信息。
              </p>
            </>
          )}
        </section>

        <section className="sheet-block">
          <h3>不会采集的内容</h3>
          <ul>
            <li>不会记录您的按键。</li>
            <li>不会采集其他终端应用（如 Terminal、PowerShell）中的命令。</li>
            <li>仅在录制期间采集，不会在录制之外持续后台采集。</li>
          </ul>
        </section>

        <button className="sheet-close" onClick={onReviewed}>
          我已了解
        </button>
      </div>
    </div>
  );
}
