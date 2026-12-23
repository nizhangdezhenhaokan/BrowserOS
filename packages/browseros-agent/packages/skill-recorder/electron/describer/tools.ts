/** 录制分析的本地业务工具，结果通过公共适配器交给模型，不依赖 Copilot SDK。 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { adaptLocalTools, type LocalTool as Tool } from "../ai/tool-results";
import type { AiTool } from "../ai/types";

import { AnalysisSubmissionSchema, type AnalysisSubmission } from "../../common/analysis";
import { MEANINGFUL_EVENT_TYPES } from "../../common/correlation";
import type { SessionBundle } from "../../common/bundle";
import type { RecEvent } from "../../common/types";
import { readEvents } from "../frames/correlate";
import type { FrameExtractor } from "../frames/extractor";
import type { FrameRedactor } from "../sensitive/frame-redact";
import { createLogger } from "../logger";
import {
  listTerminalCommands,
  searchTerminalOutput,
} from "../terminal/artifacts";

const log = createLogger("Describer/tools");

/** Redaction applied to a session's data before it leaves the machine. Threaded
 *  through a mutable slot so the same live tools pick up fresh values each turn. */
export interface RedactionContext {
  /** Mask every detected raw value in an outgoing text string. */
  redactText: (text: string) => string;
  /** Frame OCR + blur policy for get_frames, or null to serve frames unchanged. */
  frameRedactor: FrameRedactor | null;
}

/** Everything a session's tools are bound to. */
export interface ToolContext {
  sessionDir: string;
  browser?: boolean;
  /** `session.json` startedAt (epoch ms) — origin of the agent's `atMs` clock. */
  startedAt: number;
  /** Frame service, or null when the session has no video. */
  extractor: FrameExtractor | null;
  /** Mutable redaction slot; `current` is set per turn (null = no redaction). */
  redaction: { current: RedactionContext | null };
  /** Streamed to the UI as the agent works. */
  onProgress?: (message: string) => void;
  /** Called when the agent submits a (validated) analysis. */
  onSubmit: (submission: AnalysisSubmission) => void;
}

const MAX_IMAGES_PER_CALL = 6;
const MAX_STR = 2000;
/** Cap rows returned by get_events so an un-windowed call can't dump the whole log. */
const MAX_EVENTS = 500;
const MAX_TERMINAL_COMMANDS = 50;

const truncate = (v: unknown): unknown =>
  typeof v === "string" && v.length > MAX_STR ? v.slice(0, MAX_STR) + "…[truncated]" : v;

function readBundle(sessionDir: string): SessionBundle | null {
  const p = path.join(sessionDir, "bundle.json");
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8")) as SessionBundle;
  } catch {
    return null;
  }
}

/**
 * 工具仅读取当前录制的证据；截图继续先脱敏，再以内联图片交给公共执行层。
 * 结构化提交仍由业务 Schema 校验，模型不能通过普通文字替代提交。
 */
