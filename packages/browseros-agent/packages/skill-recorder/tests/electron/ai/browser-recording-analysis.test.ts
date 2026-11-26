import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createAnalysisFixture } from "../../../electron/ai/analysis-fixture";
import { validateAiConfig } from "../../../electron/ai/config-validation";
import type { AiResponse } from "../../../electron/ai/types";
import { createBrowserRecordingAnalysis } from "../../../electron/browser-recording-analysis";
import { Describer } from "../../../electron/describer/describer";
import { readGeneratedAutomationTask, saveGeneratedAutomationTask } from "../../../electron/generated-automation-task";
import { replayPythonSource } from "../../../electron/recorder/replay-package";
import { SensitiveModelManager } from "../../../electron/sensitive/model-manager";
import { SkillBuilder } from "../../../electron/skillbuilder/builder";

function tool(name: string, input: unknown): AiResponse {
  return {
    message: { role: "assistant", content: null, toolCalls: [{ id: name, name, arguments: JSON.stringify(input) }] },
    finishReason: "tool_calls",
  };
}

test("浏览器录制用于生成脱敏的 SKILL.md，结果可重新加载且不依赖回放脚本", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "browser-recording-analysis-"));
  const previousRoot = process.env.SKILL_RECORDER_SESSIONS_DIR;
  process.env.SKILL_RECORDER_SESSIONS_DIR = root;
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.SKILL_RECORDER_SESSIONS_DIR;
    else process.env.SKILL_RECORDER_SESSIONS_DIR = previousRoot;
    await rm(root, { recursive: true, force: true });
  });
  const sessionId = "browser-test";
  const folder = await createAnalysisFixture(root, sessionId);
  await writeFile(path.join(folder, "events.jsonl"), JSON.stringify({
    seq: 1, t: 1_000, epoch: 2_000, type: "browser.action", source: "browser",
    payload: { action: "fill", selector: "#account", details: {
      label: "测试账号", input: { kind: "text", value: "person@example.test" },
    } },
  }) + "\n");
  await writeFile(path.join(folder, "replay-events.jsonl"), "malformed replay");

  const config = validateAiConfig({
    schemaVersion: 1, protocol: "openai-chat-completions", baseUrl: "https://model.test/v1",
    apiKey: "test-key", model: "test-model",
  });
  const configSource = { load: async () => ({ config, version: "test", source: "synthetic" }) };
  let analysisTurns = 0;
  const describer = new Describer(() => undefined, {
    configSource,
    providerFactory: () => ({
      complete: async (request) => {
        const messages = JSON.stringify(request.messages);
        if (++analysisTurns === 1) {
          assert.match(messages, /browser\.action/);
          return tool("get_events", { types: ["browser.action"] });
        }
        assert.match(messages, /#account/);
        assert.doesNotMatch(messages, /person@example\.test/);
        return tool("submit_analysis", {
          title: "填写账号", intent: "填写测试表单", steps: [
            { id: "s1", title: "填写了测试账号", detail: "在账号字段输入了测试账号。" },
          ],
        });
      },
    }),
  });
  let buildTurns = 0;
  const builder = new SkillBuilder(() => undefined, {
    configSource,
    providerFactory: () => ({
      complete: async (request) => {
        buildTurns++;
        if (request.tools?.some(({ name }) => name === "submit_skill")) {
          return tool("submit_skill", { name: "fill-account", description: "填写测试账号", body: "## 填写表单\n接收用户提供的账号并填写表单。"});
        }
        return tool("propose_plan", {
          name: "fill-account", title: "填写表单", description: "填写测试账号",
          steps: [{ kind: "action", title: "填写账号", text: "填写用户提供的账号。", tools: [] }],
        });
      },
    }),
  });
  const protection = new SensitiveModelManager(() => undefined, {
    modelDirectory: path.join(root, "no-models"), settingsDirectory: root,
  });
  t.after(async () => {
    await describer.dispose();
    await builder.dispose();
    await protection.dispose();
  });
  const command = createBrowserRecordingAnalysis(describer, builder, protection);
  assert.deepEqual(command({ sessionId, action: "status" }), { phase: "idle" });
  assert.deepEqual(command({ sessionId, action: "start" }), { phase: "analyzing" });
  assert.deepEqual(command({ sessionId, action: "start" }), { phase: "analyzing" });
  let status = command({ sessionId, action: "status" });
  for (let i = 0; i < 150 && (status.phase === "analyzing" || status.phase === "building"); i++) {
    await delay(25);
    status = command({ sessionId, action: "status" });
  }
  assert.equal(status.phase, "ready", JSON.stringify(status));
  assert.match(status.markdown, /接收用户提供的账号并填写表单/);
  assert.equal(await readFile(path.join(folder, "generated", "SKILL.md"), "utf8"), status.markdown);
  assert.equal(status.replayAvailable, false);
  assert.match(status.replayError ?? "", /无法生成有效的回放脚本/);
  assert.equal(existsSync(path.join(folder, "generated", "scripts")), false);
  assert.equal(existsSync(path.join(folder, "skill.json")), false);
  const restored = createBrowserRecordingAnalysis(describer, builder, protection);
  assert.deepEqual(restored({ sessionId, action: "status" }), status);
  assert.equal(analysisTurns, 2);
  assert.equal(buildTurns, 2);
});

test("普通录制仅有文档，已有文档与有效采集标记迁移为同一回放包", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "generated-automation-task-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const markdown = "---\nname: task-fixture\ndescription: test\n---\n\n# 示例";
  const docs = await createAnalysisFixture(root, "plain-recording");
  saveGeneratedAutomationTask(docs, markdown);
  const plain = readGeneratedAutomationTask(docs);
  assert.equal(plain?.markdown, markdown);
  assert.equal(plain?.replayAvailable, false);
  assert.equal(plain?.replayError, undefined);
  assert.equal(existsSync(path.join(docs, "generated", "scripts")), false);

  const capture = await createAnalysisFixture(root, "list-recording");
  await writeFile(path.join(capture, "SKILL.md"), markdown);
  const url = "https://example.test/";
  const events = [
    { action: "mark", kind: "list", tab: 1, url, list: { root: "#table", row: "tr" } },
    { action: "click", selector: "a", tab: 1, url, list: { root: "#table", row: "tr", open: "a" } },
    { action: "mark", kind: "detail", tab: 1, url },
  ];
  await writeFile(path.join(capture, "replay-events.jsonl"), events.map((event) => JSON.stringify(event)).join("\n"));
  const task = readGeneratedAutomationTask(capture);
  assert.ok(task?.replayAvailable);
  assert.match(task.markdown, /run_automation_replay/);
  assert.deepEqual(JSON.parse(await readFile(path.join(task.directory, "scripts", "replay.json"), "utf8")), { version: 1, events });
  assert.equal(await readFile(path.join(task.directory, "scripts", "replay.py"), "utf8"), replayPythonSource());
  assert.equal(await readFile(path.join(capture, "SKILL.md"), "utf8"), markdown);
  assert.deepEqual(readGeneratedAutomationTask(capture), task);
});
