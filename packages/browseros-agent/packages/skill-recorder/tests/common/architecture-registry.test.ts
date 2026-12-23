/** 验证通用导出和浏览器任务各自使用对应的生成目标。 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  ARCHITECTURE_MANIFEST, BROWSER_SKILL_ARCHITECTURE, BUILD_KINDS, DEFAULT_TARGET,
  SkillArchitecture, TARGETS, TARGET_PLACEMENTS, buildTargetFor,
  defineArchitectures, enabledArchitectureLabels, requireTargetPlacement,
  type ArchitectureDefinition, type TargetPlacement,
} from "../../common/architecture-registry";

test("通用技能保留默认导出，浏览器技能用于自动化任务", () => {
  assert.deepEqual(SkillArchitecture.options, ["agent-skill", BROWSER_SKILL_ARCHITECTURE]);
  assert.deepEqual(BUILD_KINDS, ["skill"]);
  assert.deepEqual(TARGET_PLACEMENTS, ["export", "automation-task"]);
  assert.equal(TARGETS.length, 2);
  assert.equal(DEFAULT_TARGET.architecture, "agent-skill");
  assert.equal(buildTargetFor("agent-skill", "skill"), DEFAULT_TARGET);
  assert.deepEqual(enabledArchitectureLabels("skill"), ["通用代理技能", "BrowserOS 浏览器智能体"]);
  assert.equal(requireTargetPlacement("agent-skill", "skill", "export"), DEFAULT_TARGET);
  assert.equal(requireTargetPlacement(BROWSER_SKILL_ARCHITECTURE, "skill", "automation-task").architecture, BROWSER_SKILL_ARCHITECTURE);
  assert.throws(() => requireTargetPlacement(BROWSER_SKILL_ARCHITECTURE, "skill", "export"), /does not support/);
});

test("旧目标和安装操作不能重新进入生成流程", () => {
  for (const removed of ["scout", "cowork", "copilot-studio"]) {
    assert.equal(SkillArchitecture.safeParse(removed).success, false);
  }
  assert.throws(
    () => requireTargetPlacement("agent-skill", "skill", "install" as TargetPlacement),
    /does not support/,
  );
});

test("清单仍拒绝空内容、重复目标和无交付方式的配置", () => {
  const definition = ARCHITECTURE_MANIFEST[0];
  assert.throws(() => defineArchitectures([]), /at least one architecture/);
  assert.throws(() => defineArchitectures([definition, definition]), /Duplicate architecture/);
  const invalid = (targets: ArchitectureDefinition["targets"]): ArchitectureDefinition => ({ ...definition, targets });
  assert.throws(() => defineArchitectures([invalid([])]), /at least one target/);
  assert.throws(() => defineArchitectures([invalid([definition.targets[0], definition.targets[0]])]), /more than once/);
  assert.throws(() => defineArchitectures([invalid([{ ...definition.targets[0], placements: [] }])]), /at least one placement/);
  assert.throws(() => defineArchitectures([invalid([{ ...definition.targets[0], placements: ["export", "export"] }])]), /more than once/);
});
