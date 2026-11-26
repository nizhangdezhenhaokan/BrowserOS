import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserSkillCapabilities } from "../../../../shared/src/schemas/recorded-replay";
import { AnalysisSubmissionSchema, toAnalysis } from "../../../common/analysis";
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

const browserCapabilities: BrowserSkillCapabilities = {
  tools: [
    { name: "tabs", description: "列出可用页面", inputSchema: { type: "object" } },
    { name: "navigate", description: "打开入口网址", inputSchema: { type: "object" } },
    { name: "snapshot", description: "读取页面快照", inputSchema: { type: "object" } },
    { name: "history", description: "查找可恢复的入口网址", inputSchema: {
      type: "object", properties: { maxResults: { type: "integer" } },
    } },
  ],
  replay: { name: "run_automation_replay", description: "执行本次录制回放", inputSchema: { type: "object" } },
};

test("从旧录制重新生成浏览器技能时，只使用网页提示词、工具和证据", async (t) => {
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
  const previousDocument = "---\nname: old-task\ndescription: 通用代理技能\nallowed-tools:\n  - Bash(curl *)\n---\n";
  await mkdir(path.join(folder, "generated"));
  await writeFile(path.join(folder, "generated", "SKILL.md"), previousDocument);
  await writeFile(path.join(folder, "generated", "manifest.json"), '{"replayAvailable":false}');
  const legacyAnalysis = toAnalysis(sessionId, 1, AnalysisSubmissionSchema.parse({
    title: "旧分析", intent: "LEGACY-DESKTOP-ANALYSIS", steps: [],
  }), []);
  await writeFile(path.join(folder, "analysis.json"), JSON.stringify(legacyAnalysis));
  const events = [
    { seq: 1, t: 500, epoch: 1_500, type: "browser.action", source: "browser",
      payload: { action: "navigate", url: "https://example.test/login", initial: true } },
    { seq: 2, t: 750, epoch: 1_750, type: "terminal.command", source: "terminal",
      payload: { command: "DESKTOP-EVIDENCE" } },
    { seq: 3, t: 900, epoch: 1_900, type: "browser.action", source: "browser",
      payload: { action: "hover", selector: "#ignored-hover" } },
    { seq: 4, t: 1_000, epoch: 2_000, type: "browser.action", source: "browser",
      payload: { action: "fill", selector: "#account", details: {
        label: "测试账号", input: { kind: "text", value: "person@example.test" },
      } } },
  ];
  await writeFile(path.join(folder, "events.jsonl"), events.map((event) => JSON.stringify(event)).join("\n") + "\n");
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
        assert.deepEqual(request.tools?.map(({ name }) => name), [
          "get_events", "list_frames", "get_frames", "submit_analysis",
        ]);
        assert.doesNotMatch(JSON.stringify(request.tools), /终端|剪贴板|操作系统/);
        assert.match(messages, /网页操作录制分析器/);
        assert.doesNotMatch(messages, /get_timeline|终端|操作系统|LEGACY-DESKTOP-ANALYSIS/);
        if (++analysisTurns === 1) {
          return tool("get_events", {});
        }
        assert.match(messages, /example\.test\/login/);
        assert.match(messages, /#account/);
        assert.doesNotMatch(messages, /person@example\.test|DESKTOP-EVIDENCE|ignored-hover/);
        return tool("submit_analysis", {
          title: "填写账号", intent: "填写测试表单", steps: [
            { id: "s1", title: "填写了测试账号", detail: "在账号字段输入了测试账号。",
              evidence: ["https://example.test/login", "#account"] },
          ],
        });
      },
    }),
  });
  let buildTurns = 0;
  let triedInvalidPlan = false;
  let triedInvalidSubmission = false;
  const builder = new SkillBuilder(() => undefined, {
    configSource,
    providerFactory: () => ({
      complete: async (request) => {
        buildTurns++;
        const system = request.messages.find(({ role }) => role === "system")?.content;
        assert.ok(typeof system === "string");
        assert.match(system, /# 目标：BrowserOS 浏览器智能体/);
        assert.match(system, /# 角色：BrowserOS 网页技能构建器/);
        assert.match(system, /告知用户在哪个标签页完成相应操作/);
        assert.match(system, /当前 BrowserOS 智能体工具/);
        assert.match(system, /history：查找可恢复的入口网址/);
        assert.match(system, /"maxResults":\{"type":"integer"\}/);
        assert.doesNotMatch(system, /run_automation_replay/);
        assert.doesNotMatch(system, /终端|操作系统|Shell|Bash|curl|get_timeline|文件路径/);
        assert.match(JSON.stringify(request.tools), /"enum":\["tabs","navigate","snapshot","history"\]/);
        assert.doesNotMatch(JSON.stringify(request.tools), /终端|操作系统|Shell|Bash|curl|get_timeline|文件路径/);
        if (buildTurns === 1) return tool("get_analysis", {});
        const messages = JSON.stringify(request.messages);
        assert.match(messages, /example\.test\/login/);
        assert.doesNotMatch(messages, /LEGACY-DESKTOP-ANALYSIS|DESKTOP-EVIDENCE|Color Viewer/);
        if (request.tools?.some(({ name }) => name === "submit_skill")) {
          assert.deepEqual(request.tools.map(({ name }) => name), ["get_analysis", "submit_skill"]);
          const submission = {
            name: "login-to-test-site", description: "登录测试网站",
            body: "## 执行步骤\n用 snapshot 查看登录页，等待用户在该标签页完成认证，然后确认已登录。",
          };
          if (!triedInvalidSubmission) {
            triedInvalidSubmission = true;
            return tool("submit_skill", { ...submission, allowedTools: ["Bash(curl *)"] });
          }
          assert.match(JSON.stringify(request.messages), /工具参数不符合结构要求.+allowedTools/);
          return tool("submit_skill", { ...submission, allowedTools: ["tabs", "navigate", "snapshot", "history"] });
        }
        assert.deepEqual(request.tools?.map(({ name }) => name), ["get_analysis", "propose_plan"]);
        if (!triedInvalidPlan) {
          triedInvalidPlan = true;
          return tool("propose_plan", {
            name: "login-to-test-site", title: "登录测试网站", description: "登录测试网站",
            steps: [{ kind: "action", title: "登录", text: "构造登录请求。", tools: ["Bash"] }],
          });
        }
        assert.match(JSON.stringify(request.messages), /工具参数不符合结构要求.+steps\.0\.tools/);
        return tool("propose_plan", {
          name: "login-to-test-site", title: "登录测试网站", description: "登录测试网站",
          steps: [{ kind: "action", title: "登录", text: "打开网页并确认登录状态。", tools: ["history", "tabs", "navigate", "snapshot"] }],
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
  assert.throws(() => command({ sessionId, action: "start" }), /未收到当前浏览器的工具能力/);
  assert.deepEqual(command({ sessionId, action: "start", browserCapabilities }), { phase: "analyzing" });
  assert.deepEqual(command({ sessionId, action: "start" }), { phase: "analyzing" });
  let status = command({ sessionId, action: "status" });
  for (let i = 0; i < 150 && (status.phase === "analyzing" || status.phase === "building"); i++) {
    await delay(25);
    status = command({ sessionId, action: "status" });
  }
  assert.equal(status.phase, "ready", JSON.stringify(status));
  assert.match(status.markdown, /等待用户在该标签页完成认证/);
  assert.match(status.markdown, /allowed-tools:\n  - tabs\n  - navigate\n  - snapshot\n  - history/);
  assert.doesNotMatch(status.markdown, /Bash|curl|person@example\.test/);
  const artifact = readGeneratedAutomationTask(folder);
  assert.ok(artifact);
  assert.equal(await readFile(path.join(artifact.directory, "SKILL.md"), "utf8"), status.markdown);
  assert.equal(await readFile(path.join(folder, "generated", "SKILL.md"), "utf8"), previousDocument);
  const browserAnalysis = JSON.parse(await readFile(path.join(folder, "analysis.json"), "utf8"));
  assert.equal(browserAnalysis.scope, "browser");
  assert.equal(browserAnalysis.revision, 2);
  assert.equal(status.replayAvailable, false);
  assert.match(status.replayError ?? "", /无法生成有效的回放脚本/);
  assert.equal(existsSync(path.join(artifact.directory, "scripts")), false);
  assert.equal(existsSync(path.join(folder, "skill.json")), false);
  const restored = createBrowserRecordingAnalysis(describer, builder, protection);
  assert.deepEqual(restored({ sessionId, action: "status" }), status);
  assert.equal(analysisTurns, 2);
  assert.equal(buildTurns, 5);
});

test("浏览器任务按录制标记打包回放脚本并保留旧文档", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "generated-automation-task-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const markdown = "---\nname: task-fixture\ndescription: test\n---\n\n# 示例";
  const docs = await createAnalysisFixture(root, "plain-recording");
  saveGeneratedAutomationTask(docs, markdown);
  const plain = readGeneratedAutomationTask(docs);
  assert.equal(plain?.markdown, markdown);
  assert.equal(plain?.replayAvailable, false);
  assert.equal(plain?.replayError, undefined);
  assert.equal(existsSync(path.join(plain.directory, "scripts")), false);

  const capture = await createAnalysisFixture(root, "list-recording");
  await writeFile(path.join(capture, "SKILL.md"), markdown);
  const url = "https://example.test/";
  const events = [
    { action: "mark", kind: "list", tab: 1, url, list: { root: "#table", row: "tr" } },
    { action: "click", selector: "a", tab: 1, url, list: { root: "#table", row: "tr", open: "a" } },
    { action: "mark", kind: "detail", tab: 1, url },
  ];
  await writeFile(path.join(capture, "replay-events.jsonl"), events.map((event) => JSON.stringify(event)).join("\n"));
  assert.equal(readGeneratedAutomationTask(capture), undefined);
  saveGeneratedAutomationTask(capture, markdown);
  const task = readGeneratedAutomationTask(capture);
  assert.ok(task?.replayAvailable);
  assert.match(task.markdown, /run_automation_replay/);
  assert.deepEqual(JSON.parse(await readFile(path.join(task.directory, "scripts", "replay.json"), "utf8")), { version: 1, events });
  assert.equal(await readFile(path.join(task.directory, "scripts", "replay.py"), "utf8"), replayPythonSource());
  assert.equal(await readFile(path.join(capture, "SKILL.md"), "utf8"), markdown);
  assert.deepEqual(readGeneratedAutomationTask(capture), task);
});
