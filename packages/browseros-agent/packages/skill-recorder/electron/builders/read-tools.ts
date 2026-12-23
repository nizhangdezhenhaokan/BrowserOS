import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { adaptLocalTools, type LocalTool as Tool } from "../ai/tool-results";
import type { AiTool } from "../ai/types";

import type { Analysis } from "../../common/analysis";
import type { SessionBundle } from "../../common/bundle";

/** 技能生成只读取已确认分析和确定性时间线，避免在泛化时编造操作证据。 */

export function readBundle(sessionDir: string): SessionBundle | null {
  const p = path.join(sessionDir, "bundle.json");
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8")) as SessionBundle;
  } catch {
    return null;
  }
}

export interface ReadToolsContext {
  sessionDir: string;
  browser?: boolean;
  /** The approved analysis being generalized (the builder's input). */
  analysis: Analysis;
  /** Streamed to the UI as the agent works. */
  onProgress?: (message: string) => void;
}

/** Build the shared `get_analysis` + `get_timeline` tools for one builder session. */
export function createReadTools(ctx: ReadToolsContext): AiTool[] {
  const { sessionDir, analysis, browser } = ctx;
  const progress = (m: string) => ctx.onProgress?.(m);

  const getAnalysis: Tool = {
    name: "get_analysis",
    description: browser
      ? "返回网页录制的任务意图、有序操作和页面证据，包括任务入口网址、控件与观察到的结果。先读取此工具。"
      : "返回需要泛化的已确认分析结果，包括整体意图、有序步骤，以及每步的 title、detail、apps、evidence。首先读取此工具。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    handler: () => {
      progress(browser ? "正在读取网页操作分析…" : "正在读取已确认的分析结果…");
      const view = {
        intent: analysis.intent,
        intentRationale: analysis.intentRationale,
        stepCount: analysis.steps.length,
        steps: analysis.steps.map((s) => ({
          id: s.id,
          title: s.title,
          detail: s.detail,
          ...(!browser && { apps: s.apps }),
          evidence: s.evidence,
        })),
      };
      return JSON.stringify(view, null, 2);
    },
  };

  if (browser) return adaptLocalTools([getAnalysis]);

  const getTimeline: Tool = {
    name: "get_timeline",
    description:
      "返回支撑分析结果的确定性时间线，包括有序步骤及其应用、窗口标题、主机、网址、终端命令、剪贴板次数和标记。用于为原生工具映射提供真实证据。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    handler: () => {
      progress("正在读取时间线…");
      const bundle = readBundle(sessionDir);
      if (!bundle) {
        return "时间线不可用，缺少 bundle.json。请依据 get_analysis 返回的分析结果继续。";
      }
      const view = {
        durationMs: bundle.session.durationMs,
        platform: bundle.session.platform,
        steps: bundle.steps.map((s) => ({
          index: s.index,
          app: s.app,
          titles: s.titles,
          hosts: s.hosts,
          urls: s.urls,
          commands: s.commands,
          clipboardCount: s.clipboardCount,
          markers: s.markers,
          summary: s.summary,
        })),
      };
      return JSON.stringify(view, null, 2);
    },
  };

  return adaptLocalTools([getAnalysis, getTimeline]);
}
