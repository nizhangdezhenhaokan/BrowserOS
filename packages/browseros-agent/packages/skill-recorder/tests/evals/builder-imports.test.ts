import assert from "node:assert/strict";
import test from "node:test";

test("the eval loader imports the generic skill builder without Vite", async () => {
  const { SkillBuilder } = await import("../../electron/skillbuilder/builder");

  assert.equal(typeof SkillBuilder, "function");
});
