/** 验证本地化保留动态参数、文件路径和用户自己提供的文本。 */
import assert from "node:assert/strict";
import test from "node:test";

import { localizeMessage } from "../../src/localization";

test("动态状态保留参数及文件路径，不将替换符解释为正则引用", () => {
  const directory = "C:\\中文目录\\$&\\my-skill";
  assert.equal(localizeMessage(`Skill exported to ${directory}`), `技能已导出到 ${directory}`);
  assert.equal(localizeMessage("Analysis ready (revision 12)."), "分析已完成（第 12 版）。");
  assert.equal(
    localizeMessage("Attached 3 frame image(s) from 1.5–4.2s."),
    "已附加 1.5 至 4.2 秒的 3 张截图。",
  );
});

test("嵌套错误也可翻译，未知诊断和用户文本保留原文", () => {
  assert.equal(
    localizeMessage("Analysis run failed: fetch failed"),
    "分析失败：网络请求失败，请检查网络或代理设置",
  );
  assert.equal(localizeMessage("Research quarterly reports"), "Research quarterly reports");
  assert.equal(localizeMessage("CUSTOM_ERROR: socket 42"), "CUSTOM_ERROR: socket 42");
  assert.equal(localizeMessage(null), "");
  assert.equal(localizeMessage(undefined), "");
});