export function createDescriberTools(ctx: ToolContext): AiTool[] {
  const { sessionDir, startedAt, extractor, onSubmit, browser } = ctx;
  const progress = (m: string) => ctx.onProgress?.(m);
  // Mask detected sensitive values in every outgoing text field (null slot = no-op).
  const redact = (s: string): string => ctx.redaction.current?.redactText(s) ?? s;
  const rel = (epoch: number) => Math.round(epoch - startedAt);
  const abs = (atMs: number) => startedAt + atMs;
  const sec = (atMs: number) => (atMs / 1000).toFixed(1);

  const getTimeline: Tool = {
    name: "get_timeline",
    description:
      "返回分段后的会话时间线，包含有序步骤及其起始时间 atMs（自录制开始起的毫秒数）、持续时间、应用、网址、标题、命令、剪贴板次数和标记。首先调用此工具。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    handler: () => {
      progress("正在读取时间线…");
      const bundle = readBundle(sessionDir);
      if (!bundle) {
        return "时间线尚不可用，缺少 bundle.json。请改用 get_events 读取原始事件流。";
      }
      const view = {
        durationMs: bundle.session.durationMs,
        platform: bundle.session.platform,
        stats: bundle.stats,
        steps: bundle.steps.map((s) => ({
          index: s.index,
          atMs: rel(s.startMs),
          durationMs: s.durationMs,
          boundary: s.boundary,
          app: s.app,
          titles: s.titles,
          hosts: s.hosts,
          urls: s.urls,
          commands: s.commands,
          clipboardCount: s.clipboardCount,
          markers: s.markers,
          frameCount: s.frames.length,
          summary: s.summary,
        })),
      };
      return redact(JSON.stringify(view, null, 2));
    },
  };

  const getEvents: Tool = {
    name: "get_events",
    description: browser
      ? "返回已记录的网页操作，包括页面网址、控件标签、选择器和操作参数。可以按 fromMs / toMs 限定范围，单位为自录制开始起的毫秒数。"
      : "返回原始事件流，包括剪贴板文本、完整标题、完整网址和命令。可按 `types`（例如 [\"browser.url\",\"clipboard.change\"]）和/或 `fromMs` / `toMs` 时间范围筛选，时间使用 atMs，即自录制开始起的毫秒数。默认返回整个会话中有意义的事件。",
    parameters: {
      type: "object",
      properties: {
        ...(!browser && { types: { type: "array", items: { type: "string" }, description: "需要包含的事件类型。" } }),
        fromMs: { type: "number", description: "时间范围的起点（atMs）。" },
        toMs: { type: "number", description: "时间范围的终点（atMs）。" },
      },
      additionalProperties: false,
    },
    handler: (raw) => {
      const args = (raw ?? {}) as { types?: string[]; fromMs?: number; toMs?: number };
      const wanted = args.types && args.types.length ? new Set(args.types) : null;
      const from = typeof args.fromMs === "number" ? args.fromMs : -Infinity;
      const to = typeof args.toMs === "number" ? args.toMs : Infinity;
      progress(
        `正在读取 ${args.fromMs != null ? sec(args.fromMs) + "s" : "开始"} 至 ${args.toMs != null ? sec(args.toMs) + "s" : "结束"} 的事件…`,
      );
      let events: RecEvent[];
      try {
        events = readEvents(path.join(sessionDir, "events.jsonl"));
      } catch (err) {
        return browser ? "当前无法读取网页操作事件。"
          : `无法读取事件：${err instanceof Error ? err.message : String(err)}`;
      }
      const all = events
        .filter((e) => browser
          ? e.type === "browser.action" && e.payload.action !== "hover"
          : (wanted ?? MEANINGFUL_EVENT_TYPES).has(e.type))
        .map((e) => ({ e, atMs: rel(e.epoch) }))
        .filter(({ atMs }) => atMs >= from && atMs <= to)
        .map(({ e, atMs }) => {
          const payload: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(e.payload)) payload[k] = truncate(v);
          return { seq: e.seq, atMs, type: e.type, source: e.source, ...payload };
        });
      // Bound the payload so a long, un-windowed session can't return thousands
      // of rows in one tool result. When truncated, tell the agent how to narrow.
      const rows = all.slice(0, MAX_EVENTS);
      const truncated = all.length > rows.length;
      return redact(
        JSON.stringify(
          {
            count: rows.length,
            total: all.length,
            ...(truncated
              ? { truncated: true, note: `仅返回前 ${MAX_EVENTS} 条，请用 fromMs / toMs 缩小范围${browser ? "" : "，或按 types 筛选"}。` }
              : {}),
            events: rows,
          },
          null,
          2,
        ),
      );
    },
  };

  const listTerminalCommandsTool: Tool = {
    name: "list_terminal_commands",
    description:
      "列出应用自带录制终端的命令索引，包含命令 ID、时间、工作目录 cwd、Shell、退出状态、中断状态和输出记录范围。结果已在本机脱敏，使用 cursor / limit 分页。",
    parameters: {
      type: "object",
      properties: {
        cursor: { type: "number", description: "从 0 开始的命令游标。" },
        limit: { type: "number", description: "返回的记录数，最多 50 条。" },
        fromMs: { type: "number", description: "可选的命令开始时间下界。" },
        toMs: { type: "number", description: "可选的命令开始时间上界。" },
      },
      additionalProperties: false,
    },
    handler: async (raw) => {
      const args = (raw ?? {}) as {
        cursor?: number;
        limit?: number;
        fromMs?: number;
        toMs?: number;
      };
      progress("正在读取终端命令索引…");
      const page = await listTerminalCommands(
        sessionDir,
        args.cursor ?? 0,
        Math.min(
          Math.max(Math.trunc(args.limit ?? MAX_TERMINAL_COMMANDS), 1),
          MAX_TERMINAL_COMMANDS,
        ),
      );
      const commands = page.commands
        .filter(
          (command) =>
            (args.fromMs == null || command.startAtMs >= args.fromMs) &&
            (args.toMs == null || command.startAtMs <= args.toMs),
        )
        .map((command) => ({
          ...command,
          command: truncate(command.command),
          cwd: truncate(command.cwd),
        }));
      return redact(
        JSON.stringify(
          {
            count: commands.length,
            nextCursor: page.nextCursor,
            commands,
          },
          null,
          2,
        ),
      );
    },
  };

  const searchTerminalOutputTool: Tool = {
    name: "search_terminal_output",
    description:
      "按字面查询文本、命令 ID 或时间范围搜索完整的本地录制终端记录。仅返回长度受限、可分页且已在本机脱敏的摘录，不会发送完整终端记录。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "要查找的字面文本，不区分大小写。" },
        commandId: { type: "string", description: "将输出限定为某一条索引命令。" },
        fromMs: { type: "number", description: "输出时间范围的起点。" },
        toMs: { type: "number", description: "输出时间范围的终点。" },
        cursor: { type: "number", description: "上一页返回的分页游标。" },
        limit: { type: "number", description: "返回的摘录数，最多 50 条。" },
      },
      additionalProperties: false,
    },
    handler: async (raw) => {
      const args = (raw ?? {}) as {
        query?: string;
        commandId?: string;
        fromMs?: number;
        toMs?: number;
        cursor?: number;
        limit?: number;
      };
      progress("正在搜索录制的终端输出…");
      try {
        const page = await searchTerminalOutput(sessionDir, args);
        return redact(JSON.stringify(page, null, 2));
      } catch (error) {
        return `无法搜索终端输出：${error instanceof Error ? error.message : String(error)}`;
      }
    },
  };

  const listFrames: Tool = {
    name: "list_frames",
    description:
      "列出本会话已保存的截图，包含 file、atMs、source、reason。没有录制视频时返回空列表。需要实际查看图片时使用 get_frames。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    handler: () => {
      progress("正在列出可用截图…");
      if (!extractor) return JSON.stringify({ hasVideo: false, frames: [] });
      const frames = extractor.manifest.map((f) => ({
        file: f.file,
        atMs: rel(f.tMs),
        source: f.source,
        reason: f.reason,
      }));
      return JSON.stringify({ hasVideo: true, frames }, null, 2);
    },
  };

  const getFrames: Tool = {
    name: "get_frames",
    description:
      "对 [fromMs, toMs] 时间范围内以 1 fps 采集的屏幕截图进行采样并查看，以图片形式直接返回。时间为 atMs，即自录制开始起的毫秒数。可选 `fps` 只能降低采样密度，无法获得超过源截图 1 fps 的细节。可选 `crop` {x,y,w,h} 用于放大局部区域。仅在事件存在歧义时使用。",
    parameters: {
      type: "object",
      properties: {
        fromMs: { type: "number", description: "时间范围的起点（atMs）。" },
        toMs: { type: "number", description: "时间范围的终点（atMs）。" },
        fps: { type: "number", description: "采样密度，不得超过源截图的 1 fps，默认 1。" },
        crop: {
          type: "object",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
            w: { type: "number" },
            h: { type: "number" },
          },
          required: ["x", "y", "w", "h"],
          additionalProperties: false,
        },
        reason: { type: "string", description: "需要进一步查看画面的原因。" },
      },
      required: ["fromMs", "toMs"],
      additionalProperties: false,
    },
    handler: async (raw, execution) => {
      const args = (raw ?? {}) as {
        fromMs?: number;
        toMs?: number;
        fps?: number;
        crop?: { x: number; y: number; w: number; h: number };
        reason?: string;
      };
      if (!extractor) {
        return { textResultForLlm: "本会话没有录制视频，因此没有可用截图。", resultType: "failure" };
      }
      const fromMs = typeof args.fromMs === "number" ? args.fromMs : 0;
      const toMs = typeof args.toMs === "number" ? Math.max(fromMs, args.toMs) : fromMs + 3000;
      progress(`正在查看 ${sec(fromMs)} 至 ${sec(toMs)} 秒的画面…`);
      try {
        await extractor.extractWindow({
          startMs: abs(fromMs),
          endMs: abs(toMs),
          fps: args.fps,
          crop: args.crop,
          reason: args.reason ?? "describer:get_frames",
        });
      } catch (err) {
        log.warn("get_frames extract failed:", err instanceof Error ? err.message : err);
      }
      execution?.signal.throwIfAborted();

      const inWindow = extractor.manifest.filter((f) => {
        const atMs = rel(f.tMs);
        return atMs >= fromMs && atMs <= toMs;
      });
      if (inWindow.length === 0) {
        return { textResultForLlm: `无法提取 ${sec(fromMs)} 至 ${sec(toMs)} 秒的截图。`, resultType: "success" };
      }
      // Evenly sample which frames to attach as images (bounded cost).
      const picks: typeof inWindow = [];
      if (inWindow.length <= MAX_IMAGES_PER_CALL) picks.push(...inWindow);
      else {
        const stride = (inWindow.length - 1) / (MAX_IMAGES_PER_CALL - 1);
        for (let i = 0; i < MAX_IMAGES_PER_CALL; i++) picks.push(inWindow[Math.round(i * stride)]);
      }

      // Advanced protection: frames are the only image channel, so on-screen text
      // must be OCR'd + blurred before any pixels are sent. Policy:
      //   inactive          → serve raw frames (baseline behaviour).
      //   active, not ready  → WITHHOLD frames (assets still loading) — never raw.
      //   active, ready      → blur detected regions per frame; withhold on failure.
      const redactor = ctx.redaction.current?.frameRedactor ?? null;
      const protect = redactor?.active ?? false;
      if (redactor?.active && !redactor.ready) {
        return {
          textResultForLlm: browser
            ? "此时间范围的截图暂不可用，请依据网页操作事件分析。"
            : "高级保护已开启，但内置 OCR 模型尚未就绪，可能正在加载或本地文件缺失、损坏。为避免发送未脱敏的屏幕文字，暂不提供此时间范围的截图。请依据事件继续分析；检查项目模型文件并重新加载后即可使用截图。",
          resultType: "success",
        };
      }

      const binaryResultsForLlm: { data: string; mimeType: string; type: "image"; description?: string }[] = [];
      let withheld = 0;
      for (const f of picks) {
        const file = path.join(sessionDir, "frames", f.file);
        if (!existsSync(file)) continue;
        try {
          let data: string;
          if (protect && redactor) {
            const buf = await redactor.redactFrame(file);
            if (!buf) {
              // Redaction failed for this frame — withhold it rather than serve raw.
              withheld++;
              continue;
            }
            data = buf.toString("base64");
          } else {
            data = readFileSync(file).toString("base64");
          }
          binaryResultsForLlm.push({
            data,
            mimeType: "image/jpeg",
            type: "image",
            description: `${sec(rel(f.tMs))}s (${f.source}) ${f.file}`,
          });
        } catch (err) {
          log.warn("frame read failed:", err instanceof Error ? err.message : err);
        }
      }
      const listing = inWindow.map((f) => `- ${sec(rel(f.tMs))}s ${f.file} (${f.source})`).join("\n");
      execution?.signal.throwIfAborted();
      progress(`已附加 ${sec(fromMs)} 至 ${sec(toMs)} 秒的 ${binaryResultsForLlm.length} 张截图。`);
      const protectNote = protect
        ? ` 本机高级保护已模糊处理检测到的敏感屏幕文字${withheld ? `；另有 ${withheld} 张截图因脱敏失败而暂不提供` : ""}。`
        : "";
      return {
        textResultForLlm:
          `${sec(fromMs)} 至 ${sec(toMs)} 秒的截图（共 ${inWindow.length} 张，其中 ${binaryResultsForLlm.length} 张以图片形式展示）：
${listing}${protectNote}`,
        binaryResultsForLlm,
        resultType: "success",
      };
    },
  };

  const submitAnalysis: Tool = {
    name: "submit_analysis",
    description:
      "提交最终结构化分析，包括整体意图和有序步骤。形成可靠结论后调用一次；后续轮次采纳反馈后可再次调用。",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: browser
            ? "用一个简短标题概括网页任务，例如“下载月度账单”。"
            : "任务的简短标题，2～5 个词，采用标题式大小写（Title Case），约 40 个字符以内，不以句号结尾，例如“研究习惯养成文章”或“将 Teams 聊天保存到备忘录”。用于会话列表名称。必须重新概括出便于浏览的名称，不得直接截断意图句。",
        },
        intent: { type: "string", description: "用一句话说明用户的整体目标。" },
        intentConfidence: { type: "string", enum: ["high", "medium", "low"] },
        intentRationale: { type: "string", description: "用 1～2 句话说明判断意图的证据，以面向用户的过去时叙述，例如“打开了博客，复制了一段内容，然后在 Google 搜索”。避免第三人称。" },
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "保持稳定的短 ID，例如 \"s1\"。" },
              title: {
                type: "string",
                description: browser
                  ? "概括已发生的浏览器操作，例如“打开了账单查询页”。"
                  : "简短概括用户做了什么，以面向用户的过去时叙述，例如“打开了 Teams 活动链接”“在 Google 搜索了该段内容”。不得使用命令语气或第三人称。",
              },
              detail: {
                type: "string",
                description: browser
                  ? "说明操作涉及的页面或控件，以及实际观察到的反馈。"
                  : "用 1～3 句话说明发生了什么及其作用。以面向用户的过去时叙述，使用已完成动作开头，例如“打开了 Copilot Studio 技术指南”。不得使用“该用户……”“用户当时……”等第三人称或现在时。",
              },
              startMs: { type: "number", description: "步骤起始时间（atMs）。" },
              endMs: { type: "number", description: "步骤结束时间（atMs）。" },
              ...(!browser && { apps: { type: "array", items: { type: "string" } } }),
              evidence: { type: "array", items: { type: "string" } },
              confidence: { type: "string", enum: ["high", "medium", "low"] },
            },
            required: ["id", "title", "detail"],
            additionalProperties: false,
          },
        },
      },
      required: ["title", "intent", "steps"],
      additionalProperties: false,
    },
    handler: (raw) => {
      const parsed = AnalysisSubmissionSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          textResultForLlm:
            "submit_analysis 已拒绝：提交内容不符合结构要求。请修正以下问题后重新调用：\n" +
            parsed.error.issues.map((i) => `- ${i.path.join(".") || "（根节点）"}: ${i.message}`).join("\n"),
          resultType: "failure",
        };
      }
      progress("已收到分析草稿。");
      onSubmit(parsed.data);
      return "分析结果已记录，可以停止。";
    },
  };

  return adaptLocalTools([
    ...(!browser ? [getTimeline] : []),
    getEvents,
    ...(!browser ? [listTerminalCommandsTool, searchTerminalOutputTool] : []),
    listFrames,
    getFrames,
    submitAnalysis,
  ]);
}
