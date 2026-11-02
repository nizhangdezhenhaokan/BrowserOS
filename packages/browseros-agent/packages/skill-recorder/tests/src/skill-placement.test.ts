/** 主页面和审阅弹窗共用保存操作，实际保存目标由浏览器管理。 */
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TARGET } from "../../common/skill";
import { skillPlacementModel, skillTargetFor } from "../../src/skill-placement";

test("通用技能显示保存到浏览器技能库按钮", () => {
  const model = skillPlacementModel(skillTargetFor(DEFAULT_TARGET.architecture));
  assert.equal(model.defaultPlacement, "export");
  assert.deepEqual(model.actions.map(({ placement, primary, label }) => [placement, primary, label]), [
    ["export", true, "保存到浏览器技能库"],
  ]);
  assert.throws(() => skillPlacementModel({ ...DEFAULT_TARGET, placements: [] }), /必须支持通用技能导出/);
});
