import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { validateAiConfig } from "../../../electron/ai/config-validation";

import { AnalysisSchema } from "../../../common/analysis";
import type { SkillBuildProgress } from "../../../common/ipc";
import { renderSkillMarkdown, SkillPlanSchema, type SkillPlan } from "../../../common/skill";
import { loadPersistedSkill, SkillBuilder } from "../../../electron/skillbuilder/builder";

const sessionId = "preview-test";
const plan = SkillPlanSchema.parse({
  architecture: "agent-skill",
  name: "reviewed-skill",
  title: "Reviewed skill",
  description: "A skill to review.",
  allowedTools: ["Bash(curl *)"],
  values: [{ id: "repo", name: "Repository", value: "example/repository" }],
  steps: [{ kind: "calculation", title: "List issues", text: "List issues for {{repo}}.", tools: ["bash"] }],
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture(
  t: TestContext,
  options: { beforeTurn?: () => Promise<void>; beforeSession?: () => Promise<void> } = {},
) {
  const root = mkdtempSync(path.join(os.tmpdir(), "skill-preview-"));
  const sessions = path.join(root, "sessions");
  const skills = path.join(root, "skills");
  const priorSessions = process.env.SKILL_RECORDER_SESSIONS_DIR;
  process.env.SKILL_RECORDER_SESSIONS_DIR = sessions;
  const progress: SkillBuildProgress[] = [];
  const counts = { turns: 0, sessions: 0, aborts: 0 };
  const config = validateAiConfig({
    schemaVersion: 1, protocol: "openai-chat-completions", baseUrl: "https://model.test/v1",
    apiKey: "synthetic-key", model: "generic-model",
  });
  const builder = new SkillBuilder((event) => progress.push(event), {
    configSource: { load: async () => ({ config, version: "test", source: "synthetic" }) },
    providerFactory: async () => {
      counts.sessions++;
      await options.beforeSession?.();
      return { complete: async (request) => {
        counts.turns++;
        await options.beforeTurn?.();
        const toolName = request.tools?.some((tool) => tool.name === "submit_skill") ? "submit_skill" : "propose_plan";
        const { architecture: _architecture, ...proposal } = plan;
        const payload = toolName === "submit_skill"
          ? { name: "model-name", description: "Model description", allowedTools: ["Bash(curl *)"], body: "# Instructions\n\nList issues for {{repo}}.\n\n<script>text only</script>" }
          : proposal;
        return { message: {
          role: "assistant", content: null,
          toolCalls: [{ id: "test", name: toolName, arguments: JSON.stringify(payload) }],
        }, finishReason: "tool_calls" };
      } };
    },
  });
  function seed(id: string) {
    const dir = path.join(sessions, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "analysis.json"), JSON.stringify(AnalysisSchema.parse({
      version: 1, sessionId: id, revision: 1, createdAt: 1,
      intent: "List issues", intentConfidence: "high", intentRationale: "Used HTTP API", steps: [],
    })));
  }
  seed(sessionId);
  t.after(async () => {
    await builder.dispose();
    if (priorSessions === undefined) delete process.env.SKILL_RECORDER_SESSIONS_DIR;
    else process.env.SKILL_RECORDER_SESSIONS_DIR = priorSessions;
    rmSync(root, { recursive: true, force: true });
  });
  return { builder, root, sessions, skills, counts, progress, seed };
}

test("preview renders the entire final file without installing or marking the session complete", async (t) => {
  const f = fixture(t);
  const preview = await f.builder.prepare(sessionId, plan);
  assert.match(preview.markdown, /^---\nname: reviewed-skill\n/);
  assert.match(preview.markdown, /allowed-tools:\n  - Bash\(curl \*\)/);
  assert.match(preview.markdown, /List issues for example\/repository/);
  assert.match(preview.markdown, /<script>text only<\/script>/);
  assert.equal(preview.markdown.includes("{{repo}}"), false);
  assert.equal(existsSync(f.skills), false);
  assert.equal(loadPersistedSkill(sessionId), null);
  assert.match(f.progress.at(-1)?.message ?? "", /尚未导出/);
  assert.deepEqual(await f.builder.prepare(sessionId, plan), preview);
  assert.equal(f.counts.turns, 1);
});

test("reviewed export writes identical bytes once, even after model-session eviction", async (t) => {
  const f = fixture(t);
  const preview = await f.builder.prepare(sessionId, plan);
  await f.builder.evictIdle();
  const result = await f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }, preview.id);
  assert.ok(result);
  assert.equal(readFileSync(result.path, "utf8"), preview.markdown);
  assert.equal(renderSkillMarkdown(result.skill), preview.markdown);
  assert.equal(loadPersistedSkill(sessionId)?.exportedPath, result.path);
  assert.equal(f.counts.turns, 1);
  assert.equal(f.counts.sessions, 1);
  await assert.rejects(f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }, preview.id), /no longer current/);
});

