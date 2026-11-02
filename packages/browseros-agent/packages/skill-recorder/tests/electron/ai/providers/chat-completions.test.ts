/** 使用本地 HTTP 服务与可控响应检查协议，不访问外网、不依赖真实模型密钥。 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { AgentSession } from "../../../../electron/ai/agent-session";
import { AiError } from "../../../../electron/ai/errors";
import { validateAiConfig } from "../../../../electron/ai/config-validation";
import type { AiLogger, AiMessage, AiRequest } from "../../../../electron/ai/types";
import { ChatCompletionsProvider } from "../../../../electron/ai/providers/chat-completions";

const PRIVATE_KEY = "private-model-key-for-test";
const config = validateAiConfig({
  schemaVersion: 1, protocol: "openai-chat-completions",
  baseUrl: "http://127.0.0.1:9999/v1", apiKey: PRIVATE_KEY, model: "test-vision-model",
  requestTimeoutMs: 1000, turnTimeoutMs: 5000, maxToolRounds: 5,
});
const request: AiRequest = { messages: [{ role: "user", content: "不要记录这段私有正文" }] };
const tool = {
  name: "echo_probe", description: "返回验证标记", parameters: { type: "object", properties: {} },
};

function captureLog() {
  const entries: unknown[] = [];
  const write = (message: string, context: Record<string, unknown>) => { entries.push({ message, context }); };
  const log: AiLogger = { info: write, warn: write, error: write };
  return { log, entries };
}

function completion(message: Record<string, unknown> = { role: "assistant", content: "成功" }, finish = "stop") {
  return { choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
}

function makeProvider(fetcher: typeof fetch) {
  const { log, entries } = captureLog();
  return { provider: new ChatCompletionsProvider(config, { fetch: fetcher, logger: log }), entries };
}

test("沿用浏览器自定义认证头和模型参数，免密钥服务不发送空 Bearer", async () => {
  const { log, entries } = captureLog();
  const headerSecret = "synthetic-custom-header-secret";
  let seenHeaders: Headers | undefined;
  let seenBody: Record<string, unknown> | undefined;
  const provider = new ChatCompletionsProvider({ ...config, apiKey: "", headers: { "x-api-key": headerSecret }, temperature: 0.3, reasoningEffort: "high" }, {
    logger: log,
    fetch: (async (_url, options) => {
      seenHeaders = new Headers(options?.headers);
      seenBody = JSON.parse(String(options?.body));
      return new Response(JSON.stringify(completion()), { headers: { "x-request-id": headerSecret } });
    }) as typeof fetch,
  });
  const result = await provider.complete(request);
  assert.equal(seenHeaders?.get("authorization"), null);
  assert.equal(seenHeaders?.get("x-api-key"), headerSecret);
  assert.equal(seenBody?.temperature, 0.3);
  assert.equal(seenBody?.reasoning_effort, "high");
  assert.equal(result.requestId, "[已脱敏]");
  assert.ok(!JSON.stringify(entries).includes(headerSecret));
});

test("浏览器模型关闭图像能力时，在发送之前拒绝图片", async () => {
  let fetched = false;
  const provider = new ChatCompletionsProvider({ ...config, supportsImages: false }, {
    logger: captureLog().log,
    fetch: (async () => { fetched = true; return new Response(JSON.stringify(completion())); }) as typeof fetch,
  });
  await assert.rejects(provider.complete({ messages: [{ role: "user", content: [{ type: "image", data: "aW1hZ2U=", mimeType: "image/png" }] }] }), { code: "REQUEST_INVALID" });
  assert.equal(fetched, false);
});

test("真实本地 HTTP 验证图片、工具定义、调用结果配对与认证头", async (t) => {
  const received: { url?: string; authorization?: string; body: Record<string, unknown> }[] = [];
  const server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
    received.push({
      url: incoming.url, authorization: incoming.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
    });
    outgoing.setHeader("content-type", "application/json");
    outgoing.setHeader("x-request-id", "local-request");
    outgoing.end(JSON.stringify(received.length === 1 ? completion({
      role: "assistant", content: null,
      tool_calls: [{ id: "call-1", type: "function", function: { name: tool.name, arguments: "{}" } }],
    }, "tool_calls") : completion()));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const { log, entries } = captureLog();
  const provider = new ChatCompletionsProvider({ ...config, baseUrl: `http://127.0.0.1:${address.port}/v1/` }, { logger: log });
  const messages: AiMessage[] = [
    { role: "system", content: "仅使用注册工具。" },
    { role: "user", content: [
      { type: "text", text: "识别截图" },
      { type: "image", data: "aW1hZ2U=", mimeType: "image/png", description: "第 1 秒" },
    ] },
  ];
  const result = await provider.complete({ messages, tools: [tool], toolChoice: { name: tool.name } });
  assert.equal(result.requestId, "local-request");
  assert.equal(result.message.toolCalls?.[0].id, "call-1");
  assert.deepEqual(result.usage, { inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  const second = await provider.complete({
    messages: [...messages, result.message, { role: "tool", toolCallId: "call-1", content: "工具结果" }],
  });
  assert.equal(second.message.content, "成功");
  assert.equal(received[0].url, "/v1/chat/completions");
  assert.equal(received[0].authorization, `Bearer ${PRIVATE_KEY}`);
  assert.equal(received[0].body.stream, false);
  const firstMessages = received[0].body.messages as Record<string, unknown>[];
  assert.deepEqual(firstMessages[1].content, [
    { type: "text", text: "识别截图" }, { type: "text", text: "第 1 秒" },
    { type: "image_url", image_url: { url: "data:image/png;base64,aW1hZ2U=" } },
  ]);
  assert.deepEqual(received[0].body.tools, [{ type: "function", function: tool }]);
  assert.deepEqual(received[0].body.tool_choice, { type: "function", function: { name: tool.name } });
  assert.deepEqual((received[1].body.messages as unknown[]).at(-1), {
    role: "tool", tool_call_id: "call-1", content: "工具结果",
  });
  assert.ok(!JSON.stringify(entries).includes(PRIVATE_KEY));
  assert.ok(!JSON.stringify(entries).includes("aW1hZ2U="));
});

test("通用兼容端点无需推理扩展字段即可运行完整图片工具循环", async (t) => {
  const requests: Record<string, unknown>[] = [];
  const server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    requests.push(body);
    if (JSON.stringify(body).includes("reasoning_content")) {
      outgoing.writeHead(400).end("unsupported optional field");
      return;
    }
    outgoing.setHeader("content-type", "application/json");
    outgoing.end(JSON.stringify(requests.length === 1 ? completion({
      role: "assistant", content: null,
      tool_calls: [{ id: "image-call", type: "function", function: { name: "get_image", arguments: "{}" } }],
    }, "tool_calls") : completion({ role: "assistant", content: "图片工具流程完成" })));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const { log } = captureLog();
  const session = new AgentSession({
    provider: new ChatCompletionsProvider({
      ...config, model: "generic-compatible-model", baseUrl: `http://127.0.0.1:${address.port}/proxy/v1`,
    }, { logger: log }),
    tools: [{
      name: "get_image", description: "取得合成图片", parameters: { type: "object", properties: {}, additionalProperties: false },
      handler: () => ({ text: "第 1 秒的截图", images: [{ type: "image", mimeType: "image/png", data: "aW1hZ2U=" }] }),
    }],
    systemPrompt: "使用工具后回答。", scope: "generic-endpoint", config, logger: log,
  });
  assert.equal((await session.run("查看图片")).message.content, "图片工具流程完成");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].model, "generic-compatible-model");
  assert.deepEqual((requests[1].messages as Record<string, unknown>[]).map((message) => message.role), [
    "system", "user", "assistant", "tool", "user",
  ]);
  assert.match(JSON.stringify(requests[1]), /data:image\/png;base64,aW1hZ2U=/);
});

test("缺少工具结果、无效工具选择和无效图片均在网络发送前失败", async () => {
  const { provider } = makeProvider(async () => { assert.fail("非法请求不能访问网络"); });
  const call: AiMessage = { role: "assistant", content: null, toolCalls: [{ id: "c1", name: tool.name, arguments: "{}" }] };
  const invalidRequests: AiRequest[] = [
    { messages: [] }, { ...request, tools: [tool, tool] }, { ...request, toolChoice: "required" },
    { ...request, tools: [tool], toolChoice: { name: "unknown" } },
    { messages: [call] }, { messages: [call, { role: "user", content: "打断" }] },
    { messages: [{ role: "tool", toolCallId: "unknown", content: "结果" }] },
    { messages: [{ role: "user", content: [{ type: "image", data: "http://private", mimeType: "image/png" }] }] },
  ];
  for (const invalidRequest of invalidRequests) {
    await assert.rejects(provider.complete(invalidRequest), { code: "REQUEST_INVALID" });
  }
});

test("思考模型的工具上下文原样回传，auto 与 none 不强制指定工具", async () => {
  const reasoning = "仅用于协议的私有推理上下文，不应记录到日志。";
  const sent: Record<string, unknown>[] = [];
  const { provider, entries } = makeProvider(async (_input, init) => {
    sent.push(JSON.parse(String(init?.body)));
    return Response.json(sent.length === 1 ? completion({
      role: "assistant", content: null, reasoning_content: reasoning,
      tool_calls: [{ id: "thinking-call", type: "function", function: { name: tool.name, arguments: "{}" } }],
    }, "tool_calls") : completion());
  });
  const planned = await provider.complete({ ...request, tools: [tool], toolChoice: "auto" });
  assert.equal(planned.message.reasoningContent, reasoning);
  await provider.complete({
    messages: [...request.messages, planned.message, { role: "tool", toolCallId: "thinking-call", content: "合成工具结果" }],
    tools: [tool], toolChoice: "none",
  });
  assert.equal(sent[0].tool_choice, "auto");
  assert.equal(sent[1].tool_choice, "none");
  assert.equal((sent[1].messages as Record<string, unknown>[])[1].reasoning_content, reasoning);
  assert.ok(!JSON.stringify(entries).includes(reasoning));
});

for (const [status, code] of [
  [400, "REQUEST_FAILED"], [401, "AUTHENTICATION_FAILED"], [403, "ACCESS_DENIED"],
  [404, "MODEL_NOT_FOUND"], [429, "RATE_LIMITED"], [500, "SERVICE_ERROR"],
] as const) {
  test(`HTTP ${status} 转换为 ${code}，错误正文和认证信息不进入日志`, async () => {
    let calls = 0;
    const { provider, entries } = makeProvider(async () => {
      calls++;
      return new Response(`私有服务正文 ${PRIVATE_KEY}`, { status, headers: { "x-request-id": PRIVATE_KEY } });
    });
    await assert.rejects(provider.complete(request), (error) => {
      assert.ok(error instanceof AiError);
      assert.equal(error.code, code);
      assert.equal(error.context.status, status);
      assert.ok(!JSON.stringify(error).includes(PRIVATE_KEY));
      return true;
    });
    assert.equal(calls, status === 429 ? 2 : 1);
    const diagnostics = JSON.stringify(entries);
    assert.ok(!diagnostics.includes(PRIVATE_KEY));
    assert.ok(!diagnostics.includes("私有服务正文"));
    assert.ok(!diagnostics.includes("不要记录这段私有正文"));
    assert.match(diagnostics, /stack/);
  });
}

test("临时服务错误只重试一次，成功后返回有效结果", async () => {
  let calls = 0;
  const { provider } = makeProvider(async () => ++calls === 1
    ? new Response("暂时不可用", { status: 503 })
    : Response.json(completion()));
  assert.equal((await provider.complete(request)).message.content, "成功");
  assert.equal(calls, 2);
});

test("取消重试等待后不会继续发请求", async () => {
  const controller = new AbortController();
  let calls = 0;
  const { log } = captureLog();
  log.warn = () => controller.abort();
  const provider = new ChatCompletionsProvider(config, {
    logger: log, fetch: async () => { calls++; return new Response("限流", { status: 429 }); },
  });
  await assert.rejects(provider.complete({ ...request, signal: controller.signal }), { code: "REQUEST_CANCELLED" });
  assert.equal(calls, 1);
});

test("预先取消的请求不访问网络，网络异常诊断也会清理密钥", async () => {
  let calls = 0;
  const { provider, entries } = makeProvider(async () => { calls++; throw new Error(`网络错误 ${PRIVATE_KEY}`); });
  await assert.rejects(provider.complete({ ...request, signal: AbortSignal.abort() }), { code: "REQUEST_CANCELLED" });
  assert.equal(calls, 0);
  await assert.rejects(provider.complete(request), { code: "REQUEST_FAILED" });
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(entries).includes(PRIVATE_KEY));
  assert.match(JSON.stringify(entries), /网络错误/);
});

test("超时覆盖已经返回响应头但一直不结束的响应体", async (t) => {
  const server = createServer((_incoming, outgoing) => {
    outgoing.writeHead(200, { "content-type": "application/json" });
    outgoing.write('{"choices":');
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const { log } = captureLog();
  const provider = new ChatCompletionsProvider({ ...config, baseUrl: `http://127.0.0.1:${address.port}` }, { logger: log });
  await assert.rejects(provider.complete(request), { code: "REQUEST_TIMEOUT" });
});

test("请求发出后可以取消，重定向策略禁止转发认证头", async () => {
  const controller = new AbortController();
  const { provider } = makeProvider(async (_input, init) => {
    assert.equal(init?.redirect, "error");
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      controller.abort();
    });
  });
  await assert.rejects(provider.complete({ ...request, signal: controller.signal }), { code: "REQUEST_CANCELLED" });
});

for (const [name, value, code] of [
  ["空结果", completion({ role: "assistant", content: " " }), "RESPONSE_INVALID"],
  ["非 JSON", "invalid-json", "RESPONSE_INVALID"],
  ["多候选", { choices: [] }, "RESPONSE_INVALID"],
  ["截断结果", completion(undefined, "length"), "RESPONSE_TRUNCATED"],
  ["拒绝结果", completion({ role: "assistant", content: null, refusal: "不能处理" }), "RESPONSE_REFUSED"],
  ["缺少工具", completion({ role: "assistant", content: null }, "tool_calls"), "RESPONSE_INVALID"],
  ["重复调用 ID", completion({ role: "assistant", content: null, tool_calls: [
    { id: "same", type: "function", function: { name: tool.name, arguments: "{}" } },
    { id: "same", type: "function", function: { name: tool.name, arguments: "{}" } },
  ] }, "tool_calls"), "RESPONSE_INVALID"],
] as const) {
  test(`${name} 不会被误认为有效模型结果`, async () => {
    const { provider } = makeProvider(async () => typeof value === "string" ? new Response(value) : Response.json(value));
    await assert.rejects(provider.complete(request), { code });
  });
}

test("超大响应被限制，合法多工具调用保留顺序和原始参数", async () => {
  const large = makeProvider(async () => new Response("x".repeat(8 * 1024 * 1024 + 1)));
  await assert.rejects(large.provider.complete(request), { code: "RESPONSE_TOO_LARGE" });
  const multiple = makeProvider(async () => Response.json(completion({
    role: "assistant", content: null, tool_calls: [
      { id: "one", type: "function", function: { name: tool.name, arguments: "invalid-json" } },
      { id: "two", type: "function", function: { name: tool.name, arguments: "{}" } },
    ],
  }, "tool_calls")));
  const result = await multiple.provider.complete(request);
  assert.deepEqual(result.message.toolCalls?.map((call) => [call.id, call.arguments]), [
    ["one", "invalid-json"], ["two", "{}"],
  ]);
});
