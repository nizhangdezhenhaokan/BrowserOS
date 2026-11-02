import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  assertSha256,
  OCR_LANGUAGES,
  TESSDATA_COMMIT,
  TESSDATA_SHA256,
  bundledTessdataDir,
  verifyLocalTessdata,
  tessdataFileName,
  verifyTessdata,
} from "../../../electron/sensitive/tessdata-source";

test("项目内置中英文语言数据与固定版本的真实哈希一致", () => {
  assert.match(TESSDATA_COMMIT, /^[0-9a-f]{40}$/);
  assert.doesNotThrow(() => verifyLocalTessdata());
});

test("模型路径随模块定位，不依赖启动工作目录", () => {
  assert.match(bundledTessdataDir(), /electron[\\/]assets[\\/]tessdata$/);
  const builtUrl = new URL("../../../dist-electron/main.js", import.meta.url).href;
  assert.match(bundledTessdataDir(builtUrl), /dist-electron[\\/]assets[\\/]tessdata$/);
});

test("tessdataFileName maps a code to its .traineddata file", () => {
  assert.equal(tessdataFileName("eng"), "eng.traineddata");
  assert.equal(tessdataFileName("chi_sim"), "chi_sim.traineddata");
});

test("混合 OCR 的每种语言均使用独立的固定版本数据及校验值", () => {
  assert.deepEqual(OCR_LANGUAGES, ["eng", "chi_sim"]);
  for (const code of OCR_LANGUAGES) {
    assert.match(TESSDATA_SHA256[code], /^[0-9a-f]{64}$/);
    assert.throws(() => verifyTessdata(code, Buffer.from("tampered")), /failed its integrity check/);
  }
});

test("the pinned eng digest is a 64-char hex SHA-256", () => {
  assert.match(TESSDATA_SHA256.eng, /^[0-9a-f]{64}$/);
});

test("assertSha256 passes when the bytes hash to the expected digest", () => {
  const data = Buffer.from("hello tessdata");
  const digest = createHash("sha256").update(data).digest("hex");
  assert.doesNotThrow(() => assertSha256("test data", data, digest));
});

test("assertSha256 throws when the bytes do not hash to the expected digest", () => {
  const data = Buffer.from("hello tessdata");
  const wrong = createHash("sha256").update("something else").digest("hex");
  assert.throws(() => assertSha256("test data", data, wrong), /failed its integrity check/);
});

test("verifyTessdata throws when the downloaded bytes do not match the pinned digest", () => {
  assert.throws(
    () => verifyTessdata("eng", Buffer.from("tampered content")),
    /failed its integrity check/,
  );
});

test("verifyTessdata fails closed for a language with no pinned checksum", () => {
  assert.throws(() => verifyTessdata("zzz", Buffer.from("anything")), /No pinned checksum/);
});
