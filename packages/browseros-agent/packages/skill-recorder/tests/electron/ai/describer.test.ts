/** 通过真实分析业务验证配置重建、取消、录制隔离和截图保护，模型响应使用本地模拟。 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { Describer, loadPersistedAnalysis } from "../../../electron/describer/describer";
import { createDescriberTools } from "../../../electron/describer/tools";
import { FrameExtractor } from "../../../electron/frames/extractor";
import type { FrameRedactor } from "../../../electron/sensitive/frame-redact";
import { createAnalysisFixture } from "../../../electron/ai/analysis-fixture";
import type { AiConfigSnapshot } from "../../../electron/ai/config-source";
import { AiError } from "../../../electron/ai/errors";
import { validateAiConfig } from "../../../electron/ai/config-validation";
import type { AiProvider, AiRequest, AiResponse } from "../../../electron/ai/types";

const config = validateAiConfig({
  schemaVersion: 1, protocol: "openai-chat-completions", baseUrl: "https://model.test/v1",
  apiKey: "synthetic-private-key", model: "generic-vision-model", requestTimeoutMs: 1000, turnTimeoutMs: 5000,
});
const snapshot = (version = "one"): AiConfigSnapshot => ({ config, version, source: "synthetic" });
const submit = (intent = "检查颜色示例"): AiResponse => ({
  message: { role: "assistant", content: null, toolCalls: [{ id: "submit", name: "submit_analysis", arguments: JSON.stringify({
    title: "颜色检查", intent, steps: [{ id: "s1", title: "查看了颜色示例", detail: "打开了颜色页面。" }],
  }) }] }, finishReason: "tool_calls",
});
const timeline: AiResponse = {
  message: { role: "assistant", content: null, toolCalls: [{ id: "timeline", name: "get_timeline", arguments: "{}" }] },
  finishReason: "tool_calls",
};

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-analysis-test-"));
  const previous = process.env.SKILL_RECORDER_SESSIONS_DIR;
  process.env.SKILL_RECORDER_SESSIONS_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.SKILL_RECORDER_SESSIONS_DIR;
    else process.env.SKILL_RECORDER_SESSIONS_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const directory = await createAnalysisFixture(root);
  return { root, directory, id: "synthetic-analysis" };
}

test("分析和反馈保存修订，模型配置变化后重建会话，非法配置不会回退旧会话", async (t) => {
  const { id } = await fixture(t);
  let version = "one";
  let invalid = false;
  const providers: AiRequest[][] = [];
  const describer = new Describer(() => undefined, {
    configSource: { load: async () => {
      if (invalid) throw new AiError("CONFIG_INVALID", "测试无效配置");
      return snapshot(version);
    } },
    providerFactory: () => {
      const requests: AiRequest[] = [];
      providers.push(requests);
      return { complete: async (request) => { requests.push(request); return requests.length === 1 ? timeline : submit(); } };
    },
  });
  t.after(() => describer.dispose());
  assert.equal((await describer.analyze(id)).revision, 1);
  assert.equal(providers[0].length, 2);
  assert.equal((await describer.feedback(id, { overall: "保留同一步骤", steps: [] })).revision, 2);
  assert.ok(providers[0][2].messages.length > 2);
  version = "two";
  const third = await describer.feedback(id, { overall: "新的配置", steps: [] });
  assert.equal(third.revision, 3);
  assert.equal(third.feedbackLog.length, 2);
  assert.equal(providers.length, 2);
  assert.equal(providers[1][0].messages.length, 2);
  assert.match(JSON.stringify(providers[1][0].messages), /当前分析结果/);
  invalid = true;
  await assert.rejects(describer.feedback(id, { overall: "无效", steps: [] }), { code: "CONFIG_INVALID" });
  assert.equal(providers[1].length, 2);
  assert.equal(loadPersistedAnalysis(id)?.revision, 3);
});

// 从真实分析入口验证旧录制兼容性，避免历史旁白通过模型上下文重新进入分析。
test("旧旁白不进入模型请求，旧分析附加字段不影响加载", async (t) => {
  const { id, directory } = await fixture(t);
  const transcript = JSON.stringify({ segments: [{ atMs: 0, text: "legacy-voice-only-evidence" }] });
  const transcriptFile = path.join(directory, "narration.json");
  await writeFile(transcriptFile, transcript);
  const requests: AiRequest[] = [];
  const describer = new Describer(() => undefined, {
    configSource: { load: async () => snapshot() },
    providerFactory: () => ({ complete: async (request) => {
      requests.push(request);
      return requests.length === 1 ? timeline : submit();
    } }),
  });
  t.after(() => describer.dispose());
  const analysis = await describer.analyze(id);
  assert.equal("narrationSourceUpdatedAt" in analysis, false);
  for (const request of requests) {
    assert.equal(request.tools?.some((tool) => tool.name === "get_narration"), false);
    assert.equal(JSON.stringify(request.messages).includes("legacy-voice-only-evidence"), false);
  }
  const analysisFile = path.join(directory, "analysis.json");
  await writeFile(analysisFile, JSON.stringify({ ...analysis, narrationSourceUpdatedAt: 123 }));
  const restored = loadPersistedAnalysis(id);
  assert.equal(restored?.intent, analysis.intent);
  assert.equal(restored && "narrationSourceUpdatedAt" in restored, false);
  assert.equal(await readFile(transcriptFile, "utf8"), transcript);
});

test("取消分析后迟到提交不写文件，读取配置期间也能取消", async (t) => {
  const { id, directory } = await fixture(t);
  let resolveResponse!: (response: AiResponse) => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  const describer = new Describer(() => undefined, {
    configSource: { load: async () => snapshot() },
    providerFactory: () => ({ complete: () => { started(); return new Promise((resolve) => { resolveResponse = resolve; }); } }),
  });
  t.after(() => describer.dispose());
  const running = describer.analyze(id);
  const failure = assert.rejects(running, { code: "REQUEST_CANCELLED" });
  await ready;
  await describer.cancel(id);
  await failure;
  resolveResponse(submit("迟到结果"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(existsSync(path.join(directory, "analysis.json")), false);
  assert.equal(describer.isAnalyzing(id), false);

  let releaseConfig!: (value: AiConfigSnapshot) => void;
  let configStarted!: () => void;
  const preparing = new Promise<void>((resolve) => { configStarted = resolve; });
  const duringConfig = new Describer(() => undefined, {
    configSource: { load: () => { configStarted(); return new Promise((resolve) => { releaseConfig = resolve; }); } },
    providerFactory: () => { assert.fail("取消配置准备时不能创建模型客户端"); },
  });
  t.after(() => duringConfig.dispose());
  const waiting = duringConfig.analyze(id);
  const configFailure = assert.rejects(waiting, { code: "REQUEST_CANCELLED" });
  await preparing;
  await duringConfig.cancel(id);
  await configFailure;
  releaseConfig(snapshot());
  assert.equal(duringConfig.isAnalyzing(id), false);
});

test("不同录制不共享上下文，清理空闲会话后可以基于已有分析恢复反馈", async (t) => {
  const { root, id } = await fixture(t);
  await createAnalysisFixture(root, "another-recording");
  const starts: AiRequest[] = [];
  let creations = 0;
  const describer = new Describer(() => undefined, {
    configSource: { load: async () => snapshot() },
    providerFactory: () => {
      creations++;
      return { complete: async (request) => { starts.push(request); return submit(); } };
    },
  });
  t.after(() => describer.dispose());
  await describer.analyze(id);
  await describer.analyze("another-recording");
  assert.equal(starts[1].messages.length, 2);
  await describer.evictIdle();
  const result = await describer.feedback(id, { overall: "恢复后修改", steps: [] });
  assert.equal(result.revision, 2);
  assert.equal(creations, 3);
  assert.equal(starts[2].messages.length, 2);
  await describer.forget(id);
});

test("脱敏准备期间取消，不创建模型会话或保存迟到结果", async (t) => {
  const { id, directory } = await fixture(t);
  let started!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  const describer = new Describer(() => undefined, {
    configSource: { load: async () => snapshot() },
    providerFactory: () => { assert.fail("取消准备后不能创建模型客户端"); },
  });
  t.after(() => describer.dispose());
  const running = describer.analyze(id, async () => {
    started();
    await new Promise<void>((resolve) => { release = resolve; });
    return { redactText: (value: string) => value, frameRedactor: null };
  });
  const failure = assert.rejects(running, { code: "REQUEST_CANCELLED" });
  await ready;
  assert.equal(describer.isAnalyzing(id), true);
  await describer.cancel(id);
  await failure;
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(existsSync(path.join(directory, "analysis.json")), false);
});

test("未提交和写入失败不伪报成功，失败反馈不增加修订和反馈记录", async (t) => {
  const { id, directory } = await fixture(t);
  let missing = false;
  const provider: AiProvider = { complete: async () => missing
    ? { message: { role: "assistant", content: "没有提交" }, finishReason: "stop" } : submit() };
  const describer = new Describer(() => undefined, {
    configSource: { load: async () => snapshot() }, providerFactory: () => provider,
  });
  t.after(() => describer.dispose());
  await describer.analyze(id);
  missing = true;
  await assert.rejects(describer.feedback(id, { overall: "失败反馈", steps: [] }), { code: "SUBMISSION_MISSING" });
  assert.equal(loadPersistedAnalysis(id)?.revision, 1);
  assert.equal(loadPersistedAnalysis(id)?.feedbackLog.length, 0);
  missing = false;
  await rm(path.join(directory, "analysis.json"));
  await mkdir(path.join(directory, "analysis.json"));
  await assert.rejects(describer.analyze(id), /无法保存分析结果/);
});

test("截图保护未就绪或脱敏失败时，不返回原图", async (t) => {
  const { directory } = await fixture(t);
  for (const ready of [false, true]) {
    const extractor = new FrameExtractor({
      capturedFramesPath: path.join(directory, "captured-frames.json"),
      framesDir: path.join(directory, "frames"), anchorEpochMs: 1000, durationSec: 4,
    });
    const tools = createDescriberTools({
      sessionDir: directory, startedAt: 1000, extractor, onSubmit: () => undefined,
      redaction: { current: { redactText: (value) => value, frameRedactor: {
        active: true, ready, redactFrame: async () => null,
      } as unknown as FrameRedactor } },
    });
    const result = await tools.find((tool) => tool.name === "get_frames")!.handler(
      { fromMs: 0, toMs: 2000 }, { signal: new AbortController().signal },
    );
    assert.equal(result.images?.length ?? 0, 0);
    assert.match(result.text, ready ? /暂不提供/ : /OCR 模型尚未就绪/);
  }
});