test("浏览器保存要求预览，保存失败后重试沿用相同文档和预览标识", async (t) => {
  const f = fixture(t);
  const calls: { name: string; markdown: string; saveId: string }[] = [];
  const file = path.join(f.skills, "reviewed-skill", "SKILL.md");
  const target = { kind: "export" as const, save: async (name: string, markdown: string, saveId: string) => {
    calls.push({ name, markdown, saveId });
    if (calls.length === 1) throw new Error("浏览器技能目录暂不可写");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, markdown);
    return file;
  } };
  await assert.rejects(f.builder.create(sessionId, plan, target), /no longer current/);
  assert.equal(f.counts.turns, 0);
  const preview = await f.builder.prepare(sessionId, plan);
  await assert.rejects(f.builder.create(sessionId, plan, target, preview.id), /暂不可写/);
  assert.equal(loadPersistedSkill(sessionId), null);
  const result = await f.builder.create(sessionId, plan, target, preview.id);
  assert.equal(result?.skill.storage, "browser");
  assert.equal(loadPersistedSkill(sessionId)?.storage, "browser");
  assert.equal(readFileSync(file, "utf8"), preview.markdown);
  assert.deepEqual(calls.map((call) => call.saveId), [preview.id, preview.id]);
  assert.equal(f.counts.turns, 1);
});

test("浏览器已接收保存时，迟到的取消仍提交成功结果和实际路径", async (t) => {
  const f = fixture(t);
  const preview = await f.builder.prepare(sessionId, plan);
  const entered = deferred();
  const release = deferred();
  const file = path.join(f.skills, "reviewed-skill", "SKILL.md");
  const saving = f.builder.create(sessionId, plan, { kind: "export", save: async (_name, markdown) => {
    entered.resolve();
    await release.promise;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, markdown);
    return file;
  } }, preview.id);
  await entered.promise;
  await f.builder.cancel(sessionId);
  release.resolve();
  const result = await saving;
  assert.equal(result?.path, file);
  assert.equal(loadPersistedSkill(sessionId)?.exportedPath, file);
  assert.equal(readFileSync(file, "utf8"), preview.markdown);
});

test("direct export generates the skill without a preview step", async (t) => {
  const f = fixture(t);
  const result = await f.builder.create(sessionId, plan, { kind: "export", dir: f.skills });
  assert.ok(result);
  assert.equal(f.counts.turns, 1);
  assert.equal(readFileSync(result.path, "utf8"), renderSkillMarkdown(result.skill));
});

test("direct export picker cancellation does not generate or write anything", async (t) => {
  const f = fixture(t);
  assert.equal(await f.builder.create(sessionId, plan, async () => null), null);
  assert.equal(f.counts.turns, 0);
  assert.equal(f.counts.sessions, 0);
  assert.equal(existsSync(f.skills), false);
  assert.equal(loadPersistedSkill(sessionId), null);
});

test("export-only skills can be reviewed and exported without allowing installation", async (t) => {
  const f = fixture(t);
  const exportPlan: SkillPlan = { ...plan, architecture: "agent-skill" };
  const preview = await f.builder.prepare(sessionId, exportPlan);
  assert.equal(await f.builder.create(sessionId, exportPlan, async () => null, preview.id), null);
  const result = await f.builder.create(sessionId, exportPlan, { kind: "export", dir: path.join(f.root, "export") }, preview.id);
  assert.ok(result);
  assert.equal(readFileSync(result.path, "utf8"), preview.markdown);
  assert.equal(f.counts.turns, 1);
  assert.equal(existsSync(f.skills), false);
});

