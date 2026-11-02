/** 用普通协议响应验证工具循环与并发边界，不依赖任何特定模型或真实密钥。 */
import assert from "node:assert/strict";
import test from "node:test";

import { AgentSession } from "../../../electron/ai/agent-session";
import type { AiLogger, AiProvider, AiRequest, AiResponse, AiTool } from "../../../electron/ai/types";

const text = (value = "完成"): AiResponse => ({ message: { role: "assistant", content: value }, finishReason: "stop" });
const calls = (...values: [string, string, string][]): AiResponse => ({
  message: { role: "assistant", content: null, toolCalls: values.map(([id, name, args]) => ({ id, name, arguments: args })) },
  finishReason: "tool_calls",
});
const objectParameters = { type: "object", properties: { value: { type: "integer" } }, required: ["value"], additionalProperties: false };
const tool = (name: string, handler: AiTool["handler"]): AiTool => ({ name, description: "测试本地工具", parameters: objectParameters, handler });

function harness(responses: AiResponse[], tools: AiTool[] = [], limits: { turnTimeoutMs?: number; maxToolRounds?: number; maxHistoryBytes?: number; maxHistoryImages?: number } = {}) {
  const requests: AiRequest[] = [];
  const entries: unknown[] = [];
  const write = (message: string, context: Record<string, unknown>) => { entries.push({ message, context }); };
  const logger: AiLogger = { info: write, warn: write, error: write };
  const provider: AiProvider = { complete: async (request) => {
    requests.push({ ...request, messages: structuredClone(request.messages) });
    const next = responses.shift();
    assert.ok(next, "不应发起额外的模型请求");
    return next;
  } };
  const session = new AgentSession({
    provider, tools, systemPrompt: "仅使用注册的工具。", scope: "test:recording", logger,
    config: { turnTimeoutMs: limits.turnTimeoutMs ?? 1000, maxToolRounds: limits.maxToolRounds ?? 5 },
    maxHistoryBytes: limits.maxHistoryBytes, maxHistoryImages: limits.maxHistoryImages,
  });
  return { session, requests, entries, logger, responses };
}

test("标准响应无需推理字段即可完成读取、提交，并在反馈中保留完整上下文", async () => {
  let submitted = false;
  const h = harness([
    calls(["read-1", "read", '{"value":1}']), calls(["submit-1", "submit", '{"value":2}']), text("反馈完成"),
  ], [
    tool("read", (args) => ({ text: String((args as { value: number }).value) })),
    tool("submit", () => { submitted = true; return { text: "已提交" }; }),
  ]);
  await h.session.run("初次任务", { isComplete: () => submitted });
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].messages[2].role, "assistant");
  assert.equal(h.requests[1].messages[3].role, "tool");
  assert.ok(h.requests.every((request) => request.toolChoice === "auto"));
  await h.session.run("反馈任务");
  assert.ok(JSON.stringify(h.requests[2].messages).includes("初次任务"));
  assert.ok(JSON.stringify(h.requests[2].messages).includes("已提交"));
  assert.ok(!JSON.stringify(h.requests).includes("reasoningContent"));
  assert.ok(!JSON.stringify(h.entries).includes("初次任务"));
});

test("未知工具、非法 JSON、类型错误和额外字段都不会执行，可通过反馈修正", async () => {
  let executed = 0;
  const h = harness([
    calls(["a", "unregistered", "{}"]), calls(["b", "read", "not-json"]),
    calls(["c", "read", '{"value":"wrong"}']), calls(["d", "read", '{"value":1,"extra":true}']),
    calls(["e", "read", '{"value":2}']), text(),
  ], [tool("read", () => { executed++; return { text: "已读取" }; })]);
  await h.session.run("测试纠错");
  assert.equal(executed, 1);
  assert.match(JSON.stringify(h.requests[1].messages), /未知工具/);
  assert.match(JSON.stringify(h.requests[2].messages), /有效 JSON/);
  assert.match(JSON.stringify(h.requests[3].messages), /结构要求/);
});

test("同一批先完成全部工具结果配对，再附图片；失败结果不携带图片", async () => {
  const image = { type: "image" as const, data: "aW1hZ2U=", mimeType: "image/png" as const };
  const h = harness([calls(["a", "first", '{"value":1}'], ["b", "second", '{"value":2}']), text(), text()], [
    tool("first", () => ({ text: "截图", images: [image] })),
    tool("second", () => ({ text: "保护失败，暂不发送", images: [image], failed: true })),
  ]);
  await h.session.run("查看图片");
  const messages = h.requests[1].messages;
  assert.deepEqual(messages.slice(2).map((message) => message.role), ["assistant", "tool", "tool", "user"]);
  assert.equal(JSON.stringify(messages).split("aW1hZ2U=").length - 1, 1);
  await h.session.run("再次反馈");
  assert.ok(!JSON.stringify(h.requests[2].messages).includes("aW1hZ2U="));
  assert.match(JSON.stringify(h.requests[2].messages), /图片已释放/);
});

