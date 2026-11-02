/** 验证内置资源离线加载、损坏拒绝、取消及偏好保存，避免模型路径依赖用户缓存。 */
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import type { SensitiveModelStatus } from "../../../common/ipc";
import { SensitiveModelManager } from "../../../electron/sensitive/model-manager";
import type { Ocr } from "../../../electron/sensitive/ocr";
import { bundledTessdataDir } from "../../../electron/sensitive/tessdata-source";

/** 保留真实文件校验，只替换耗时引擎以精确控制预热与关闭的交错顺序。 */
class TestModelManager extends SensitiveModelManager {
  warmCount = 0;
  terminated = 0;
  gate: Promise<void> = Promise.resolve();
  failWarm = false;

  protected override createOcr(): Ocr {
    return {
      warm: async () => {
        this.warmCount++;
        await this.gate;
        if (this.failWarm) throw new Error("模拟本地引擎预热失败");
      },
      terminate: async () => { this.terminated++; },
    } as unknown as Ocr;
  }
}

/** 临时目录仅用于隔离测试，模型来自项目随附资源，测试不读取用户模型缓存。 */
async function withModels(run: (models: string, settings: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-offline-ocr-"));
  const models = path.join(root, "assets", "tessdata");
  try {
    await cp(bundledTessdataDir(), models, { recursive: true });
    await run(models, path.join(root, "user-settings"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("启动时加载内置中英文数据，预热完成前不能报告就绪", async () => {
  await withModels(async (modelDirectory, settingsDirectory) => {
    const statuses: SensitiveModelStatus[] = [];
    const manager = new TestModelManager((status) => statuses.push(status), { modelDirectory, settingsDirectory });
    let release!: () => void;
    manager.gate = new Promise((resolve) => { release = resolve; });
    manager.initialize();
    const first = manager.reloadModels();
    assert.equal(first, manager.reloadModels());
    assert.equal(manager.status().ocr, "loading");
    assert.equal(manager.getOcr(), null);
    release();
    assert.deepEqual(await first, { ok: true });
    assert.equal(manager.isAdvancedReady(), true);
    assert.equal(manager.warmCount, 1);
    assert.ok(statuses.some((status) => status.ocr === "loading"));
    await manager.dispose();
  });
});

test("模型缺失或被修改时拒绝创建引擎，恢复原始文件后可本地重试", async () => {
  await withModels(async (modelDirectory, settingsDirectory) => {
    const chinese = path.join(modelDirectory, "chi_sim.traineddata");
    const original = await readFile(chinese);
    const manager = new TestModelManager(() => undefined, { modelDirectory, settingsDirectory });
    try {
      await rm(chinese);
      assert.equal((await manager.reloadModels()).ok, false);
      assert.match(manager.status().error!, /无法读取内置 OCR 模型/);
      await writeFile(chinese, "corrupted model");
      assert.equal((await manager.reloadModels()).ok, false);
      assert.match(manager.status().error!, /完整性校验失败/);
      assert.equal(manager.warmCount, 0);
      await writeFile(chinese, original);
      assert.deepEqual(await manager.reloadModels(), { ok: true });
      assert.equal(manager.isAdvancedReady(), true);
    } finally {
      await manager.dispose();
    }
  });
});

test("本地预热失败后释放实例，重试不会泄漏工作池", async () => {
  await withModels(async (modelDirectory, settingsDirectory) => {
    const manager = new TestModelManager(() => undefined, { modelDirectory, settingsDirectory });
    manager.failWarm = true;
    assert.equal((await manager.reloadModels()).ok, false);
    assert.equal(manager.terminated, 1);
    assert.equal(manager.getOcr(), null);
    manager.failWarm = false;
    assert.equal((await manager.reloadModels()).ok, true);
    await manager.dispose();
    assert.equal(manager.terminated, 2);
  });
});

test("预热中关闭保护或退出不会发布迟到引擎，开关保存在独立用户目录", async () => {
  await withModels(async (modelDirectory, settingsDirectory) => {
    const manager = new TestModelManager(() => undefined, { modelDirectory, settingsDirectory });
    let release!: () => void;
    manager.gate = new Promise((resolve) => { release = resolve; });
    const loading = manager.reloadModels();
    await Promise.resolve();
    const disabling = manager.setAdvanced(false);
    release();
    await Promise.all([loading, disabling]);
    assert.equal(manager.isAdvancedReady(), false);
    assert.equal(manager.getOcr(), null);
    const settings = JSON.parse(await readFile(path.join(settingsDirectory, "advanced-protection.json"), "utf8"));
    assert.equal(settings.enabled, false);
    const restored = new TestModelManager(() => undefined, { modelDirectory, settingsDirectory });
    restored.initialize();
    assert.equal(restored.isAdvancedEnabled(), false);
    await restored.dispose();
    await manager.setAdvanced(true);
    assert.equal(await manager.ensureReady(), true);
    await manager.dispose();
    assert.equal((await manager.reloadModels()).ok, false);
  });
});

test("没有用户模型缓存且禁止 fetch 时，真实中英文 OCR 仍能预热和识别", async () => {
  await withModels(async (modelDirectory, settingsDirectory) => {
    const originalFetch = globalThis.fetch;
    let networkCalls = 0;
    globalThis.fetch = async () => {
      networkCalls++;
      throw new Error("离线测试禁止网络请求");
    };
    const manager = new SensitiveModelManager(() => undefined, { modelDirectory, settingsDirectory });
    try {
      manager.initialize();
      assert.equal(await manager.ensureReady(), true);
      const sharp = (await import("sharp")).default;
      const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="150"><rect width="800" height="150" fill="white"/><text x="30" y="90" font-size="45">13800138000</text></svg>')).png().toBuffer();
      const words = await manager.getOcr()!.recognize(image);
      assert.ok(words.map((word) => word.text).join("").includes("13800138000"));
      assert.equal(networkCalls, 0);
    } finally {
      await manager.dispose();
      globalThis.fetch = originalFetch;
    }
  });
});