test("every edited plan field invalidates reviewed placement without silently regenerating", async (t) => {
  const f = fixture(t);
  const preview = await f.builder.prepare(sessionId, plan);
  const changes: Partial<SkillPlan>[] = [
    { name: "changed" }, { title: "Changed" }, { description: "Changed" },
    { summary: "Changed" }, { generalization: "Changed" },
    { allowedTools: ["Read"] }, { values: [{ id: "repo", name: "Repository", value: "changed/repo" }] },
    { steps: [] },
  ];
  for (const change of changes) {
    await assert.rejects(
      f.builder.create(sessionId, { ...plan, ...change }, { kind: "export", dir: f.root }, preview.id),
      /no longer current/,
    );
  }
  assert.equal(f.counts.turns, 1);
  assert.equal(existsSync(f.skills), false);
});

test("changed plans produce a new candidate and old discard requests cannot clear it", async (t) => {
  const f = fixture(t);
  const old = await f.builder.prepare(sessionId, plan);
  const changed = { ...plan, description: "Updated description" };
  const next = await f.builder.prepare(sessionId, changed);
  assert.notEqual(next.id, old.id);
  f.builder.discardPreview(sessionId, old.id);
  assert.deepEqual(await f.builder.prepare(sessionId, changed), next);
  assert.equal(f.counts.turns, 2);
  await assert.rejects(f.builder.create(sessionId, changed, { kind: "export", dir: f.skills }, old.id), /no longer current/);
  assert.ok(await f.builder.create(sessionId, changed, { kind: "export", dir: f.skills }, next.id));
});

test("candidate IDs cannot cross sessions, and explicit discard prevents later placement", async (t) => {
  const f = fixture(t);
  const preview = await f.builder.prepare(sessionId, plan);
  f.seed("another-session");
  await assert.rejects(f.builder.create("another-session", plan, { kind: "export", dir: f.skills }, preview.id), /no longer current/);
  f.builder.discardPreview(sessionId, preview.id);
  await assert.rejects(f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }, preview.id), /no longer current/);
  assert.equal(f.counts.turns, 1);
});

test("write failure keeps the reviewed candidate available for retry", async (t) => {
  const f = fixture(t);
  const preview = await f.builder.prepare(sessionId, plan);
  const blocked = path.join(f.root, "not-a-directory");
  writeFileSync(blocked, "file");
  await assert.rejects(f.builder.create(sessionId, plan, { kind: "export", dir: blocked }, preview.id));
  assert.deepEqual(await f.builder.prepare(sessionId, plan), preview);
  const result = await f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }, preview.id);
  assert.ok(result);
  assert.equal(readFileSync(result.path, "utf8"), preview.markdown);
  assert.equal(f.counts.turns, 1);
});

test("cancel during generation rejects late model output and permits a clean retry", async (t) => {
  const entered = deferred();
  const release = deferred();
  const f = fixture(t, { beforeTurn: async () => { entered.resolve(); await release.promise; } });
  const work = f.builder.prepare(sessionId, plan);
  const rejected = assert.rejects(work, /canceled|已取消/);
  await entered.promise;
  await assert.rejects(f.builder.prepare(sessionId, plan), /Wait for the current step/);
  await assert.rejects(f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }), /Wait for the current step/);
  await f.builder.cancel(sessionId);
  release.resolve();
  await rejected;
  assert.equal(existsSync(f.skills), false);
  assert.equal(loadPersistedSkill(sessionId), null);
  await f.builder.prepare(sessionId, plan);
  assert.equal(f.counts.turns, 2);
});

test("cancel while connecting prevents any subsequent model turn", async (t) => {
  const entered = deferred();
  const release = deferred();
  const f = fixture(t, { beforeSession: async () => { entered.resolve(); await release.promise; } });
  const work = f.builder.prepare(sessionId, plan);
  const rejected = assert.rejects(work, /canceled|已取消/);
  await entered.promise;
  await f.builder.cancel(sessionId);
  release.resolve();
  await rejected;
  assert.equal(f.counts.turns, 0);
  assert.equal(existsSync(f.skills), false);
});

