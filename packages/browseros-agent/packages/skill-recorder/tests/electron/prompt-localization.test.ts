/** 检查中文说明覆盖真实工具定义，并验证工具协议及结构化提交没有被翻译破坏。 */
import assert from "node:assert/strict";
import test from "node:test";

import type { AiTool } from "../../electron/ai/types";

import { AnalysisSubmissionSchema, toAnalysis, type AnalysisSubmission } from "../../common/analysis";
import { createReadTools } from "../../electron/builders/read-tools";
import { DESCRIBER_INSTRUCTIONS } from "../../electron/describer/instructions";
import { createDescriberTools } from "../../electron/describer/tools";
import { SKILL_BUILDER_INSTRUCTIONS } from "../../electron/skillbuilder/instructions";
import { createSkillBuilderTools } from "../../electron/skillbuilder/tools";

/** 递归检查嵌套参数说明，确保数组项和辅助时间结构也已使用中文。 */
function assertChineseDescriptions(value: unknown): void {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "description" && typeof child === "string") {
      assert.match(child, /[\u3400-\u9fff]/, `说明仍未翻译：${child}`);
    } else {
      assertChineseDescriptions(child);
    }
  }
}

/** 构造真实工具定义，不请求模型或读取用户的录制内容。 */
function analysisTools(onSubmit: (submission: AnalysisSubmission) => void = () => undefined): AiTool[] {
  return createDescriberTools({
    sessionDir: "/unused-prompt-test",
    startedAt: 0,
    extractor: null,
    redaction: { current: null },
    onSubmit,
  });
}

test("中文工具说明覆盖分析和通用技能生成的全部参数层级", () => {
  const analysis = toAnalysis(
    "prompt-test", 1, AnalysisSubmissionSchema.parse({ intent: "检查工具定义" }), [],
  );
  const readTools = createReadTools({ sessionDir: "/unused-prompt-test", analysis });
  const skills = createSkillBuilderTools({
    architecture: "agent-skill", onPlan: () => undefined, onSubmit: () => undefined,
  });
  assert.deepEqual(analysisTools().map((tool) => tool.name), [
    "get_timeline", "get_events", "list_terminal_commands", "search_terminal_output",
    "list_frames", "get_frames", "submit_analysis",
  ]);
  assert.deepEqual([...readTools, ...skills].map((tool) => tool.name), [
    "get_analysis", "get_timeline", "propose_plan", "submit_skill",
  ]);
  for (const tool of [...analysisTools(), ...readTools, ...skills]) {
    assertChineseDescriptions(tool);
  }
});

test("系统提示保留工具签名、固定值占位符和协议枚举值", () => {
  assert.ok(DESCRIBER_INSTRUCTIONS.includes("get_frames({ fromMs, toMs, fps?, crop?, reason? })"));
  assert.ok(DESCRIBER_INSTRUCTIONS.includes('"high" | "medium" | "low"'));
  assert.ok(SKILL_BUILDER_INSTRUCTIONS.includes("{{id}}"));
  assert.ok(SKILL_BUILDER_INSTRUCTIONS.includes("propose_plan"));
  assert.ok(SKILL_BUILDER_INSTRUCTIONS.includes("submit_skill"));
});

test("中文说明下仍按原字段提交分析，中文字段别名会被拒绝", async () => {
  const submissions: AnalysisSubmission[] = [];
  const tool = analysisTools((submission) => submissions.push(submission))
    .find((candidate) => candidate.name === "submit_analysis")!;
  const handler = tool.handler;
  assert.ok(handler);
  const context = { signal: new AbortController().signal };
  await handler({
    title: "测试任务", intent: "核对中文工具协议", intentConfidence: "high",
    steps: [{ id: "s1", title: "读取了时间线", detail: "取得了录制中的操作证据。" }],
  }, context);
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].intentConfidence, "high");
  const rejected = await handler({ 标题: "错误字段", 意图: "错误字段", 步骤: [] }, context);
  assert.equal(typeof rejected, "object");
  assert.equal(rejected.failed, true);
  assert.equal(submissions.length, 1);
});
