/** 验证评分器跟随浏览器模型切换，配置失败时停止请求；不读取真实配置或访问外网。 */
import assert from "node:assert/strict";
import test from "node:test";

import { AnalysisSchema } from "../../common/analysis";
import { browserAiConfigSource } from "../../electron/ai/browser-config";
import { AiError } from "../../electron/ai/errors";
import type { AiConfig } from "../../electron/ai/types";
import { judgeAnalysis } from "../../evals/judge";
import type { Scenario } from "../../evals/scenario";

const scenario: Scenario = {
  id: "judge-browser-config",
  title: "合成评分场景",
  truth: "查看网页并整理信息。",
  build: () => [],
  rubric: {},
};

const analysis = AnalysisSchema.parse({
  version: 1,
  sessionId: scenario.id,
  revision: 1,
  createdAt: 0,
  intent: scenario.truth,
  intentConfidence: "high",
  intentRationale: "合成评测数据。",
  steps: [],
});

test("评分读取浏览器当前配置，切换模型和显式覆盖均沿用浏览器认证", async (t) => {
  let config: AiConfig = {
    schemaVersion: 1,
    protocol: "openai-chat-completions",
    baseUrl: "http://browser-model.invalid/v1",
    apiKey: "synthetic-browser-key",
    model: "browser-model-one",
    headers: { "x-api-key": "synthetic-browser-header" },
    requestTimeoutMs: 1000,
    turnTimeoutMs: 5000,
    maxToolRounds: 3,
  };
  const source = t.mock.method(browserAiConfigSource, "load", async () => ({
    config,
    version: config.model,
    source: "AI 浏览器当前模型",
  }));
  const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (
    url: Parameters<typeof fetch>[0],
    options?: RequestInit,
  ) => {
    requests.push({
      url: String(url),
      headers: new Headers(options?.headers),
      body: JSON.parse(String(options?.body)),
    });
    return Response.json({
      choices: [{
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "judge-submit",
            type: "function",
            function: {
              name: "submit_judgement",
              arguments: JSON.stringify({ score: 5, verdict: "一致", reasons: "符合真实任务。" }),
            },
          }],
        },
      }],
    });
  });

  assert.deepEqual(await judgeAnalysis(scenario, analysis), {
    score: 5, max: 5, verdict: "一致", reasons: "符合真实任务。",
  });
  config = {
    ...config,
    model: "browser-model-two",
    headers: { "x-api-key": "synthetic-changed-header" },
  };
  await judgeAnalysis(scenario, analysis);
  await judgeAnalysis(scenario, analysis, "explicit-eval-model");

  assert.equal(source.mock.callCount(), 3);
  assert.deepEqual(requests.map(({ body }) => body.model), [
    "browser-model-one", "browser-model-two", "explicit-eval-model",
  ]);
  assert.ok(requests.every(({ url, headers }) =>
    url === `${config.baseUrl}/chat/completions` &&
    headers.get("authorization") === `Bearer ${config.apiKey}`,
  ));
  assert.equal(requests[0].headers.get("x-api-key"), "synthetic-browser-header");
  assert.equal(requests[1].headers.get("x-api-key"), "synthetic-changed-header");
  assert.equal(requests[2].headers.get("x-api-key"), "synthetic-changed-header");
});

test("浏览器配置读取失败直接报错，不回退本地配置或发起模型请求", async (t) => {
  const failure = new AiError("CONFIG_MISSING", "合成场景：未连接浏览器。");
  t.mock.method(browserAiConfigSource, "load", async () => { throw failure; });
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    assert.fail("浏览器配置失败后不能发送模型请求。");
  });

  await assert.rejects(judgeAnalysis(scenario, analysis), (error) => error === failure);
  assert.equal(fetchMock.mock.callCount(), 0);
});
