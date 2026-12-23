/** 录制步骤与语言模型分开生成，保证审阅内容引用的是实际录到的脚本参数。 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ReplayPlan, replayPlanSchema } from "../../../shared/src/schemas/recorded-replay";

export function readReplayPlan(directory: string): ReplayPlan | undefined {
  const file = path.join(directory, "replay-events.jsonl");
  if (!existsSync(file)) return;
  const events = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const plan = replayPlanSchema.parse({ version: 1, events });
  const list = plan.events.findIndex((event) => event.action === "mark" && event.kind === "list");
  const listMark = plan.events[list];
  if (listMark?.action === "mark" && !listMark.list) {
    throw new Error("标记列表未识别到可回放的列表行。");
  }
  const details = plan.events.flatMap((event, index) => event.action === "mark" && event.kind === "detail" ? [index] : []);
  if (list >= 0 && (details[0] ?? Infinity) < list) throw new Error("批量回放请先标记列表，再标记详情。");
  if (list >= 0 && details.length &&
      !plan.events.slice(list + 1, details[0]).some((event) =>
        event.action === "click" && event.list?.open && event.frame === listMark.frame && event.tab === listMark.tab)) {
    throw new Error("标记列表后需要从列表点击打开一条示例记录，再标记详情。");
  }
  return { ...plan, events: plan.events.slice(0, (details.at(-1) ?? list) + 1) };
}

export function replayPythonSource(): string {
  const directory = path.dirname(fileURLToPath(import.meta.url));
  return readFileSync(path.join(directory, "replay.py"), "utf8");
}

export function replayMarkdown(markdown: string, plan?: ReplayPlan, target: "skill" | "automation-task" = "skill"): string {
  if (!plan) return markdown;
  const note = [
    target === "skill" ? "## 回放脚本" : "## 回放文件",
    "",
    target === "skill"
      ? "先使用 load_skill 加载本技能，再调用 run_recorded_replay 并传入本技能的实际 id。该工具运行本技能的 scripts/replay.py，返回本次生成的 JSON 路径。"
      : "录制生成的回放文件为 `scripts/replay.json` 和 `scripts/replay.py`。",
    `需要填写的值在回放前由用户配置到${target === "skill" ? "技能" : "任务产物"}目录的 inputs.json，使用 input_1、input_2 等键。账号密码请在本机配置，不要通过聊天传递或回显。脚本输出写到 runs 子目录。`,
    "",
  ];
  let input = 0;
  for (const event of plan.events) {
    if (event.action === "fill") note.push("- input_" + ++input + " 对应控件 " + event.selector + "。");
  }
  return markdown.trimEnd() + "\n\n" + note.join("\n") + "\n";
}
