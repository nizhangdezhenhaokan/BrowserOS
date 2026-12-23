/** 验证生成目标各自加载对应能力目录，拒绝不支持的目标和额外载荷。 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { BROWSER_SKILL_ARCHITECTURE } from "../../../common/architecture-registry";
import {
  createCatalogueRegistry, defineCatalogueProvider, providersFromModules,
} from "../../../electron/architectures/catalogue-provider";
import genericProvider from "../../../electron/architectures/catalogues/agent-skill-catalogue";
import browserProvider from "../../../electron/architectures/catalogues/browseros-browser-catalogue";

const provider = defineCatalogueProvider({
  architecture: "agent-skill",
  skill: { version: "generic-v1", content: "通用技能能力说明" },
});

test("注册并读取通用技能能力，模块加载结果一致", () => {
  const providers = providersFromModules({
    generic: { default: provider },
    browser: { default: browserProvider },
  });
  const registry = createCatalogueRegistry(providers);
  assert.deepEqual(registry.requireCatalogue("agent-skill", "skill"), provider.skill);
  assert.deepEqual(registry.catalogueFor("agent-skill", "skill"), provider.skill);
  assert.deepEqual(registry.requireCatalogue(BROWSER_SKILL_ARCHITECTURE, "skill"), browserProvider.skill);
});

test("缺失、重复和非法能力目录会立即报错", () => {
  assert.throws(() => createCatalogueRegistry([provider]), /browseros-browser:skill.+missing a catalogue payload/);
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
  const payload = createCatalogueRegistry([genericProvider, browserProvider]).requireCatalogue("agent-skill", "skill");
  assert.equal(payload.version, "2026-11-26.tool-guidance");
  assert.equal(createHash("sha256").update(payload.content).digest("hex"), "ebb2fea7d7ad1cb9509eea25bad446c1c56cc941f641ffb34d4cb3fac1e93b58");
  assert.doesNotMatch(payload.content, /Scout|Cowork|workiq_/);
});
