/** 验证唯一能力目录完整加载，并拒绝不再支持的目标或额外载荷。 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  createCatalogueRegistry, defineCatalogueProvider, providersFromModules,
} from "../../../electron/architectures/catalogue-provider";
import genericProvider from "../../../electron/architectures/catalogues/agent-skill-catalogue";

const provider = defineCatalogueProvider({
  architecture: "agent-skill",
  skill: { version: "generic-v1", content: "通用技能能力说明" },
});

test("注册并读取通用技能能力，模块加载结果一致", () => {
  const providers = providersFromModules({ generic: { default: provider } });
  const registry = createCatalogueRegistry(providers);
  assert.deepEqual(registry.requireCatalogue("agent-skill", "skill"), provider.skill);
  assert.deepEqual(registry.catalogueFor("agent-skill", "skill"), provider.skill);
});

test("缺失、重复和非法能力目录会立即报错", () => {
  assert.throws(() => createCatalogueRegistry([]), /missing a catalogue payload/);
  assert.throws(() => createCatalogueRegistry([provider, provider]), /Duplicate catalogue provider/);
  for (const skill of [{ version: "", content: "正文" }, { version: "v1", content: " " }]) {
    assert.throws(() => createCatalogueRegistry([{ ...provider, skill }]), /Invalid catalogue provider/);
  }
  assert.throws(() => providersFromModules({ broken: {} }), /Invalid catalogue provider module/);
});

test("旧平台和自动化载荷无法注册", () => {
  assert.throws(() => createCatalogueRegistry([{ ...provider, architecture: "scout" }]), /Invalid catalogue provider/);
  assert.throws(() => createCatalogueRegistry([{ ...provider, automation: provider.skill }]), /Invalid catalogue provider/);
});

test("真实目录保持经过审查的版本及内容", () => {
  const payload = createCatalogueRegistry([genericProvider]).requireCatalogue("agent-skill", "skill");
  assert.equal(payload.version, "2026-10-30.no-github-cli");
  // 已核对当前目录仍明确禁止依赖 GitHub CLI，同步此前提示词调整后的内容指纹。
  assert.equal(createHash("sha256").update(payload.content).digest("hex"), "2744ed8895c16c25ed5920ecb7601e66c7c6ac1ff6499e8f4c7a27870ff1b886");
  assert.doesNotMatch(payload.content, /Scout|Cowork|workiq_/);
});
