/** 验证通用技能的阶段权限、配置重建及审阅后原样导出。 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { AnalysisSchema } from "../../../common/analysis";
import { SkillPlanSchema } from "../../../common/skill";
import type { SkillBuildInput } from "../../../common/ipc";
import type { BuilderDependencies } from "../../../electron/builders/agent-builder";
import { SkillBuilder } from "../../../electron/skillbuilder/builder";
import { createAnalysisFixture } from "../../../electron/ai/analysis-fixture";
import { AiError } from "../../../electron/ai/errors";
import { validateAiConfig } from "../../../electron/ai/config-validation";
import type { AiRequest, AiResponse } from "../../../electron/ai/types";

const id = "synthetic-analysis";
const plan = SkillPlanSchema.parse({
  architecture: "agent-skill", name: "reviewed-skill", title: "验证方案", description: "查看编号时使用",
  values: [{ id: "repo", name: "仓库", value: "example/repository" }], allowedTools: ["Bash(curl *)"],
  steps: [{ kind: "calculation", title: "查看编号", text: "列出 {{repo}} 中的问题。", tools: ["bash"] }],
});
const { architecture: _architecture, ...proposal } = plan;
const submission = { name: "reviewed-skill", description: "查看编号时使用", body: "读取 {{repo}} 中的问题。", allowedTools: ["Bash(curl *)"] };
const response = (name: string, value: unknown): AiResponse => ({
  message: { role: "assistant", content: null, toolCalls: [{ id: "call", name, arguments: JSON.stringify(value) }] }, finishReason: "tool_calls",
});

/** 即使旧客户端绕过界面传入已删除目标，也必须在读取配置和请求模型前拒绝。 */
test("生成器拒绝旧平台输入，不创建模型会话", async () => {
  let connected = false;
  const builder = new SkillBuilder(() => undefined, {
    providerFactory: () => {
      connected = true;
      throw new Error("不得连接模型");
    },
  });
  try {
    for (const removed of ["scout", "cowork", "copilot-studio"]) {
      await assert.rejects(builder.build({
        sessionId: id,
        architecture: removed as SkillBuildInput["architecture"],
      }), /isn't available/);
    }
    assert.equal(connected, false);
  } finally {
    await builder.dispose();
  }
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-builder-test-"));
  const previous = { sessions: process.env.SKILL_RECORDER_SESSIONS_DIR };
  process.env.SKILL_RECORDER_SESSIONS_DIR = root;
  t.after(async () => {
    if (previous.sessions === undefined) delete process.env.SKILL_RECORDER_SESSIONS_DIR;
    else process.env.SKILL_RECORDER_SESSIONS_DIR = previous.sessions;
    await rm(root, { recursive: true, force: true });
  });
  const dir = await createAnalysisFixture(root);
  const analysis = AnalysisSchema.parse({ version: 1, sessionId: id, revision: 1, createdAt: 1, intent: "查看编号", intentConfidence: "high", intentRationale: "合成证据", steps: [] });
  writeFileSync(path.join(dir, "analysis.json"), JSON.stringify(analysis));
  const state = { version: "one", invalid: false, sessions: 0, requests: [] as AiRequest[] };
  const config = validateAiConfig({ schemaVersion: 1, protocol: "openai-chat-completions", baseUrl: "https://generic.test/v1", model: "generic-model", apiKey: "test-key" });
  const dependencies: BuilderDependencies = {
    configSource: { load: async () => {
      if (state.invalid) throw new AiError("CONFIG_INVALID", "测试配置无效");
      return { config, version: state.version, source: "synthetic" };
    } },
    providerFactory: () => {
      state.sessions++;
      return { complete: async (request) => {
        state.requests.push(request);
        if (request.tools?.some((tool) => tool.name === "submit_skill")) return response("submit_skill", submission);
        if (request.tools?.some((tool) => tool.name === "propose_plan")) return response("propose_plan", proposal);
        throw new Error("Unexpected tool phase");
      } };
    },
  };
  return { root, dir, state, dependencies, analysis };
}

test("配置变化重建技能会话，已审阅预览在配置不可用时仍原样导出", async (t) => {
  const f = await fixture(t);
  const builder = new SkillBuilder(() => undefined, f.dependencies);
  t.after(() => builder.dispose());
  await builder.build({ sessionId: id, architecture: "agent-skill" });
  assert.doesNotMatch(f.state.requests[0].messages[0].content as string, /Scout|Cowork|workiq_/);
  await builder.build({ sessionId: id, architecture: "agent-skill", feedback: "精简描述" });
  assert.equal(f.state.sessions, 1);
  f.state.version = "two";
  await builder.build({ sessionId: id, architecture: "agent-skill", feedback: "保留步骤" });
  assert.equal(f.state.sessions, 2);
  const preview = await builder.prepare(id, plan);
  const turns = f.state.requests.length;
  f.state.invalid = true;
  const placed = await builder.create(id, plan, { kind: "export", dir: path.join(f.root, "skills") }, preview.id);
  assert.ok(placed);
  assert.equal(readFileSync(placed.path, "utf8"), preview.markdown);
  assert.equal(f.state.requests.length, turns);
  await assert.rejects(builder.build({ sessionId: id, architecture: "agent-skill" }), { code: "CONFIG_INVALID" });
});

test("方案阶段即使模型请求最终提交也不能执行，纠正后才接受方案", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const requests: AiRequest[] = [];
  f.dependencies.providerFactory = () => ({ complete: async (request) => {
    requests.push(request);
    return ++calls === 1 ? response("submit_skill", submission) : response("propose_plan", proposal);
  } });
  const builder = new SkillBuilder(() => undefined, f.dependencies);
  t.after(() => builder.dispose());
  await builder.build({ sessionId: id, architecture: "agent-skill" });
  // 校验真实发送的系统提示，避免只改能力目录却仍被公共生成提示引导到旧工具。
  const systemPrompt = requests[0].messages.find((message) => message.role === "system")?.content;
  assert.equal(typeof systemPrompt, "string");
  assert.match(systemPrompt as string, /不得依赖 GitHub CLI/);
  assert.doesNotMatch(systemPrompt as string, /Bash\(gh|应优先使用.*GitHub/);
  assert.deepEqual(requests[0].tools?.map((tool) => tool.name), ["get_analysis", "get_timeline", "propose_plan"]);
  assert.match(JSON.stringify(requests[1].messages), /未知工具/);
  assert.equal(existsSync(path.join(f.dir, "skill.json")), false);
});

test("分析内容变化使预览失效，生成期间变化也阻止直接导出", async (t) => {
  const f = await fixture(t);
  const builder = new SkillBuilder(() => undefined, f.dependencies);
  t.after(() => builder.dispose());
  const preview = await builder.prepare(id, plan);
  const change = () => writeFileSync(path.join(f.dir, "analysis.json"), JSON.stringify({ ...f.analysis, revision: 2 }));
  change();
  await assert.rejects(builder.create(id, plan, { kind: "export", dir: f.root }, preview.id), /no longer current/);
  const second = await builder.prepare(id, plan);
  assert.notEqual(second.id, preview.id);
  writeFileSync(path.join(f.dir, "analysis.json"), JSON.stringify(f.analysis));
  f.dependencies.providerFactory = () => ({ complete: async () => { change(); return response("submit_skill", submission); } });
  const direct = new SkillBuilder(() => undefined, f.dependencies);
  t.after(() => direct.dispose());
  await assert.rejects(direct.create(id, plan, { kind: "export", dir: path.join(f.root, "blocked") }), /no longer current/);
  assert.equal(existsSync(path.join(f.root, "blocked")), false);
});
