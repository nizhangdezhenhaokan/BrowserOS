import assert from "node:assert/strict";
import test from "node:test";

import { planToolLabel } from "../../common/plan-tools";
import { PlanStepSchema } from "../../common/skill";

test("PlanStepSchema migrates a legacy tool string", () => {
  const step = PlanStepSchema.parse({
    kind: "calculation",
    title: "Find projects",
    text: "Find matching project folders.",
    tool: "glob",
  });

  assert.deepEqual(step.tools, ["glob"]);
  assert.equal("tool" in step, false);
});

test("PlanStepSchema preserves ordered tools and removes duplicates", () => {
  const step = PlanStepSchema.parse({
    kind: "action",
    title: "整理本地文件",
    text: "查找文件，读取内容并写入汇总。",
    tools: [
      "Glob",
      "Read",
      "Write",
      "Read",
    ],
  });

  assert.deepEqual(step.tools, [
    "Glob",
    "Read",
    "Write",
  ]);
});

test("planToolLabel explains implementation-oriented runtime identifiers", () => {
  assert.equal(planToolLabel("Glob"), "查找路径");
  assert.equal(planToolLabel("Bash"), "执行命令");
  assert.equal(planToolLabel("custom_process"), "custom process");
});