test("canceling direct creation never places late model output", async (t) => {
  const entered = deferred();
  const release = deferred();
  const f = fixture(t, { beforeTurn: async () => { entered.resolve(); await release.promise; } });
  const work = f.builder.create(sessionId, plan, { kind: "export", dir: f.skills });
  const rejected = assert.rejects(work, /canceled|已取消/);
  await entered.promise;
  await f.builder.cancel(sessionId);
  release.resolve();
  await rejected;
  assert.equal(existsSync(f.skills), false);
  assert.equal(loadPersistedSkill(sessionId), null);
});

test("generation errors remain explicit and release the operation for retry", async (t) => {
  let fail = true;
  const f = fixture(t, { beforeTurn: async () => {
    if (fail) throw new Error("Model transport unavailable");
  } });
  await assert.rejects(f.builder.prepare(sessionId, plan), { code: "TOOL_EXECUTION_FAILED" });
  assert.equal(existsSync(f.skills), false);
  assert.equal(loadPersistedSkill(sessionId), null);

  fail = false;
  assert.ok(await f.builder.prepare(sessionId, plan));
  assert.equal(f.counts.turns, 2);
});

test("cancel or discard while the folder picker is open cannot install a reviewed candidate", async (t) => {
  const f = fixture(t);
  const preview = await f.builder.prepare(sessionId, plan);
  const entered = deferred();
  const release = deferred();
  const work = f.builder.create(sessionId, plan, async () => {
    entered.resolve();
    await release.promise;
    return { kind: "export", dir: f.skills };
  }, preview.id);
  const rejected = assert.rejects(work, /canceled|已取消/);
  await entered.promise;
  await f.builder.cancel(sessionId);
  release.resolve();
  await rejected;
  assert.equal(existsSync(f.skills), false);
  await assert.rejects(f.builder.create(sessionId, plan, async () => {
    f.builder.discardPreview(sessionId);
    return { kind: "export", dir: f.skills };
  }, preview.id), /no longer current/);
});

test("fresh planning, forgetting a recording, and shutdown discard candidates", async (t) => {
  const f = fixture(t);
  let preview = await f.builder.prepare(sessionId, plan);
  await f.builder.build({ sessionId, architecture: plan.architecture });
  await assert.rejects(f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }, preview.id), /no longer current/);
  preview = await f.builder.prepare(sessionId, plan);
  await f.builder.forget(sessionId);
  await assert.rejects(f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }, preview.id), /no longer current/);
  preview = await f.builder.prepare(sessionId, plan);
  await f.builder.dispose();
  await assert.rejects(f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }, preview.id), /已关闭/);
});

test("preview cache is bounded and expired candidates fail rather than regenerate", async (t) => {
  const f = fixture(t);
  const first = await f.builder.prepare(sessionId, plan);
  for (let n = 0; n < 4; n++) {
    const id = `another-${n}`;
    f.seed(id);
    await f.builder.prepare(id, plan);
  }
  await assert.rejects(f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }, first.id), /no longer current/);
  assert.equal(f.counts.turns, 5);
});

test("repeated exports use fresh directories and preserve unrelated files", async (t) => {
  const f = fixture(t);
  const unrelated = path.join(f.skills, plan.name);
  mkdirSync(unrelated, { recursive: true });
  writeFileSync(path.join(unrelated, "SKILL.md"), "Unrelated skill");
  const preview = await f.builder.prepare(sessionId, plan);
  const first = await f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }, preview.id);
  assert.ok(first);
  assert.equal(path.basename(path.dirname(first.path)), `${plan.name}-2`);
  const next = await f.builder.prepare(sessionId, plan);
  const second = await f.builder.create(sessionId, plan, { kind: "export", dir: f.skills }, next.id);
  assert.ok(second);
  assert.notEqual(second.path, first.path);
  assert.equal(readFileSync(path.join(unrelated, "SKILL.md"), "utf8"), "Unrelated skill");
});