test("工具异常不会回显原始参数或异常正文，模型仍能继续处理失败结果", async () => {
  const h = harness([calls(["a", "read", '{"value":1}']), text()], [
    tool("read", () => { throw new Error("private-recorded-secret"); }),
  ]);
  await h.session.run("继续");
  assert.ok(!JSON.stringify(h.entries).includes("private-recorded-secret"));
  assert.ok(!JSON.stringify(h.requests).includes("private-recorded-secret"));
  assert.match(JSON.stringify(h.entries), /stack/);
  assert.match(JSON.stringify(h.requests[1].messages), /工具执行失败/);
});

test("未提交时只纠正一次，失败轮不会污染下一轮上下文", async () => {
  const h = harness([text("没有提交"), text("仍未提交"), text("新任务成功")]);
  await assert.rejects(h.session.run("失败任务", { isComplete: () => false, finalizePrompt: "请提交" }), { code: "SUBMISSION_MISSING" });
  assert.match(JSON.stringify(h.requests[1].messages), /请提交/);
  await h.session.run("新任务");
  assert.ok(!JSON.stringify(h.requests[2].messages).includes("失败任务"));
});

test("提交完成后同批剩余工具不执行，但保留匹配结果供下一轮使用", async () => {
  let complete = false;
  let unwanted = 0;
  const h = harness([calls(["a", "submit", '{"value":1}'], ["b", "extra", '{"value":2}']), text()], [
    tool("submit", () => { complete = true; return { text: "已提交" }; }),
    tool("extra", () => { unwanted++; return { text: "不应执行" }; }),
  ]);
  await h.session.run("任务", { isComplete: () => complete });
  assert.equal(unwanted, 0);
  await h.session.run("继续");
  assert.deepEqual(h.requests[1].messages.slice(2, 5).map((message) => message.role), ["assistant", "tool", "tool"]);
});

test("工具轮数和上下文大小均有限制，超限时不继续执行", async () => {
  let executed = 0;
  const h = harness([calls(["a", "read", '{"value":1}']), calls(["b", "read", '{"value":1}'])], [
    tool("read", () => { executed++; return { text: "结果" }; }),
  ], { maxToolRounds: 1 });
  await assert.rejects(h.session.run("任务"), { code: "TOOL_LIMIT" });
  assert.equal(executed, 1);
  const small = harness([text()], [], { maxHistoryBytes: 200 });
  await assert.rejects(small.session.run("长".repeat(1000)), { code: "CONTEXT_LIMIT" });
  assert.equal(small.requests.length, 0);
  assert.equal((await small.session.run("短")).message.content, "完成");
});

test("达到图片历史上限时不会继续发送模型请求", async () => {
  const h = harness([calls(["a", "image", '{"value":1}'])], [tool("image", () => ({
    text: "图片", images: [{ type: "image", data: "aW1hZ2U=", mimeType: "image/png" }],
  }))], { maxHistoryImages: 0 });
  await assert.rejects(h.session.run("图片"), { code: "CONTEXT_LIMIT" });
  assert.equal(h.requests.length, 1);
});

test("并发请求被拒绝，取消可停止不响应信号的模型并隔离迟到响应", async () => {
  let release!: (value: AiResponse) => void;
  const h = harness([]);
  const session = new AgentSession({
    provider: { complete: () => new Promise((resolve) => { release = resolve; }) },
    tools: [], systemPrompt: "测试", scope: "cancel", logger: h.logger,
    config: { turnTimeoutMs: 1000, maxToolRounds: 2 },
  });
  const running = session.run("等待");
  const failure = assert.rejects(running, { code: "REQUEST_CANCELLED" });
  await assert.rejects(session.run("并发"), { code: "SESSION_BUSY" });
  session.cancel();
  await failure;
  release(text("迟到"));
  session.dispose();
  await assert.rejects(session.run("已关闭"), { code: "SESSION_CLOSED" });
});

test("总超时也能终止挂起工具，迟到结果不会触发下一次请求", async () => {
  let release!: () => void;
  const h = harness([calls(["a", "read", '{"value":1}'])], [tool("read", () => new Promise((resolve) => {
    release = () => resolve({ text: "迟到结果" });
  }))], { turnTimeoutMs: 20 });
  await assert.rejects(h.session.run("等待工具"), { code: "TURN_TIMEOUT" });
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.requests.length, 1);
});

test("下一轮重新脱敏旧消息、工具参数与可选协议字段", async () => {
  const response = calls(["a", "read", '{"value":1}']);
  const first = { ...response, message: { ...response.message, reasoningContent: "private" } };
  const h = harness([first, text("private"), text()], [tool("read", () => ({ text: "private" }))]);
  await h.session.run("private");
  await h.session.run("反馈", { redact: (value) => value.replaceAll("private", "[已保护]") });
  assert.ok(!JSON.stringify(h.requests[2].messages).includes("private"));
});

test("预先取消、重复工具 ID 和脱敏异常都不留下执行锁", async () => {
  const h = harness([text(), calls(["a", "read", "{}"], ["a", "read", "{}"])]);
  await assert.rejects(h.session.run("预取消", { signal: AbortSignal.abort() }), { code: "REQUEST_CANCELLED" });
  await assert.rejects(h.session.run("脱敏失败", { redact: () => { throw new Error("private"); } }), { code: "TOOL_EXECUTION_FAILED" });
  await h.session.run("正常");
  await assert.rejects(h.session.run("重复调用"), { code: "RESPONSE_INVALID" });
});
