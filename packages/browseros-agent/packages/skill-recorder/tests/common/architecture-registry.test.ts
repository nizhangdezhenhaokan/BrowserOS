/** 验证产品仅暴露通用技能与导出，旧目标不能通过运行时校验。 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  ARCHITECTURES, ARCHITECTURE_MANIFEST, BUILD_KINDS, DEFAULT_TARGET,
  SkillArchitecture, TARGETS, TARGET_PLACEMENTS, buildTargetFor,
  defineArchitectures, enabledArchitectureLabels, requireTargetPlacement,
  type ArchitectureDefinition, type TargetPlacement,
} from "../../common/architecture-registry";

test("只提供通用技能，默认导出且不含预留目标", () => {
  assert.deepEqual(SkillArchitecture.options, ["agent-skill"]);
  assert.deepEqual(BUILD_KINDS, ["skill"]);
  assert.deepEqual(TARGET_PLACEMENTS, ["export"]);
  assert.equal(ARCHITECTURES.length, 1);
  assert.equal(TARGETS.length, 1);
  assert.equal(DEFAULT_TARGET.architecture, "agent-skill");
  assert.equal(buildTargetFor("agent-skill", "skill"), DEFAULT_TARGET);
  assert.deepEqual(enabledArchitectureLabels("skill"), ["通用代理技能"]);
  assert.equal(requireTargetPlacement("agent-skill", "skill", "export"), DEFAULT_TARGET);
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