import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  recordingAnalysisIpcCommandSchema,
  type BrowserSkillCapabilities,
  type RecordingAnalysisCommand,
  type RecordingAnalysisStatus,
} from "../../shared/src/schemas/recorded-replay";
import { BROWSER_SKILL_ARCHITECTURE } from "../common/architecture-registry";
import type { SessionMeta } from "../common/types";
import { aiErrorDiagnostic, redactAiText } from "./ai/errors";
import { Describer, loadPersistedAnalysis } from "./describer/describer";
import { readGeneratedAutomationTask, resolveAutomationReplay, saveGeneratedAutomationTask } from "./generated-automation-task";
import { createLogger } from "./logger";
import { isValidSessionId, sessionDir } from "./recorder/session-store";
import { analyzeRecording } from "./recording-analysis";
import type { SensitiveModelManager } from "./sensitive/model-manager";
import type { SkillBuilder } from "./skillbuilder/builder";

const log = createLogger("BrowserRecordingAnalysis");
const requestSchema = z.object({
  type: z.literal("skill-recorder:analysis-request"),
  id: z.string().uuid(),
  command: recordingAnalysisIpcCommandSchema,
});

type PendingJob = {
  phase: "analyzing" | "building" | "canceling";
  abort: AbortController;
};
type FailedJob = { phase: "failed"; error: string };
type BrowserAnalysisCommand = RecordingAnalysisCommand & { browserCapabilities?: BrowserSkillCapabilities };

function completedSessionDirectory(sessionId: string) {
  if (!isValidSessionId(sessionId)) throw new Error("录制标识无效。");
  const dir = sessionDir(sessionId);
  if (!existsSync(path.join(dir, "session.json"))) throw new Error("找不到本次录制，请重新录制任务。");
  const meta = JSON.parse(readFileSync(path.join(dir, "session.json"), "utf8")) as SessionMeta;
  if (meta?.id !== sessionId || !meta.stoppedAt) throw new Error("请先结束录制再分析。");
  return dir;
}

export function createBrowserRecordingAnalysis(
  describer: Describer,
  builder: SkillBuilder,
  sensitiveModels: SensitiveModelManager,
) {
  const jobs = new Map<string, PendingJob | FailedJob>();

  async function generate(
    sessionId: string,
    directory: string,
    job: PendingJob,
    capabilities: BrowserSkillCapabilities,
  ) {
    try {
      if (loadPersistedAnalysis(sessionId)?.scope !== "browser") {
        await analyzeRecording(describer, sensitiveModels, sessionId, true);
      }
      job.abort.signal.throwIfAborted();
      job.phase = "building";
      const playback = resolveAutomationReplay(directory);
      const tools = playback.replay && capabilities.replay
        ? [...capabilities.tools, capabilities.replay]
        : capabilities.tools;
      const plan = await builder.build({ sessionId, architecture: BROWSER_SKILL_ARCHITECTURE }, tools);
      job.abort.signal.throwIfAborted();
      const markdown = await builder.generateMarkdown(sessionId, plan, tools);
      job.abort.signal.throwIfAborted();
      saveGeneratedAutomationTask(directory, markdown, playback);
      jobs.delete(sessionId);
    } catch (error) {
      if (job.abort.signal.aborted) {
        jobs.delete(sessionId);
        return;
      }
      log.warn("生成录制技能文档失败", { sessionId, ...aiErrorDiagnostic(error) });
      jobs.set(sessionId, {
        phase: "failed",
        error: error instanceof Error ? redactAiText(error.message) : "分析录制失败，请重试。",
      });
    }
  }

  return ({ sessionId, action, browserCapabilities }: BrowserAnalysisCommand): RecordingAnalysisStatus => {
    const directory = completedSessionDirectory(sessionId);
    const job = jobs.get(sessionId);
    if (job && job.phase !== "failed") {
      if (action === "cancel" && job.phase !== "canceling") {
        job.phase = "canceling";
        job.abort.abort();
        void describer.cancel(sessionId);
        void builder.cancel(sessionId);
      }
      return { phase: job.phase };
    }
    const generated = readGeneratedAutomationTask(directory);
    if (generated) {
      const { markdown, replayAvailable, replayError } = generated;
      return { phase: "ready", markdown, replayAvailable, replayError };
    }
    if (action !== "start") return job ?? { phase: "idle" };
    if (!browserCapabilities?.tools.length) {
      throw new Error("未收到当前浏览器的工具能力，请更新并重启本地服务。");
    }
    if (!existsSync(path.join(directory, "bundle.json"))) {
      throw new Error("录制结果尚未处理完成，请稍后重试。");
    }
    if (describer.isAnalyzing(sessionId) || builder.isBuilding(sessionId)) {
      throw new Error("本次录制正在分析，请稍后重试。");
    }
    const pending: PendingJob = { phase: "analyzing", abort: new AbortController() };
    jobs.set(sessionId, pending);
    void generate(sessionId, directory, pending, browserCapabilities);
    return { phase: pending.phase };
  };
}

export function registerBrowserRecordingAnalysis(
  describer: Describer,
  builder: SkillBuilder,
  sensitiveModels: SensitiveModelManager,
): void {
  if (!process.send) return;
  const command = createBrowserRecordingAnalysis(describer, builder, sensitiveModels);
  process.on("message", (message: unknown) => {
    const request = requestSchema.safeParse(message);
    if (!request.success || !process.connected) return;
    const { id, command: input } = request.data;
    let result;
    try {
      if (input.action === "artifact") {
        const generated = readGeneratedAutomationTask(completedSessionDirectory(input.sessionId));
        if (!generated) throw new Error("请先在任务详情生成浏览器自动化任务说明。");
        const { directory, replayAvailable } = generated;
        result = { ok: true, artifact: { directory, replayAvailable } };
      } else {
        result = { ok: true, status: command({ ...input, action: input.action }) };
      }
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? redactAiText(error.message) : "无法读取录制分析。" };
    }
    process.send?.({ type: "skill-recorder:analysis-response", id, result }, () => undefined);
  });
}
