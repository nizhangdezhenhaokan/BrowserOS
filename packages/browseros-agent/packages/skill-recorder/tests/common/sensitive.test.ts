import assert from "node:assert/strict";
import test from "node:test";

import {
  luhnValid,
  chineseIdValid,
  maskValue,
  redactText,
  redactedSnippet,
  resolveOverlaps,
  scanStructuredPii,
  type SensitiveCategory,
  type SensitiveMatch,
} from "../../common/sensitive";

/** Categories present in a structured-PII scan result. */
function categories(text: string): SensitiveCategory[] {
  return scanStructuredPii(text).map((m) => m.category);
}

test("中国规则识别中文相邻的邮箱、银行卡、身份证和手机号", () => {
  assert.ok(categories("邮箱：test@example.cn，请联系").includes("email"));
  assert.ok(categories("银行卡：6222 0200 0000 0000 000，请核对").includes("credit-card"));
  assert.ok(categories("身份证11010519491231002X已登记").includes("id-card"));
  assert.ok(categories("手机号13800138000请联系").includes("phone"));
});

test("credit-card detector rejects non-Luhn digit runs and bare numbers", () => {
  assert.ok(!categories("order 4111 1111 1111 1112 shipped").includes("credit-card"));
  assert.ok(!categories("build 1234567890 completed").includes("credit-card"));
});

test("居民身份证校验拒绝错误日期、校验位、地区和顺序码", () => {
  assert.ok(chineseIdValid("11010519491231002X"));
  assert.ok(chineseIdValid("11010519491231002x"));
  for (const invalid of [
    "110105194912310021", "99010519491231002X", "11000019491231002X",
    "11010519490230002X", "11010519491331002X", "11010519491231000X",
    "11010521000101002X", "110105491231002", "123-45-6789",
  ]) {
    assert.equal(chineseIdValid(invalid), false, invalid);
    assert.ok(!categories(invalid).includes("id-card"), invalid);
  }
});

test("大陆手机支持国际区号和常见分组，不匹配其他国家电话或长编号的子串", () => {
  for (const phone of ["13800138000", "19912345678", "+86 138 0013 8000", "0086-138-0013-8000"]) {
    assert.deepEqual(scanStructuredPii(`联系${phone}。`).map((hit) => hit.value), [phone]);
  }
  for (const text of ["12800138000", "138001380001", "913800138000", "415-555-0132", "+44 20 7946 0958", "房间204"]) {
    assert.ok(!categories(text).includes("phone"), text);
  }
});

test("固定电话支持国内区号、国际区号、括号及分机", () => {
  for (const phone of ["010-88888888", "021 66666666", "0571-8888888", "(0755)88888888", "+86 10 88888888", "0086-755-88888888转123"]) {
    assert.deepEqual(scanStructuredPii(`电话：${phone}。`).map((hit) => hit.value), [phone]);
  }
  assert.ok(!categories("工单88888888，日期2026-10-30").includes("phone"));
});

test("相邻身份证和手机号分别命中，保留完整原始偏移", () => {
  const text = "身份证11010519491231002X，电话13800138000";
  const hits = scanStructuredPii(text);
  assert.deepEqual(
    hits.map((m) => `${m.category}:${m.value}`).sort(),
    ["id-card:11010519491231002X", "phone:13800138000"],
  );
  for (const hit of hits) assert.equal(text.slice(hit.start, hit.end), hit.value);
});

test("身份证支持 OCR 常见分段并完整遮蔽", () => {
  const text = "身份证：110105 1949 12 31 002 x。";
  const hits = scanStructuredPii(text);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].category, "id-card");
  assert.ok(!redactText(text, hits).includes("1949"));
  const spaced = "11010519491231002X".split("").join(" ");
  assert.equal(scanStructuredPii(spaced)[0]?.category, "id-card");
});

test("does not flag ordinary prose, URLs, or commit hashes", () => {
  assert.equal(scanStructuredPii("Opened the quarterly planning doc and reviewed the roadmap.").length, 0);
  assert.equal(scanStructuredPii("Visited https://github.com/microsoft/skill-recorder/issues").length, 0);
  assert.equal(scanStructuredPii("git checkout 9c1e6f2a4b7d8e0f1a2b3c4d5e6f7a8b9c0d1e2f").length, 0);
});

test("overlapping matches collapse to the strongest single finding", () => {
  const higher: SensitiveMatch = {
    category: "api-key",
    label: "GitHub token",
    severity: "high",
    value: "ghp_secretvalue",
    start: 6,
    end: 21,
    rank: 90,
  };
  const lower: SensitiveMatch = {
    category: "password",
    label: "Assignment",
    severity: "medium",
    value: "token=ghp_secretvalue",
    start: 0,
    end: 21,
    rank: 30,
  };
  const kept = resolveOverlaps([lower, higher]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].label, "GitHub token");
});

test("maskValue never returns the original and hides the middle", () => {
  const secret = "ghp_ABCDEFGHIJKLMNOP";
  const masked = maskValue(secret);
  assert.notEqual(masked, secret);
  assert.ok(!masked.includes("CDEFGHIJKLMN"));
  assert.ok(masked.includes("••••"));
  assert.equal(maskValue("short"), "••••");
  assert.equal(maskValue(""), "");
});

test("redactText masks every match in place and leaves the rest intact", () => {
  const text = "email jane@example.com and card 4111 1111 1111 1111 today";
  const matches = scanStructuredPii(text);
  const redacted = redactText(text, matches);
  assert.ok(redacted.startsWith("email "));
  assert.ok(!redacted.includes("jane@example.com"));
  assert.ok(!redacted.includes("4111 1111 1111 1111"));
  assert.ok(redacted.includes("••••"));
});

test("redactedSnippet returns trimmed, masked context", () => {
  const text = "contact the vendor at billing@corp.example.com before the deadline";
  const [match] = scanStructuredPii(text);
  const snippet = redactedSnippet(text, match);
  assert.ok(!snippet.includes("billing@corp.example.com"));
  assert.ok(snippet.includes("••••"));
});

test("redactedSnippet masks a second value adjacent to the focus match", () => {
  // Two emails within one snippet window: the focus match's snippet must not leak
  // the neighbor raw, so callers that pass the full match list stay redacted.
  const text = "primary alice@example.com and backup bob@example.com on file";
  const matches = scanStructuredPii(text);
  assert.equal(matches.length, 2);
  const snippet = redactedSnippet(text, matches[0], matches);
  assert.ok(!snippet.includes("alice@example.com"));
  assert.ok(!snippet.includes("bob@example.com"), "neighbor value must not leak raw");
});

test("Luhn helper behaves", () => {
  assert.ok(luhnValid("4111111111111111"));
  assert.ok(!luhnValid("4111111111111112"));
  assert.ok(!luhnValid("abcd"));
});
