/** 保留配置规范化、字段边界与异常脱敏回归，不再创建或读取本地模型配置文件。 */
import assert from "node:assert/strict";
import test from "node:test";

import { validateAiConfig } from "../../../electron/ai/config-validation";
import { AiError, aiErrorDiagnostic } from "../../../electron/ai/errors";

const configValue = {
  schemaVersion: 1,
  protocol: "openai-chat-completions",
  baseUrl: "http://127.0.0.1:9999/v1/",
  apiKey: "test-private-key-123",
  model: "test-vision-model",
};

test("配置规范化地址、补齐默认值，并隔离调用方对认证头的修改", () => {
  const headers = { "x-api-key": "synthetic-header-key" };
  const config = validateAiConfig({ ...configValue, headers });
  assert.equal(config.baseUrl, "http://127.0.0.1:9999/v1");
  assert.equal(config.requestTimeoutMs, 120000);
  assert.equal(config.turnTimeoutMs, 600000);
  assert.equal(config.maxToolRounds, 20);
  assert.ok(Object.isFrozen(config));
  assert.ok(Object.isFrozen(config.headers));
  headers["x-api-key"] = "changed-header-key";
  assert.equal(config.headers?.["x-api-key"], "synthetic-header-key");
});

test("免认证必须显式允许，空密钥不能绕过默认校验", () => {
  const { apiKey: _apiKey, ...withoutKey } = configValue;
  assert.throws(() => validateAiConfig(withoutKey), { code: "CONFIG_INVALID" });
  assert.throws(() => validateAiConfig({ ...configValue, apiKey: "" }), {
    code: "CONFIG_INVALID",
  });
  assert.equal(validateAiConfig(withoutKey, { allowNoAuth: true }).apiKey, "");
  assert.throws(() => validateAiConfig({ ...configValue, apiKey: "invalid\nkey" }, {
    allowNoAuth: true,
  }), { code: "CONFIG_INVALID" });
});

test("非法配置被拒绝，错误只指出字段，不回显字段值", () => {
  const invalidValues = [
    { apiKey: "请填写真实密钥" }, { model: "your-model" }, { protocol: "anthropic" },
    { schemaVersion: 2 }, { apiKey: " " }, { model: "" }, { apiKey: "invalid\nkey" },
    { baseUrl: "not-an-address" }, { baseUrl: "file:///private" },
    { baseUrl: "https://user:private@host.test/v1" },
    { baseUrl: "https://host.test/v1?key=private" },
    { baseUrl: "https://host.test/v1#private" },
    { baseUrl: "https://your-model-service.example/v1" },
    { baseUrl: "https://host.test/v1/chat/completions/" }, { requestTimeoutMs: 10 },
    { requestTimeoutMs: "1000" }, { turnTimeoutMs: 1000 }, { maxToolRounds: 0 },
    { maxToolRounds: 1.5 }, { unexpected: configValue.apiKey },
    { headers: { "x-api-key": configValue.apiKey, "X-API-KEY": "duplicate" } },
    { headers: { "invalid header": configValue.apiKey } },
    { headers: { "x-api-key": `${configValue.apiKey}\r\ninjected: true` } },
    { temperature: 3 }, { supportsImages: "yes" },
  ];
  for (const override of invalidValues) {
    assert.throws(() => validateAiConfig({ ...configValue, ...override }), (error) => {
      assert.ok(error instanceof AiError);
      assert.equal(error.code, "CONFIG_INVALID");
      assert.ok(!JSON.stringify(error).includes(configValue.apiKey));
      return true;
    });
  }
});

test("异常诊断清理已知密钥及认证头，并保留类型、堆栈和底层原因", () => {
  const error = new Error(`请求包含 ${configValue.apiKey} 和 Bearer another-private-token`, {
    cause: new Error(`底层连接失败 ${configValue.apiKey}`),
  });
  const result = JSON.stringify(aiErrorDiagnostic(error, [configValue.apiKey]));
  assert.ok(!result.includes(configValue.apiKey));
  assert.ok(!result.includes("another-private-token"));
  assert.match(result, /errorType/);
  assert.match(result, /stack/);
  assert.match(result, /底层连接失败/);
});
