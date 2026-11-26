import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ReplayPlan } from "../../shared/src/schemas/recorded-replay";
import { readReplayPlan, replayMarkdown, replayPythonSource } from "./recorder/replay-package";

// 旧产物使用通用代理模板。浏览器版本从原始录制重新生成并独立发布。
const GENERATED_DIRECTORY = "generated-browseros";

const manifestSchema = z.object({
  replayAvailable: z.boolean(),
  replayError: z.string().optional(),
});

type AutomationReplay = { replay?: ReplayPlan; replayError?: string };

export function resolveAutomationReplay(sessionDirectory: string): AutomationReplay {
  try {
    return { replay: readReplayPlan(sessionDirectory) };
  } catch (error) {
    const replayError = error instanceof Error && /^(批量回放|标记列表)/.test(error.message)
      ? error.message
      : "录制标记无法生成有效的回放脚本。";
    return { replayError };
  }
}

/** 发布完整目录后才让任务详情和执行入口看到这一版本。 */
export function saveGeneratedAutomationTask(
  sessionDirectory: string,
  markdown: string,
  { replay, replayError }: AutomationReplay = resolveAutomationReplay(sessionDirectory),
): void {
  const directory = path.join(sessionDirectory, GENERATED_DIRECTORY);
  if (existsSync(directory)) return;
  const temp = mkdtempSync(path.join(sessionDirectory, ".generated-"));
  try {
    if (replay) {
      const scripts = path.join(temp, "scripts");
      mkdirSync(scripts);
      writeFileSync(path.join(scripts, "replay.py"), replayPythonSource(), "utf8");
      writeFileSync(path.join(scripts, "replay.json"), JSON.stringify(replay, null, 2), "utf8");
    }
    writeFileSync(path.join(temp, "SKILL.md"), replayMarkdown(markdown, replay, "automation-task"), "utf8");
    writeFileSync(path.join(temp, "manifest.json"), JSON.stringify({
      replayAvailable: Boolean(replay), replayError,
    }), "utf8");
    try {
      renameSync(temp, directory);
    } catch (error) {
      if (!existsSync(directory)) throw error;
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function readGeneratedAutomationTask(sessionDirectory: string) {
  const directory = path.join(sessionDirectory, GENERATED_DIRECTORY);
  if (!existsSync(directory)) return undefined;
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8")));
  const markdown = readFileSync(path.join(directory, "SKILL.md"), "utf8");
  return { directory, markdown, ...manifest };
}
