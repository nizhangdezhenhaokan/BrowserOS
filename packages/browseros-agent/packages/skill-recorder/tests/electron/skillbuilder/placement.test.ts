/** 在创建模型会话之前拒绝隐式安装，旧界面不能写入其他宿主目录。 */
import assert from "node:assert/strict";
import test from "node:test";
import { SkillPlanSchema } from "../../../common/skill";
import { SkillBuilder, type SkillTarget } from "../../../electron/skillbuilder/builder";

test("通用技能拒绝安装交付，且不发起模型调用", async () => {
  const builder = new SkillBuilder(() => undefined, {
    providerFactory: () => { throw new Error("不得创建模型连接"); },
  });
  const plan = SkillPlanSchema.parse({
    architecture: "agent-skill", name: "reviewed-skill", title: "审阅技能", description: "技能说明",
  });
  try {
    await assert.rejects(
      builder.create("placement-validation", plan, { kind: "install" } as unknown as SkillTarget),
      /does not support/,
    );
  } finally {
    await builder.dispose();
  }
});